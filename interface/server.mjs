import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { spawn } from 'node:child_process';
import { loadRegistry, registryWriter, lockService } from './server/storage.mjs';
import { loadDesktopPrefs, saveDesktopPrefs } from './server/desktop-prefs.mjs';
import { productInput } from './server/model.mjs';
import { safeProductImage } from './server/metadata.mjs';
import { validateSettings, defaults } from './server/availability.mjs';
import { MonitoringService } from './server/service.mjs';
import { recoverAbandonedAmazonLock } from './server/amazon-lock.mjs';
import { AuthClient, loadLocalEnv } from './server/auth-client.mjs';
import { AutoUpdater } from './server/updater.mjs';
import { BrowserTestRunner } from './server/browser-tests.mjs';
import { loadOrCreatePcId, collectProfilesStatus, RuntimeDeltaBatcher, VpsSseClient, HistorySyncTracker, defaultPcName } from './server/vps-realtime.mjs';
import { generateQrMatrix } from './server/qr-svg.mjs';
import { apiVersion } from './panel-api.mjs';

const directory=dirname(fileURLToPath(import.meta.url));
const projectRoot=resolve(process.env.MONITOR_PROJECT_ROOT??join(directory,'..'));
const defaultData=join(directory,'.data');
const appVersion=JSON.parse(await readFile(join(directory,'package.json'),'utf8')).version;

const SYNC_INPUT_FIELDS = ['id', 'store', 'url', 'name', 'target', 'quantity', 'alert', 'auto', 'priority', 'expectedSellerId', 'notificationLevel'];
const PRODUCT_ID_RE = /^[a-zA-Z0-9-]{1,64}$/;
const LOCAL_STATE_TTL_MS = 5 * 60 * 1000;

function pickSyncProduct(raw) {
  const picked = {};
  for (const key of SYNC_INPUT_FIELDS) {
    if (raw && Object.hasOwn(raw, key) && raw[key] !== undefined) {
      picked[key] = raw[key];
    }
  }
  if (typeof raw?.title === 'string' && raw.title.trim()) {
    picked.title = raw.title.replace(/\s+/g, ' ').trim().slice(0, 500);
  }
  const safeImg = safeProductImage(raw?.imageUrl, raw?.store);
  if (safeImg) picked.imageUrl = safeImg;
  return picked;
}

function safeDecodeParam(raw) {
  try {
    return decodeURIComponent(raw);
  } catch {
    const err = new Error('Parâmetro de URL inválido.');
    err.status = 400;
    throw err;
  }
}

export function applyRemoteUserData(service, remoteData) {
  if (!remoteData?.exists) return false;
  if (Array.isArray(remoteData.products)) {
    const existingList = Array.isArray(service.registry?.products) ? service.registry.products : [];
    const existingById = new Map(existingList.filter(p => p && typeof p.id === 'string').map(p => [p.id, p]));
    const existingByIdentity = new Map(existingList.filter(p => p?.store && p?.code).map(p => [`${p.store}:${p.code}`, p]));
    const validatedProducts = [];
    const seenIds = new Set();
    const seenKeys = new Set();
    const counts = { amazon: 0, ml: 0 };
    let amazonPriorityCount = 0;
    for (const raw of remoteData.products) {
      try {
        if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !PRODUCT_ID_RE.test(raw.id)) continue;
        const picked = pickSyncProduct(raw);
        const probe = productInput(picked, null);
        const key = `${probe.store}:${probe.code}`;
        if (seenIds.has(picked.id) || seenKeys.has(key) || ++counts[probe.store] > 10) continue;
        const candidateLocal = existingById.get(picked.id) ?? existingByIdentity.get(key) ?? null;
        const sameIdentity = candidateLocal &&
          candidateLocal.store === probe.store &&
          candidateLocal.code === probe.code &&
          (candidateLocal.catalog ?? null) === (probe.catalog ?? null);
        const validated = sameIdentity ? { ...productInput(picked, candidateLocal), id: picked.id } : { ...probe, id: picked.id };
        if (validated.auto && validated.target === null) validated.auto = false;
        if (validated.store !== 'amazon' || !validated.auto || validated.target === null) validated.priority = false;
        if (validated.priority && ++amazonPriorityCount > 2) validated.priority = false;
        if (sameIdentity) {
          if (candidateLocal.target !== validated.target || candidateLocal.expectedSellerId !== validated.expectedSellerId || candidateLocal.alert !== validated.alert) {
            delete validated.mlConfirmation;
            delete validated.availabilityNotification;
          }
        }
        if (!validated.title && picked.title) validated.title = picked.title;
        if (!validated.imageUrl && picked.imageUrl) validated.imageUrl = picked.imageUrl;
        seenIds.add(picked.id);
        seenKeys.add(key);
        validatedProducts.push(validated);
      } catch {}
    }
    service.registry.products = validatedProducts;
  }
  if (remoteData.settings && typeof remoteData.settings === 'object') {
    service.settings = validateSettings(remoteData.settings);
    service.registry.settings = service.settings;
  }
  service.amazonPriorityWatcher?.sync?.();
  return true;
}

export async function createApplication({dataDirectory=defaultData,adapters,referenceProducts,root=projectRoot,loginOpener,notifier,purchaseRunner,vpsUrl=process.env.VIGIA_VPS_URL??'',authFetch,authNow,offlineGraceMs,heartbeatIntervalMs=60_000,updateTargetDirectory=directory,currentVersion,onRestart,tokenCodec=null,onAuthComplete=null,desktopMode=process.env.VIGIA_DESKTOP==='1',onDesktopPrefsChange=null,browserTestRunner=null,enableRealtimeSse=true,deltaDebounceMs=1500}={}) {
  const unlock=await lockService(dataDirectory);
  let heartbeatTimer=null;
  let sseClient=null;
  let deltaBatcher=null;
  let historyTracker=null;
  try {
    let registryRecovered=false;
    const registry=await loadRegistry(dataDirectory,{onRecovery:()=>{registryRecovered=true;}});
    let desktopPrefs=await loadDesktopPrefs(dataDirectory);
    const save=registryWriter(dataDirectory);
    const pcId=await loadOrCreatePcId(dataDirectory);
    if(registryRecovered&&vpsUrl){
      registry.needsRemoteRecovery=true;
      await save(registry);
    }
    let syncToVps=async()=>null;
    let authClientRef=null;
    const service=new MonitoringService({
      registry,save,projectRoot:root,dataDirectory,adapters,loginOpener,notifier,purchaseRunner,
      onProductsDisarmed:ids=>syncToVps({disarmedIds:ids}).catch(()=>{}),
      onObservation:(product)=>{deltaBatcher?.queue(product);},
      onAlertEvent:(event,product,shouldNotify)=>{
        if(authClientRef?.authenticated){
          void historyTracker?.syncFromRegistry(service.registry);
        }
        if(!shouldNotify||!authClientRef?.authenticated)return;
        const priceLabel=product?.price!=null?` · R$ ${product.price.toFixed(2).replace('.',',')}`:'';
        const storeLabel=product?.store==='amazon'?'Amazon':'Mercado Livre';
        void authClientRef.emitNotification({
          productId:product?.id??event.productId??null,
          eventType:event.type,
          dedupeKey:`${event.type}:${product?.id??event.productId}:${product?.price??'na'}`,
          title:event.type==='ALVO_ATINGIDO'?'Vigia · preço limite atingido':'Vigia · produto disponível',
          body:`${product?.name||product?.title||product?.code||'Produto'} · ${storeLabel}${priceLabel}`,
          payload:{store:product?.store??null,price:product?.price??null,seller:product?.seller??null,pcId},
        }).catch(()=>{});
      },
      claimPurchase:({productId,details})=>authClientRef?.authenticated?authClientRef.claimPurchase({productId,pcId,details}):Promise.resolve({granted:true,offline:true}),
      completePurchaseClaim:async(claimId,payload)=>{
        if(!authClientRef?.authenticated)return null;
        const res=await authClientRef.completePurchaseClaim(claimId,{...payload,pcId});
        void historyTracker?.syncFromRegistry(service.registry);
        return res;
      },
    });
    const clearAccountLocalState=async()=>{
      sseClient?.stop();
      deltaBatcher?.reset();
      historyTracker?.reset();
      service.setMonitoringSchedule(null);
      service.registry.products=[];
      service.settings=defaults();
      service.registry.settings=service.settings;
      service.events=[];
      service.registry.events=[];
      service.registry.availabilityHistory=[];
      service.registry.purchaseOrders=[];
      service.registry.notificationOutbox=[];
      service.registry.pendingProductEdits={};
      delete service.registry.ownerUserId;
      delete service.registry.needsRemoteRecovery;
      service.shops={amazon:{status:'stopped',message:'Pronto para monitorar'},ml:{status:'stopped',message:'Pronto para monitorar'}};
      await save(service.registry,{resetBackup:true});
    };
    const handleSessionRevoked=async()=>{
      await service.stop();
      await clearAccountLocalState();
    };
    const authClient=new AuthClient({dataDirectory,vpsUrl,fetchImpl:authFetch,now:authNow,offlineGraceMs,onSessionRevoked:handleSessionRevoked,tokenCodec});
    authClientRef=authClient;
    deltaBatcher=new RuntimeDeltaBatcher({pcId,authClient,debounceMs:deltaDebounceMs});
    historyTracker=new HistorySyncTracker({pcId,authClient});
    await authClient.init();
    const browserTests=browserTestRunner??new BrowserTestRunner({projectRoot:root,dataDirectory,appVersion});
    await browserTests.init();
    const requireAdmin=()=>{
      if(!authClient.enabled||!authClient.authenticated){
        const e=new Error('Faça login como administrador para continuar.');
        e.status=401;
        throw e;
      }
      if(authClient.session?.user?.role!=='admin'){
        const e=new Error('Acesso restrito a administradores.');
        e.status=403;
        throw e;
      }
    };
    const isServiceBusy=()=>Boolean(service.state().running||service.purchases.state().busy);
    const updater=new AutoUpdater({authClient,targetDirectory:updateTargetDirectory,currentVersion,onRestart,desktopMode,shouldDeferRestart:isServiceBusy});
    let lastAppliedRemoteUpdatedAt=null;
    let lastAppliedRemoteVersion=null;
    const applyRemoteSafely=async(remote)=>{
      if(!remote?.exists)return false;
      return service.configChange(async()=>{
        if(service.purchases.state().busy)return false;
        if(applyRemoteUserData(service,remote)){
          lastAppliedRemoteUpdatedAt=remote.updatedAt??null;
          lastAppliedRemoteVersion=remote.version??lastAppliedRemoteVersion;
          await save(service.registry);
          return true;
        }
        return false;
      });
    };
    const recoverRemoteRegistry=async()=>{
      const owner=authClient.session?.user?.id;
      const remote=await authClient.pullUserData();
      if(!remote||!registry.needsRemoteRecovery||authClient.session?.user?.id!==owner||isServiceBusy())return;
      if(applyRemoteUserData(service,remote)){
        lastAppliedRemoteUpdatedAt=remote.updatedAt??null;
        lastAppliedRemoteVersion=remote.version??null;
      }
      delete registry.needsRemoteRecovery;
      try {
        await save(registry);
      } catch(error) {
        registry.needsRemoteRecovery=true;
        throw error;
      }
    };
    syncToVps=async({disarmedIds=null}={})=>{
      if(!authClient.authenticated||registry.needsRemoteRecovery)return null;
      const pushOnce=async()=>{
        const products=service.displayProducts().map(pickSyncProduct);
        const pushed=await authClient.pushUserData({products,settings:service.settings,baseVersion:lastAppliedRemoteVersion});
        if(pushed?.updatedAt)lastAppliedRemoteUpdatedAt=pushed.updatedAt;
        if(pushed?.version!=null)lastAppliedRemoteVersion=pushed.version;
        return pushed;
      };
      try {
        return await pushOnce();
      } catch(err) {
        if(err?.status===409&&err.conflictData){
          await service.configChange(async()=>{
            applyRemoteUserData(service,err.conflictData);
            if(Array.isArray(disarmedIds)&&disarmedIds.length){
              const set=new Set(disarmedIds);
              for(const p of service.registry.products){
                if(set.has(p.id)&&(p.auto||p.priority)){p.auto=false;p.priority=false;}
              }
            }
            lastAppliedRemoteUpdatedAt=err.conflictData.updatedAt??lastAppliedRemoteUpdatedAt;
            lastAppliedRemoteVersion=err.currentVersion??err.conflictData.version??null;
            await save(service.registry);
          });
          if(Array.isArray(disarmedIds)&&disarmedIds.length){
            return await pushOnce().catch(()=>null);
          }
          return null;
        }
        return null;
      }
    };
    const ensureAccountOwner=async(userId)=>{
      if(!userId)return;
      if(service.registry.ownerUserId&&service.registry.ownerUserId!==userId){
        await service.stop();
        await clearAccountLocalState();
      }
      service.registry.ownerUserId=userId;
    };
    const pullRemotePurchaseOrders=async()=>{
      if(!authClient.authenticated||authClient.offlineMode||isServiceBusy())return;
      try {
        const rt=await authClient.getRuntimeState();
        const remoteOrders=Array.isArray(rt?.purchaseOrders)?rt.purchaseOrders:[];
        if(!remoteOrders.length)return;
        historyTracker?.markRemoteOrders(remoteOrders);
        const byId=new Map((service.registry.purchaseOrders??[]).map(o=>[o.id,o]));
        let changed=false;
        for(const ro of remoteOrders){
          if(!ro?.id)continue;
          const cur=byId.get(ro.id);
          const roTs=String(ro.updatedAt??ro.createdAt??'');
          const curTs=String(cur?.updatedAt??cur?.createdAt??'');
          if(!cur||roTs>curTs){byId.set(ro.id,ro);changed=true;}
        }
        if(changed){
          service.registry.purchaseOrders=[...byId.values()].sort((a,b)=>String(a.createdAt??'').localeCompare(String(b.createdAt??''))).slice(-100);
          await save(service.registry);
        }
      } catch {}
    };
    let lastAppliedScheduleKey=null;
    let startedAutomatically=false;
    const maybeAutoStartMonitoring=()=>{
      if(!desktopMode||!desktopPrefs.autoStartMonitoring||service.state().running||
        (authClient.enabled&&!authClient.authenticated)||!service.registry.products.length)return false;
      try {
        service.start({pcId});
        startedAutomatically=true;
        return true;
      } catch(error) {
        console.error('[vigia] Falha ao iniciar monitoramento automaticamente:',error?.message??error);
        return false;
      }
    };
    const scheduleKey=s=>s&&typeof s==='object'?`${Boolean(s.running)}:${s.epochMs??0}:${s.updatedAt??''}`:null;
    const applyMonitoringScheduleEvent=async(schedule)=>{
      if(!schedule||typeof schedule!=='object')return;
      service.setMonitoringSchedule(schedule);
      const key=scheduleKey(schedule);
      if(key&&key===lastAppliedScheduleKey)return;
      // The first VPS snapshot can arrive after this PC has already started locally.
      const keepLocalStart=lastAppliedScheduleKey===null&&startedAutomatically;
      lastAppliedScheduleKey=key;
      if(schedule.running===true&&!service.state().running&&!service.purchases.state().busy&&service.registry.products.length>0){
        try { service.start({pcId}); } catch(err) { console.error('[vigia] Falha ao iniciar monitoramento remoto:',err?.message??err); }
      } else if(schedule.running===false&&service.state().running&&!keepLocalStart){
        await service.stop().catch(()=>{});
      }
    };
    const sendPcHeartbeatNow=async()=>{
      if(!authClient.authenticated||authClient.offlineMode)return null;
      try {
        const profilesStatus=await collectProfilesStatus({projectRoot:root,dataDirectory,service});
        const lastCycleAt={};
        for(const p of service.registry.products){
          const ts=p.lastCheckedAt??p.lastAttemptAt;
          if(ts&&(p.store==='amazon'||p.store==='ml')&&(!lastCycleAt[p.store]||String(ts)>lastCycleAt[p.store])){
            lastCycleAt[p.store]=String(ts);
          }
        }
        const shopsStatus={
          amazon:{status:service.shops.amazon?.status??'stopped',message:service.shops.amazon?.message??''},
          ml:{status:service.shops.ml?.status??'stopped',message:service.shops.ml?.message??''},
        };
        const hb=await authClient.sendPcHeartbeat({pcId,name:defaultPcName(),appVersion:currentVersion??appVersion,profilesStatus,lastCycleAt,monitoringRunning:Boolean(service.state().running),shopsStatus});
        if(hb?.schedule)await applyMonitoringScheduleEvent(hb.schedule);
        for(const p of service.registry.products){
          if(p.lastCheckedAt||p.imageUrl||p.title)deltaBatcher?.queue(p);
        }
        await historyTracker?.syncFromRegistry(service.registry);
        void pullRemotePurchaseOrders();
        return hb;
      } catch {
        return null;
      }
    };
    sseClient=new VpsSseClient({
      authClient,
      pcId,
      onEvent:(eventName,payload)=>{
        if(eventName==='connected'){
          void authClient.getMonitoringState().then(s=>applyMonitoringScheduleEvent(s)).catch(()=>{});
        } else if(eventName==='config_updated'){
          if(!service.purchases.state().busy&&!registry.needsRemoteRecovery){
            void authClient.pullUserData().then(async remote=>{
              if(remote?.exists&&(remote.updatedAt!==lastAppliedRemoteUpdatedAt||remote.version!==lastAppliedRemoteVersion)&&!service.purchases.state().busy){
                await applyRemoteSafely(remote);
              }
            }).catch(()=>{});
          }
        } else if(eventName==='monitoring_schedule'){
          void applyMonitoringScheduleEvent(payload);
        } else if(eventName==='history_updated'&&payload?.pcId&&payload.pcId!==pcId&&Number(payload.syncedOrders)>0){
          void pullRemotePurchaseOrders();
        }
      },
    });
    if(authClient.authenticated&&!authClient.offlineMode){
      try {
        await ensureAccountOwner(authClient.session?.user?.id);
        if(registry.needsRemoteRecovery){
          await recoverRemoteRegistry();
        } else {
          if(authClient.pendingSync||service.purchases.recoveredChanges)await syncToVps();
          const remote=await authClient.pullUserData();
          if(remote?.exists){
            await applyRemoteSafely(remote);
          } else {
            await save(service.registry);
          }
        }
      } catch {}
      void sendPcHeartbeatNow();
      if(enableRealtimeSse)sseClient.start();
      void updater.checkAndApply();
    }
    let heartbeatRunning=false;
    let heartbeatTicks=0;
    if(authClient.enabled&&heartbeatIntervalMs>0){
      heartbeatTimer=setInterval(async()=>{
        if(heartbeatRunning||!authClient.authenticated)return;
        heartbeatRunning=true;
        try {
          heartbeatTicks++;
          const hadPendingSync=authClient.pendingSync;
          const user=await authClient.verifySession().catch(()=>null);
          if(!user||authClient.offlineMode||!authClient.authenticated)return;
          if(enableRealtimeSse&&sseClient&&!sseClient.running)sseClient.start();
          if(registry.needsRemoteRecovery){
            if(!isServiceBusy())await recoverRemoteRegistry().catch(()=>{});
            return;
          }
          if(hadPendingSync||authClient.pendingSync){
            await syncToVps();
          }
          await sendPcHeartbeatNow();
          if(heartbeatTicks%5===0){
            void updater.checkForUpdate().catch(()=>{});
          }
          const remote=await authClient.pullUserData().catch(()=>null);
          if(remote?.exists&&(remote.updatedAt!==lastAppliedRemoteUpdatedAt||remote.version!==lastAppliedRemoteVersion)&&!service.purchases.state().busy){
            await applyRemoteSafely(remote);
          }
        } finally {
          heartbeatRunning=false;
        }
      },heartbeatIntervalMs);
      heartbeatTimer.unref?.();
    }
    try{
      const recovery=await recoverAbandonedAmazonLock(dataDirectory);
      if(recovery.recovered)service.shops.amazon.message='Registro antigo recuperado. Amazon pronta para monitorar.';
    }catch(error){service.shops.amazon={status:'error',message:error.message};}
    if(service.purchases.recoveredChanges)await save(registry);
    const token=randomBytes(32).toString('hex');
    let mutationQueue=Promise.resolve();
    let desktopPrefsQueue=Promise.resolve();
    const pendingLocalStates=new Map();
    const issueLocalState=()=>{
      const now=Date.now();
      for(const [k,entry]of pendingLocalStates)if(entry.expiresAt<now)pendingLocalStates.delete(k);
      if(pendingLocalStates.size>=100){
        const oldest=pendingLocalStates.keys().next().value;
        if(oldest)pendingLocalStates.delete(oldest);
      }
      const value=randomBytes(24).toString('base64url');
      const codeVerifier=randomBytes(32).toString('base64url');
      const codeChallenge=createHash('sha256').update(codeVerifier).digest('base64url');
      pendingLocalStates.set(value,{expiresAt:now+LOCAL_STATE_TTL_MS,codeVerifier});
      return {state:value,codeChallenge};
    };
    const consumeLocalState=received=>{
      if(!received||typeof received!=='string')return null;
      const now=Date.now();
      for(const [k,entry]of pendingLocalStates)if(entry.expiresAt<now)pendingLocalStates.delete(k);
      const recvBuf=Buffer.from(received,'utf8');
      let matched=null;
      for(const key of pendingLocalStates.keys()){
        const keyBuf=Buffer.from(key,'utf8');
        if(keyBuf.length===recvBuf.length&&timingSafeEqual(keyBuf,recvBuf))matched=key;
      }
      if(!matched)return null;
      const entry=pendingLocalStates.get(matched);
      pendingLocalStates.delete(matched);
      return entry;
    };
    const staticFiles=new Map([['/','index.html'],['/index.html','index.html'],['/styles.css','styles.css'],['/app.js','app.js'],['/cards.js','cards.js'],['/product-store.js','product-store.js']]);
    const sanitizedState=()=>{
      const base={...service.state(),desktopMode,desktopPrefs};
      if(authClient.enabled&&!authClient.authenticated){
        return {...base,products:[],events:[],purchases:{busy:false,orders:[]}};
      }
      return base;
    };
    const server=createServer(async(req,res)=>{
      const json=(status,body)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(body));};
      try {
        const expectedHost=`127.0.0.1:${server.address().port}`;
        if(req.headers.host!==expectedHost)return json(403,{error:'Host não permitido.'});
        const origin=`http://${expectedHost}`;
        const url=new URL(req.url,origin);
        const isOAuthCallback=req.method==='GET'&&url.pathname==='/api/auth/callback';
        const isRootNavigation=req.method==='GET'&&url.pathname==='/'&&req.headers['sec-fetch-mode']==='navigate';
        if(!isOAuthCallback&&!isRootNavigation&&((req.headers.origin&&req.headers.origin!==origin)||req.headers['sec-fetch-site']==='cross-site'))return json(403,{error:'Origem não permitida.'});
        res.setHeader('X-Content-Type-Options','nosniff');
        res.setHeader('Referrer-Policy','no-referrer');
        res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' https://m.media-amazon.com https://images-na.ssl-images-amazon.com https://images-sa.ssl-images-amazon.com https://images-eu.ssl-images-amazon.com https://images-fe.ssl-images-amazon.com https://http2.mlstatic.com https://lh3.googleusercontent.com; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
        if(req.method==='GET'&&url.pathname==='/api/auth/start'){
          if(!authClient.enabled)return json(400,{error:'Servidor VPS não configurado.'});
          const {state:localState,codeChallenge}=issueLocalState();
          const callback=`${origin}/api/auth/callback?local_state=${encodeURIComponent(localState)}`;
          const target=`${authClient.vpsUrl}/auth/google/start?callback=${encodeURIComponent(callback)}&client_challenge=${encodeURIComponent(codeChallenge)}&client_challenge_method=S256`;
          res.writeHead(302,{Location:target,'Cache-Control':'no-store'});
          res.end();
          return;
        }
        if(isOAuthCallback){
          const receivedState=url.searchParams.get('local_state')??'';
          const consumed=consumeLocalState(receivedState);
          if(!consumed){
            return json(400,{error:'Estado de autenticação local inválido ou expirado.'});
          }
          const code=url.searchParams.get('code')??'';
          if(!code)return json(400,{error:'Código de autenticação ausente.'});
          try {
            const user=await authClient.completeCallback(code,consumed.codeVerifier);
            await ensureAccountOwner(user?.id);
            if(registry.needsRemoteRecovery){
              await recoverRemoteRegistry();
            } else {
              const remote=await authClient.pullUserData();
              if(remote?.exists){
                await applyRemoteSafely(remote);
              } else {
                await save(service.registry);
                await syncToVps();
              }
            }
            void sendPcHeartbeatNow();
            if(enableRealtimeSse)sseClient.start();
            void updater.checkAndApply();
            if(typeof onAuthComplete==='function'){try{onAuthComplete(user);}catch{}}
            if(desktopMode){
              res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'"});
              res.end('<!DOCTYPE html><html lang="pt-BR"><head><meta charset="UTF-8"><title>Vigia · Login concluído</title><style>body{margin:0;font-family:system-ui,-apple-system,sans-serif;background:#f4f3ef;color:#1d1c1a;display:grid;place-items:center;min-height:100vh;padding:24px}.card{background:#fff;border:1px solid #e2dfd7;border-radius:14px;max-width:420px;width:100%;padding:28px;box-shadow:0 10px 30px rgba(0,0,0,.06)}.badge{display:inline-block;padding:4px 10px;border-radius:999px;font-size:12px;font-weight:600;background:#1f7a4c18;color:#1f7a4c;margin-bottom:12px}h1{margin:0 0 10px;font-size:20px}p{margin:0;line-height:1.5;color:#52504a;font-size:14px}</style></head><body><main class="card"><span class="badge">Vigia · Autenticação</span><h1>Login concluído!</h1><p>Sua conta Google foi conectada com sucesso. Você já pode fechar esta aba e voltar ao aplicativo Vigia.</p></main></body></html>');
              return;
            }
            res.writeHead(302,{Location:'/', 'Cache-Control':'no-store'});
            res.end();
            return;
          } catch(error) {
            res.writeHead(400,{'Content-Type':'text/plain; charset=utf-8','Cache-Control':'no-store'});
            res.end(`Falha ao concluir login: ${error.message}`);
            return;
          }
        }
        if(req.method==='GET'&&url.pathname==='/api/state')return json(200,{...sanitizedState(),pcId,monitoringSchedule:service.monitoringSchedule,auth:authClient.state(origin),update:updater.state(),token,apiVersion,appVersion});
        if(req.method==='GET'&&url.pathname==='/api/devices'){
          if(!authClient.authenticated)return json(401,{error:'Faça login para gerenciar dispositivos.'});
          try {
            const [devRes,pcsRes]=await Promise.all([
              authClient.listPairedDevices(),
              authClient.listPcs().catch(()=>({pcs:[],schedule:service.monitoringSchedule})),
            ]);
            if(pcsRes?.schedule)service.setMonitoringSchedule(pcsRes.schedule);
            return json(200,{pcId,devices:devRes?.devices??[],pcs:pcsRes?.pcs??[],schedule:pcsRes?.schedule??service.monitoringSchedule});
          } catch(error){return json(error.status??400,{error:error.message});}
        }
        if(req.method==='GET'&&url.pathname==='/api/availability-history'){
          if(authClient.enabled&&!authClient.authenticated)return json(401,{error:'Faça login com sua conta Google para continuar.'});
          const filterProductId=url.searchParams.get('productId')||null;
          const localEntries=service.registry.availabilityHistory.filter(row=>!filterProductId||row.productId===filterProductId);
          if(authClient.authenticated&&!authClient.offlineMode){
            try {
              const remote=await authClient.getAvailabilityHistory({productId:filterProductId,limit:500});
              if(Array.isArray(remote?.entries)){
                const merged=new Map();
                for(const item of remote.entries){if(item?.id)merged.set(item.id,item);}
                for(const item of localEntries){
                  if(!item?.id||merged.has(item.id))continue;
                  const itemMs=Date.parse(item.at);
                  const dup=Number.isFinite(itemMs)&&[...merged.values()].some(r=>r.productId===item.productId&&Math.abs(Date.parse(r.at)-itemMs)<=180000);
                  if(!dup)merged.set(item.id,item);
                }
                const sorted=[...merged.values()].sort((a,b)=>String(b.at??'').localeCompare(String(a.at??'')));
                return json(200,{entries:sorted});
              }
            } catch {}
          }
          return json(200,{entries:localEntries.slice().reverse()});
        }
        if(req.method==='GET'&&url.pathname==='/api/admin/allowlist'){
          if(!authClient.authenticated)return json(401,{error:'Faça login para continuar.'});
          try {return json(200,await authClient.adminListAllowlist());}catch(error){return json(error.status??400,{error:error.message});}
        }
        if(req.method==='GET'&&url.pathname==='/api/admin/browser-tests'){
          try {requireAdmin();return json(200,browserTests.state());}catch(error){return json(error.status??400,{error:error.message});}
        }
        if(req.method==='GET'&&/^\/api\/admin\/browser-tests\/runs\/[^/]+\/screenshot$/.test(url.pathname)){
          try {
            requireAdmin();
            const runId=safeDecodeParam(url.pathname.split('/')[5]);
            const png=await browserTests.getScreenshotBuffer(runId);
            res.writeHead(200,{'Content-Type':'image/png','Cache-Control':'no-store'});
            res.end(png);
            return;
          }catch(error){return json(error.status??400,{error:error.message});}
        }
        if(req.method==='GET'&&staticFiles.has(url.pathname)){
          const file=staticFiles.get(url.pathname);res.writeHead(200,{'Content-Type':file.endsWith('.js')?'text/javascript; charset=utf-8':file.endsWith('.css')?'text/css; charset=utf-8':'text/html; charset=utf-8','Cache-Control':'no-store'});res.end(await readFile(join(directory,file)));return;
        }
        if(!url.pathname.startsWith('/api/'))return json(404,{error:'Página não encontrada.'});
        if(req.headers['x-vigia-token']!==token)return json(403,{error:'Atualize o painel antes de continuar.'});
        if(!String(req.headers['content-type']??'').startsWith('application/json'))return json(415,{error:'Formato não suportado.'});
        let body='';for await(const chunk of req){body+=chunk;if(Buffer.byteLength(body)>65536)return json(413,{error:'Solicitação muito grande.'});}
        let input;try{input=JSON.parse(body||'{}');}catch{return json(400,{error:'Dados inválidos.'});}
        if(!input||typeof input!=='object'||Array.isArray(input))return json(400,{error:'Dados inválidos.'});
        if(req.method==='POST'&&url.pathname==='/api/auth/logout'){
          await service.stop();
          await authClient.logout();
          await clearAccountLocalState();
          return json(200,{...sanitizedState(),auth:authClient.state(origin),update:updater.state(),apiVersion});
        }
        if(authClient.enabled&&!authClient.authenticated)return json(401,{error:'Faça login com sua conta Google para continuar.'});
        if(req.method==='PATCH'&&url.pathname==='/api/desktop-prefs'){
          if(!desktopMode)return json(404,{error:'Preferências disponíveis apenas no Vigia Desktop.'});
          const result=desktopPrefsQueue.then(async()=>{
            const next=await saveDesktopPrefs(dataDirectory,input);
            try {
              await onDesktopPrefsChange?.(next);
            } catch(error) {
              await saveDesktopPrefs(dataDirectory,desktopPrefs);
              throw error;
            }
            desktopPrefs=next;
            return {ok:true,desktopPrefs};
          });
          desktopPrefsQueue=result.catch(()=>{});
          return json(200,await result);
        }
        if(req.method==='POST'&&url.pathname==='/api/auth/sync'){
          if(registry.needsRemoteRecovery){
            if(!isServiceBusy())await recoverRemoteRegistry();
          }else await syncToVps();
          return json(200,{...sanitizedState(),auth:authClient.state(origin),update:updater.state(),apiVersion});
        }
        if(req.method==='POST'&&url.pathname==='/api/devices/pairing-token'){
          try {
            const created=await authClient.createPairingToken(pcId);
            const qrMatrix=generateQrMatrix(created.qrPayload);
            return json(200,{...created,pcId,qrMatrix});
          }catch(error){return json(error.status??400,{error:error.message});}
        }
        if(req.method==='DELETE'&&url.pathname.startsWith('/api/devices/')){
          const deviceId=safeDecodeParam(url.pathname.slice('/api/devices/'.length));
          try {return json(200,await authClient.revokePairedDevice(deviceId));}catch(error){return json(error.status??400,{error:error.message});}
        }
        if(req.method==='POST'&&url.pathname==='/api/monitoring/interval'){
          const intervalSeconds=Number(input.intervalSeconds);
          const isAdmin=!authClient.enabled||authClient.user?.role==='admin';
          if(isAdmin){
            if(!Number.isInteger(intervalSeconds)||intervalSeconds<1||intervalSeconds>86400){
              return json(400,{error:'O intervalo deve ser um número inteiro a partir de 1 segundo.'});
            }
          }else if(!Number.isInteger(intervalSeconds)||intervalSeconds<15||intervalSeconds>120){
            return json(400,{error:'O intervalo deve ser um número inteiro entre 15 e 120 segundos.'});
          }
          try {
            let schedule=null;
            if(authClient.authenticated&&!authClient.offlineMode){
              schedule=await authClient.setMonitoringControl({intervalSeconds,pcId});
            }
            if(schedule){
              service.setMonitoringSchedule(schedule);
            } else {
              service.setMonitoringSchedule({...(service.monitoringSchedule??{}),intervalSeconds,intervalMs:intervalSeconds*1000});
            }
            return json(200,{ok:true,intervalSeconds,schedule:service.monitoringSchedule});
          }catch(error){return json(error.status??400,{error:error.message});}
        }
        if(req.method==='POST'&&url.pathname==='/api/admin/allowlist'){
          try {return json(200,await authClient.adminAddEmail(input));}catch(error){return json(error.status??400,{error:error.message});}
        }
        if(req.method==='DELETE'&&url.pathname.startsWith('/api/admin/allowlist/')){
          const targetEmail=safeDecodeParam(url.pathname.slice('/api/admin/allowlist/'.length));
          try {return json(200,await authClient.adminRemoveEmail(targetEmail));}catch(error){return json(error.status??400,{error:error.message});}
        }
        if(req.method==='POST'&&url.pathname==='/api/admin/browser-tests/run'){
          try {
            requireAdmin();
            const run=await browserTests.start(String(input.testId??'').trim());
            return json(202,{run,state:browserTests.state()});
          }catch(error){return json(error.status??400,{error:error.message});}
        }
        if(req.method==='POST'&&url.pathname==='/api/admin/browser-tests/run-batch'){
          try {
            requireAdmin();
            const batch=await browserTests.startBatch({category:String(input.category??'all').trim()});
            return json(202,{batch,state:browserTests.state()});
          }catch(error){return json(error.status??400,{error:error.message});}
        }
        if(req.method==='POST'&&url.pathname==='/api/admin/browser-tests/cancel'){
          try {
            requireAdmin();
            const result=await browserTests.cancel();
            return json(200,{...result,state:browserTests.state()});
          }catch(error){return json(error.status??400,{error:error.message});}
        }
        if(req.method==='DELETE'&&url.pathname==='/api/admin/browser-tests/history'){
          try {
            requireAdmin();
            return json(200,await browserTests.clearHistory());
          }catch(error){return json(error.status??400,{error:error.message});}
        }
        if(req.method==='POST'&&url.pathname==='/api/updates/apply'){
          if(service.purchases.state().busy){
            return json(409,{error:'Aguarde a compra em andamento antes de atualizar o Vigia.'});
          }
          if(service.state().running){
            if(authClient.authenticated&&!authClient.offlineMode){
              const schedule=await authClient.setMonitoringControl({action:'stop',pcId}).catch(()=>null);
              if(schedule){service.setMonitoringSchedule(schedule);lastAppliedScheduleKey=scheduleKey(schedule);}
            }
            await service.stop();
          }
          if(updater.status==='ready'){
            await updater.applyReadyUpdate();
          } else {
            void updater.checkAndApply();
          }
          return json(200,{...sanitizedState(),auth:authClient.state(origin),update:updater.state(),apiVersion});
        }
        const operation=async()=>{
          let shouldSync=false;
          if(req.method==='POST'&&url.pathname==='/api/products'){await service.add(input);shouldSync=true;}
          else if(req.method==='PATCH'&&url.pathname==='/api/settings'){await service.updateSettings(input,{isAdmin:!authClient.enabled||authClient.user?.role==='admin'});shouldSync=true;}
          else if(req.method==='POST'&&url.pathname==='/api/import'){
            const references=referenceProducts??JSON.parse(await readFile(join(directory,'server/reference-products.json'),'utf8'));
            await service.importProducts(references);
            shouldSync=true;
          }
          else if(req.method==='PATCH'&&/^\/api\/products\/[^/]+$/.test(url.pathname)){await service.edit(safeDecodeParam(url.pathname.split('/').at(-1)),input);shouldSync=true;}
          else if(req.method==='DELETE'&&/^\/api\/products\/[^/]+$/.test(url.pathname)){await service.remove(safeDecodeParam(url.pathname.split('/').at(-1)));shouldSync=true;}
          else if(req.method==='POST'&&url.pathname==='/api/monitor/start'){
            if(authClient.enabled){
              const verified=await authClient.verifySession().catch(err=>{
                if(err.status===401)return null;
                throw err;
              });
              if(!verified||!authClient.authenticated){
                const e=new Error('Sessão revogada ou expirada. Faça login novamente.');
                e.status=401;
                throw e;
              }
              if(!authClient.offlineMode){
                const schedule=await authClient.setMonitoringControl({action:'start',pcId}).catch(()=>null);
                if(schedule){service.setMonitoringSchedule(schedule);lastAppliedScheduleKey=scheduleKey(schedule);}
              }
            }
            service.start({pcId});
          }
          else if(req.method==='POST'&&url.pathname==='/api/monitor/stop'){
            const vpsStopPromise=(authClient.authenticated&&!authClient.offlineMode)
              ?authClient.setMonitoringControl({action:'stop',pcId}).then(schedule=>{
                if(schedule){service.setMonitoringSchedule(schedule);lastAppliedScheduleKey=scheduleKey(schedule);}
                return schedule;
              }).catch(()=>null)
              :Promise.resolve(null);
            await Promise.all([service.stop(),vpsStopPromise]);
          }
          else if(req.method==='POST'&&url.pathname==='/api/notifications/test')await service.notify({id:randomBytes(16).toString('hex'),title:'Vigia · teste de notificação',message:'Os alertas de disponibilidade e Pix aparecem nas notificações do Windows.'});
          else if(req.method==='POST'&&/^\/api\/purchases\/[^/]+\/resolve$/.test(url.pathname)){await service.purchases.resolve(safeDecodeParam(url.pathname.split('/')[3]));shouldSync=true;void historyTracker?.syncFromRegistry(service.registry);}
          else if(req.method==='POST'&&/^\/api\/accounts\/(amazon|ml)\/(monitor|purchase)\/(open|close)$/.test(url.pathname)) {
            const [,,,store,purpose,operation]=url.pathname.split('/');
            if(operation==='open')await service.openLogin(store,purpose);else await service.closeLogin(store,purpose);
          }
          else {const e=new Error('Ação não encontrada.');e.status=404;throw e;}
          if(shouldSync)await syncToVps();
          return {...sanitizedState(),auth:authClient.state(origin),update:updater.state(),apiVersion};
        };
        const result=mutationQueue.then(operation);mutationQueue=result.catch(()=>{});
        try {return json(200,await result);}catch(error){return json(error.status??400,{error:error.message});}
      } catch(error) {if(!res.headersSent)json(error.status??500,{error:error.status?error.message:'Não foi possível concluir a solicitação: '+error.message});else res.end();}
    });
    server.requestTimeout=30000;
    return {server,service,authClient,updater,browserTests,pcId,deltaBatcher,historyTracker,sseClient,
      get desktopPrefs(){return desktopPrefs;},maybeAutoStartMonitoring,
      async close(){if(heartbeatTimer){clearInterval(heartbeatTimer);heartbeatTimer=null;}sseClient?.stop();deltaBatcher?.reset();historyTracker?.reset();await browserTests.close();await service.close();await mutationQueue;await desktopPrefsQueue;server.closeAllConnections();if(server.listening)await new Promise(resolve=>server.close(resolve));await unlock();}};
  } catch(error){if(heartbeatTimer){clearInterval(heartbeatTimer);heartbeatTimer=null;}sseClient?.stop();deltaBatcher?.reset();historyTracker?.reset();await unlock();throw error;}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  loadLocalEnv(join(directory,'.env'));
  try {
    let app;
    const restartSelf=async()=>{
      setTimeout(async()=>{
        try{if(app)await app.close();}catch{}
        const child=spawn(process.execPath,[fileURLToPath(import.meta.url)],{cwd:directory,detached:true,stdio:'ignore',env:process.env});
        child.unref();
        process.exit(0);
      },1200);
    };
    app=await createApplication({onRestart:restartSelf});
    const port=Number(process.env.VIGIA_PORT??4318);
    app.server.on('error',e=>{console.error('Não foi possível abrir o painel:',e.message);void app.close().finally(()=>{process.exitCode=1;});});
    app.server.listen(port,'127.0.0.1',()=>console.log(`Vigia: http://127.0.0.1:${app.server.address().port}\nCtrl+C encerra o serviço e os monitores.`));
    let closing=false;
    const shutdown=()=>{if(closing)return;closing=true;void app.close().catch(e=>{console.error(e.message);process.exitCode=1;});};
    process.on('SIGINT',shutdown);process.on('SIGTERM',shutdown);
  } catch(error){console.error('Falha ao iniciar:',error.message);process.exitCode=1;}
}
