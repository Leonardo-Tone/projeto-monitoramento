import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { EventEmitter } from 'node:events';
import { closeOwnedBrowser } from './browser-cleanup.mjs';
import { gotoAmazonPage, isAmazonShoppingWall } from './amazon-navigation.mjs';

export const CHROME_CACHE_FLAGS=['--disk-cache-size=52428800','--media-cache-size=10485760'];
const CACHE_CLEANUP_MARKER='.vigia-cache-cleaned';
const CACHE_CLEANUP_TARGETS=[
  ['Default','Cache'],
  ['Default','Code Cache'],
  ['Default','GPUCache'],
  ['Default','Service Worker','CacheStorage'],
  ['Default','Service Worker','ScriptCache'],
  ['Default','History'],
  ['Default','History-journal'],
  ['Default','Visited Links'],
  ['Default','Top Sites'],
  ['Default','Top Sites-journal'],
  ['GrShaderCache'],
  ['GraphiteDawnCache'],
  ['ShaderCache'],
];

async function pathSizeBytes(target) {
  let info;
  try { info=await stat(target); } catch { return 0; }
  if(!info.isDirectory())return info.size;
  let total=0;
  let entries=[];
  try { entries=await readdir(target,{withFileTypes:true}); } catch { return 0; }
  for(const entry of entries){
    total+=await pathSizeBytes(join(target,entry.name));
  }
  return total;
}

export async function cleanupProfileCache(userDataDir,{force=false,maxAgeMs=24*60*60*1000,maxBytes=150*1024*1024,now=Date.now()}={}) {
  if(!userDataDir)return {cleaned:false,removed:0,freedBytes:0,reason:'invalid_dir'};
  try { await stat(userDataDir); } catch { return {cleaned:false,removed:0,freedBytes:0,reason:'missing_dir'}; }
  const markerPath=join(userDataDir,CACHE_CLEANUP_MARKER);
  if(!force){
    let lastCleaned=0;
    try { lastCleaned=Number(await readFile(markerPath,'utf8'))||0; } catch {}
    const ageExceeded=!lastCleaned||(now-lastCleaned)>=maxAgeMs;
    if(!ageExceeded){
      let totalBytes=0;
      for(const parts of CACHE_CLEANUP_TARGETS){
        totalBytes+=await pathSizeBytes(join(userDataDir,...parts));
        if(totalBytes>=maxBytes)break;
      }
      if(totalBytes<maxBytes)return {cleaned:false,removed:0,freedBytes:0,reason:'threshold_not_met'};
    }
  }
  let removed=0,freedBytes=0;
  for(const parts of CACHE_CLEANUP_TARGETS){
    const full=join(userDataDir,...parts);
    const size=await pathSizeBytes(full);
    if(size===0){
      try { await stat(full); } catch { continue; }
    }
    try {
      await rm(full,{recursive:true,force:true});
      removed++;
      freedBytes+=size;
    } catch {}
  }
  await writeFile(markerPath,String(now),'utf8').catch(()=>{});
  return {cleaned:true,removed,freedBytes,reason:force?'forced':'threshold'};
}

export async function cleanupAllProfileCaches({projectRoot,dataDirectory,force=false,maxAgeMs,maxBytes,now}={}) {
  const dirs=new Set([
    chromeProfile(projectRoot,dataDirectory,'ml','monitor').userDataDir,
    chromeProfile(projectRoot,dataDirectory,'ml','purchase').userDataDir,
  ]);
  const results=[];
  for(const dir of dirs){
    results.push({userDataDir:dir,...await cleanupProfileCache(dir,{force,maxAgeMs,maxBytes,now})});
  }
  return results;
}

export const accountKeys=['amazon/monitor','amazon/purchase','ml/monitor','ml/purchase'];
const TRANSIENT_SESSION_RE=/target closed|session closed|connection closed|browser disconnected|session with given id not found|target with given id not found|a sessão do chrome foi encerrada/i;
export function isTransientBrowserSessionError(error) {
  return error?.code==='BROWSER_DISCONNECTED'||TRANSIENT_SESSION_RE.test(String(error?.message??error??''));
}
export function chromeProfile(projectRoot,dataDirectory,store,purpose) {
  const key=`${store}/${purpose}`;
  if(!accountKeys.includes(key))throw new Error('Conta ou finalidade inválida.');
  // Both stores share one profile per purpose. In Desktop mode store both under userData;
  // in dev mode preserve the existing ML v3 monitor login path.
  const userDataDir=process.env.VIGIA_DESKTOP==='1'
    ?join(dataDirectory,'chrome-profiles',purpose)
    :purpose==='monitor'
      ?join(projectRoot,'Mercado_Livre','perfis','ml-chrome-headless-v3')
      :join(dataDirectory,'chrome-profiles','purchase');
  return {key,userDataDir,profileDirectory:'Default',label:purpose==='monitor'?'Monitoramento · Amazon e Mercado Livre':'Compra · Amazon e Mercado Livre'};
}
export async function launchDedicatedProfile({projectRoot,dataDirectory,store,purpose,headless,integracaoLoader=null,puppeteerLoader=null}) {
  const profile=chromeProfile(projectRoot,dataDirectory,store,purpose);
  const {localizarChrome,iniciarIntegracao}=integracaoLoader
    ?await integracaoLoader()
    :await import(pathToFileURL(join(projectRoot,'Mercado_Livre','integracao-native.mjs')).href);
  const executablePath=localizarChrome();if(!executablePath)throw new Error('Chrome não encontrado. Configure ML_CHROME_EXECUTABLE.');
  await mkdir(profile.userDataDir,{recursive:true});
  await cleanupProfileCache(profile.userDataDir,{force:false}).catch(()=>{});
  if(headless===false){
    const runtimeMod=puppeteerLoader
      ?await puppeteerLoader()
      :await import(pathToFileURL(join(projectRoot,'Mercado_Livre','puppeteer-headless-runtime','src','puppeteer-runtime.js')).href);
    const puppeteer=runtimeMod.default??runtimeMod;
    const browser=await puppeteer.launch({
      executablePath,
      headless:false,
      userDataDir:profile.userDataDir,
      defaultViewport:null,
      protocolTimeout:15000,
      args:[`--profile-directory=${profile.profileDirectory}`,'--start-maximized',...CHROME_CACHE_FLAGS],
    });
    return {browser,profile};
  }
  const {browser}=await iniciarIntegracao({executablePath,headless,userDataDir:profile.userDataDir,timeout:15000,args:[`--profile-directory=${profile.profileDirectory}`,...CHROME_CACHE_FLAGS]});
  return {browser,profile};
}

// One Chrome process per profile, with independent pages and lifetimes for each consumer.
export function createProfilePool(launcher=launchDedicatedProfile) {
  const entries=new Map();
  const retire=(entry,key)=>entry.closing??=closeOwnedBrowser(entry.browser).finally(()=>{
    if(entries.get(key)===entry)entries.delete(key);
  });
  return {async acquire(options){
    const profile=chromeProfile(options.projectRoot,options.dataDirectory,options.store,options.purpose);
    const key=profile.userDataDir.toLowerCase();
    let entry=entries.get(key);
    if(entry?.closing){await entry.closing;return this.acquire(options);}
    if(entry?.disconnected){await retire(entry,key);return this.acquire(options);}
    if(entry&&entry.headless!==options.headless)throw new Error('Encerre a preparação do perfil compartilhado antes de monitorar.');
    if(!entry){
      entry={users:0,headless:options.headless};entries.set(key,entry);
      entry.ready=Promise.resolve().then(()=>launcher(options)).then(({browser})=>{
        entry.browser=browser;
        browser.once('disconnected',()=>{entry.disconnected=true;});
        return browser;
      }).catch(error=>{if(entries.get(key)===entry)entries.delete(key);throw error;});
    }
    entry.users++;
    const native=await entry.ready;
    const pages=new Set();
    const lease=new EventEmitter();
    let closing;
    const isCurrent=()=>!closing&&!entry.closing&&!entry.disconnected&&entries.get(key)===entry;
    const disconnected=()=>lease.emit('disconnected');
    native.once('disconnected',disconnected);
    lease.pages=async()=>{
      if(!isCurrent())throw Object.assign(new Error('A sessão do Chrome foi encerrada.'),{code:'BROWSER_DISCONNECTED'});
      try{return typeof native.pages==='function'?await native.pages():[...pages];}
      catch(error){if(isTransientBrowserSessionError(error))entry.disconnected=true;throw error;}
    };
    lease.newPage=async()=>{
      if(!isCurrent())throw Object.assign(new Error('A sessão do Chrome foi encerrada.'),{code:'BROWSER_DISCONNECTED'});
      try{const page=await native.newPage();pages.add(page);page.once('close',()=>pages.delete(page));return page;}
      catch(error){if(isTransientBrowserSessionError(error))entry.disconnected=true;throw error;}
    };
    if(options.purpose==='monitor'&&options.headless){
      lease.isCurrent=isCurrent;
      lease.reportFailure=store=>{
        entry.failures??=new Map();
        entry.failures.set(store,Date.now());
        return [...entry.failures].some(([other,at])=>other!==store&&Date.now()-at<=60000);
      };
      lease.clearFailure=store=>entry.failures?.delete(store);
      lease.resetPages=()=>Promise.allSettled([...pages].map(page=>Promise.race([
        page.close(),
        new Promise(resolve=>setTimeout(resolve,3000)),
      ])));
      lease.restart=async()=>{
        if(entries.get(key)===entry)await retire(entry,key);
        else if(entry.closing)await entry.closing;
      };
    }
    lease.close=()=>closing??=(async()=>{
      native.off('disconnected',disconnected);
      entry.users--;
      try {
        if(entry.closing)await entry.closing;
        else if(entry.users===0){
          if(entries.get(key)===entry)await retire(entry,key);
        }else await Promise.allSettled([...pages].map(page=>Promise.race([
          page.close(),
          new Promise(resolve=>setTimeout(resolve,3000)),
        ])));
      }finally{lease.emit('disconnected');}
    })();
    return {browser:lease,profile};
  },
  async release(projectRoot,dataDirectory,store='ml',purpose='monitor'){
    const profile=chromeProfile(projectRoot,dataDirectory,store,purpose);
    const key=profile.userDataDir.toLowerCase();
    const entry=entries.get(key);
    if(entry){
      if(entry.closing)await entry.closing;
      else if(entry.browser)await retire(entry,key);
    }
  }};
}
const sharedProfiles=createProfilePool();
export const launchProfile=options=>sharedProfiles.acquire(options);
export const releaseProfile=(projectRoot,dataDirectory,store,purpose)=>sharedProfiles.release(projectRoot,dataDirectory,store,purpose);
export async function openAccountLogin(options) {
  const {browser}=await launchProfile({...options,headless:false});
  try {
    const existingPages=typeof browser.pages==='function'?await browser.pages().catch(()=>[]):[];
    const blankPage=existingPages.find(p=>!p.isClosed?.()&&/^(?:about:blank|chrome:\/\/newtab\/?)$/i.test(p.url?.()??''));
    const page=blankPage??await browser.newPage();
    if(options.store==='amazon')await gotoAmazonPage(page,'https://www.amazon.com.br/',{timeout:20000});
    else await page.goto('https://www.mercadolivre.com.br/',{waitUntil:'domcontentloaded',timeout:20000});
    await page.bringToFront().catch(()=>{});
    return browser;
  } catch(error){await browser.close();throw error;}
}

// Transport runs inside the Amazon monitoring profile; session cookies never enter the UI.
export function profileFetch(page,{timeoutMs=12000,ErrorClass=Error,onHtml=null,recoverShoppingWall=null}={}) {
  const fail=(message,code='PROFILE_ACCESS')=>{throw new ErrorClass(message,{code,blocking:true});};
  let recovery, recoveryVersion=0;
  const read=async target=>{
    if(page.isClosed?.())throw Object.assign(new Error('Target closed: aba de monitoramento Amazon encerrada.'),{code:'BROWSER_DISCONNECTED'});
    let timer;
    return Promise.race([
      page.evaluate(async({url,timeoutMs})=>{
        const controller=new AbortController();const timer=setTimeout(()=>controller.abort(),timeoutMs);
        try {
          const response=await fetch(url,{credentials:'same-origin',cache:'no-store',redirect:'follow',signal:controller.signal,headers:{Accept:'text/html, */*','Accept-Language':'pt-BR,pt;q=0.9','Cache-Control':'no-cache'}});
          const html=[200,403,429,503].includes(response.status)?await response.text():'';
          return {status:response.status,url:response.url,html};
        } finally {clearTimeout(timer);}
      },{url:target.href,timeoutMs}),
      new Promise((_,reject)=>{timer=setTimeout(()=>reject(Object.assign(new Error('Runtime.callFunctionOn timed out (profileFetch).'),{code:'CHROME_TIMEOUT'})),timeoutMs+5000);}),
    ]).finally(()=>clearTimeout(timer));
  };
  return async url=>{
    const target=new URL(url);
    if(target.origin!=='https://www.amazon.com.br')fail('Origem Amazon inválida.');
    const version=recoveryVersion;
    let result=await read(target);
    if(isAmazonShoppingWall(result.url,result.html)){
      const manual='A Amazon exige verificação manual na página “Continuar comprando”.';
      if(!recoverShoppingWall)fail(manual,'CAPTCHA');
      // A delayed response may still contain the wall after another read cleared it.
      if(version===recoveryVersion){
        recovery??=recoverShoppingWall(target.href).then(()=>{recoveryVersion++;}).finally(()=>{recovery=null;});
        try{
          await recovery;
        }catch(error){
          if(error.code==='CAPTCHA')fail(error.message,'CAPTCHA');
          throw error;
        }
      }
      result=await read(target);
      if(isAmazonShoppingWall(result.url,result.html))fail(manual,'CAPTCHA');
    }
    const final=new URL(result.url);
    if(final.origin!==target.origin||/\/ap\/|captcha|challenge|account-verification/i.test(final.pathname))fail('A Amazon exige login ou verificação manual no perfil de monitoramento.','SESSION_REQUIRED');
    if(result.status===200&&onHtml)onHtml(result.html,target);
    return {status:result.status,text:async()=>result.status===200?result.html:''};
  };
}
