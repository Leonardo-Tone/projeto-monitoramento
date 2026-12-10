import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { candidates, resolveMlPayment } from './purchase-rules.mjs';
import { runPurchase } from './purchase-runner.mjs';
import { amazonCandidates } from './amazon-purchase.mjs';
import { runAmazonHybridPurchase } from './amazon-fast-purchase.mjs';
import { isTransientBrowserSessionError } from './profiles.mjs';
import { isCaptchaError } from './captcha-resolver.mjs';
import { verifyPurchaseHistory } from './account-verification.mjs';

export const AMAZON_ATTACK_MAX_ATTEMPTS = 10;
export const AMAZON_ATTACK_BACKOFF_MS = [1000, 2000, 4000, 8000, 15000, 25000, 35000, 45000, 45000];
export const AMAZON_503_BACKOFF_MS = 45000;

export function isTransientAmazonPreFinalizationError(error) {
  if (!error) return false;
  if (['SESSION_REQUIRED', 'CAPTCHA'].includes(error.code) || isCaptchaError(error)) return false;
  if (error.transient === true) return true;
  if (['OUT_OF_STOCK', 'NO_DELIVERY_OPTION', 'HTTP_503', 'NETWORK_TIMEOUT', 'CHROME_TIMEOUT'].includes(error.code)) return true;
  if (isTransientBrowserSessionError(error)) return true;
  const msg = String(error.message ?? '');
  return /HTTP 503|não está disponível para entrega no endereço selecionado|sem estoque|demorou demais|timed? ?out/i.test(msg);
}

export function computeAmazonRetryDelayMs(attempt, error, {
  backoffMs = AMAZON_ATTACK_BACKOFF_MS,
  http503Ms = AMAZON_503_BACKOFF_MS,
  jitter = 0.15,
  random = Math.random,
} = {}) {
  const is503 = error?.code === 'HTTP_503' || error?.status === 503 || /HTTP 503/i.test(String(error?.message ?? ''));
  if (is503) return Math.min(45_000, Math.max(0, Number(http503Ms) || AMAZON_503_BACKOFF_MS));
  const idx = Math.max(0, Math.min(backoffMs.length - 1, (Number(attempt) || 1) - 1));
  const base = Math.max(0, Number(backoffMs[idx]) || 1000);
  const factor = 1 + ((random() * 2) - 1) * jitter;
  return Math.min(45_000, Math.max(0, Math.round(base * factor)));
}

const ordersPage=store=>store==='amazon'?'Meus Pedidos da Amazon':'Minhas compras';

export class PurchaseManager {
  constructor({registry,save,projectRoot,dataDirectory,getSettings,getProducts,getExpectedStores,isPurchaseProfileOpen,notify,onProductsDisarmed=null,claimPurchase=null,completePurchaseClaim=null,runner=runPurchase,amazonRunner=runAmazonHybridPurchase,amazonWarmSession=null,onCaptcha=null,amazonAttackMaxAttempts=AMAZON_ATTACK_MAX_ATTEMPTS,amazonAttackBackoffMs=AMAZON_ATTACK_BACKOFF_MS,amazon503BackoffMs=AMAZON_503_BACKOFF_MS,sleep=null,verifyHistory=verifyPurchaseHistory,pauseMonitoring=async()=>()=>{}}) {
    Object.assign(this,{registry,save,projectRoot,dataDirectory,getSettings,getProducts,getExpectedStores,isPurchaseProfileOpen,notify,onProductsDisarmed,claimPurchase,completePurchaseClaim,runner,amazonRunner,amazonWarmSession,onCaptcha,amazonAttackMaxAttempts,amazonAttackBackoffMs,amazon503BackoffMs,sleep,verifyHistory,pauseMonitoring});
    registry.purchaseOrders??=[];
    this.recoveredChanges=false;
    // Never repeat a request whose result could have reached the marketplace.
    for(const order of registry.purchaseOrders){
      if(['QUEUED','PAUSING_MONITORS','REVALIDATING','CART','CHECKOUT','FINALIZING','WAITING_HUMAN','RESUMING'].includes(order.status)){order.status='UNCERTAIN';order.human=null;order.message='Execução anterior interrompida. Verifique '+ordersPage(order.store)+' antes de rearmar.';this.recoveredChanges=true;}
      if(['PIX_PENDING','CARD_PAID'].includes(order.status)&&this.disarmProducts(order).length){order.autoDisabledAt??=new Date().toISOString();this.recoveredChanges=true;}
      if(order.historyVerification?.status==='PENDING'){order.historyVerification={status:'UNAVAILABLE'};this.recoveredChanges=true;}
    }
    this.cycles=new Map();this.consumed=new Map();this.exhaustedAmazonByProduct=new Map();this.task=null;this.controller=null;this.paused=true;
  }
  resetCycles(){this.cycles.clear();this.consumed.clear();this.exhaustedAmazonByProduct.clear();this.amazonConsumed=0;this.paused=false;}
  noteAmazonObservation(product,qualified){
    if(!product||product.store!=='amazon'||qualified?.error)return;
    const eligibleNow=qualified.available===true&&qualified.eligible!==false;
    if(!eligibleNow)this.exhaustedAmazonByProduct.delete(product.id);
  }
  isAmazonAodSuppressed(item){
    const rec=this.exhaustedAmazonByProduct.get(item?.productId);
    if(!rec)return false;
    if(rec.offerId&&item?.offerId&&rec.offerId!==item.offerId){
      this.exhaustedAmazonByProduct.delete(item.productId);
      return false;
    }
    return true;
  }
  invalidateCycle(store){const previous=this.cycles.get(store);if(previous)previous.ok=false;}
  state(){return {busy:Boolean(this.task),error:this.failure??null,orders:this.registry.purchaseOrders.slice(-50)};}
  disarmProducts(order){
    const ids=new Set(order.items.map(item=>item.productId));const disarmedIds=[];
    for(const product of this.getProducts())if(ids.has(product.id)&&(product.auto||product.priority)){product.auto=false;product.priority=false;disarmedIds.push(product.id);}
    return disarmedIds;
  }
  async cycle(store,{ids=[],ok=true,terminal=false,products}={}) {
    const previous=this.cycles.get(store);this.cycles.set(store,{sequence:(previous?.sequence??0)+1,ids,ok,terminal,products});
    const settings=structuredClone(this.getSettings());
    if(this.failure||this.paused||this.task)return;
    const stores=this.getExpectedStores();
    const fresh=key=>this.cycles.get(key)?.sequence>(this.consumed.get(key)??0);
    const ml=this.cycles.get('ml'),amazon=this.cycles.get('amazon');
    let platform='ml',items=[];
    const mlReady=settings.ml.purchase.enabled&&stores.every(key=>this.cycles.get(key)?.terminal||fresh(key));
    if(mlReady&&ml?.ok&&!ml.terminal){
      items=candidates(ml.products??this.getProducts(),this.registry.purchaseOrders,new Set(ml.ids));
    }
    if(!items.length&&settings.amazon?.purchase?.enabled&&amazon?.ok&&!amazon.terminal&&
        amazon.sequence>(this.amazonConsumed??0)){
      platform='amazon';
      this.amazonConsumed=amazon.sequence;
      items=amazonCandidates(amazon.products??this.getProducts(),this.registry.purchaseOrders,new Set(amazon.ids),settings.amazon)
        .filter(item=>!this.isAmazonAodSuppressed(item))
        .slice(0,1);
    }
    if(mlReady)for(const key of stores)this.consumed.set(key,this.cycles.get(key).sequence);
    if(!items.length)return;
    return this.startPurchase(platform,items,settings);
  }
  async triggerAmazonProduct(product){
    const settings=structuredClone(this.getSettings());
    if(this.failure||this.paused||this.task||!product||product.store!=='amazon'||!settings.amazon?.purchase?.enabled)return;
    const items=amazonCandidates([product],this.registry.purchaseOrders,new Set([product.id]),settings.amazon)
      .filter(item=>!this.isAmazonAodSuppressed(item))
      .slice(0,1);
    if(!items.length)return;
    return this.startPurchase('amazon',items,settings);
  }
  async triggerPriorityAmazonCheckout({product,item,preOpenedCheckout}){
    const settings=structuredClone(this.getSettings());
    if(this.failure||this.paused||this.task||!product||!item||product.store!=='amazon'||!settings.amazon?.purchase?.enabled)return;
    const blockedOrders=this.registry.purchaseOrders.filter(o=>!['CANCELLED','CLOSED'].includes(o.status));
    const blockedIds=new Set(blockedOrders.flatMap(o=>o.items.map(i=>i.productId)));
    const blockedAsins=new Set(blockedOrders.filter(o=>o.store==='amazon').flatMap(o=>o.items.map(i=>i.itemId)));
    if(blockedIds.has(product.id)||blockedAsins.has(product.code))return;
    this.exhaustedAmazonByProduct.delete(product.id);
    return this.startPurchase('amazon',[item],settings,{preOpenedCheckout});
  }
  async startPurchase(platform,items,settings,{preOpenedCheckout=null}={}){
    if(this.isPurchaseProfileOpen()){await this.notify({id:randomUUID(),title:'Vigia · perfil de compra em uso',message:'Encerre a preparação do perfil Compra para permitir a compra automática.'});return;}
    const activeClaims=[];
    if(typeof this.claimPurchase==='function'){
      const claimedItems=[];
      for(const item of items){
        try {
          const claim=await this.claimPurchase({productId:item.productId,details:{store:platform,quantity:item.quantity,target:item.target}});
          if(claim?.granted===false)continue;
          claimedItems.push(item);
          if(claim?.claimId)activeClaims.push({claimId:claim.claimId,productId:item.productId});
        } catch(err) {
          if(err?.status===409)continue;
          // Em falha de rede (VPS offline), segue com a trava local
          claimedItems.push(item);
        }
      }
      items=claimedItems;
      if(!items.length)return;
    }
    const method=settings[platform].purchase.paymentMethod??'pix';
    const conditional=method==='pix_with_discount';
    const order={id:randomUUID(),store:platform,status:'QUEUED',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),items,message:'Pedido aguardando preparação no perfil Compra.',payment:conditional?null:method,paid:false};
    this.registry.purchaseOrders.push(order);
    this.controller=new AbortController();
    const waitRetry=async(ms,signal)=>{
      if(typeof this.sleep==='function')return this.sleep(ms,signal);
      return delay(ms,undefined,{signal});
    };
    const work=async()=>{
      let resumeMonitoring;
      const stage=async(status,message,details={})=>{
        if(status==='FINALIZING'&&conditional&&!order.finalizationStarted){
          const expected=resolveMlPayment(method,order.cartEconomics?.pixDiscountCents);
          if(details.payment!==expected)throw new Error('Forma de pagamento divergente do desconto Pix confirmado.');
          order.payment=expected;
        }
        order.status=status;order.message=message;order.updatedAt=new Date().toISOString();
        if(status==='FINALIZING')order.finalizationStarted=true;
        for(const key of ['items','subtotalCents','shippingCents','grossShippingCents','shippingDiscountCents','beforeDiscountCents','totalCents','allocations','human','resumeStatus','cartEconomics','couponDiscountCents','pixDiscountCents'])if(key in details)order[key]=details[key];
        order.history=[...(order.history??[]),{status,message,at:order.updatedAt}].slice(-40);
        await this.save(this.registry);
      };
      try {
        await this.save(this.registry);
        if(platform==='ml'){
          await stage('PAUSING_MONITORS','Pausando as consultas da Amazon e do Mercado Livre antes da compra.');
          resumeMonitoring=await this.pauseMonitoring(this.controller.signal);
        }
        const paymentLabel=conditional?'Pix com desconto ou cartão de crédito':method==='credit_card'?'cartão de crédito':'Pix';
        await this.notify({id:`purchase-start-${order.id}`,title:'Vigia · compra iniciada',message:`Preparando ${order.items.length} produto(s) para pagamento por ${paymentLabel}.`}).catch(()=>{});
        let result;
        if(platform==='amazon'){
          const maxAttempts=Math.max(1,Number(this.amazonAttackMaxAttempts)||AMAZON_ATTACK_MAX_ATTEMPTS);
          for(let attempt=1;attempt<=maxAttempts;attempt++){
            this.controller.signal.throwIfAborted();
            if(attempt>1&&order.items[0]){
              const liveProduct=(this.getProducts?.()??[]).find(p=>p.id===order.items[0].productId);
              const freshOffer=(liveProduct?.amazonOffers??[]).find(o=>o.sellerId===order.items[0].sellerId&&o.precoNormalCentavos===order.items[0].unitCents&&o.offerId);
              if(freshOffer?.offerId&&freshOffer.offerId!==order.items[0].offerId){
                order.items[0].offerId=freshOffer.offerId;
              }
            }
            try{
              result=await this.amazonRunner({
                order:structuredClone(order),settings,projectRoot:this.projectRoot,dataDirectory:this.dataDirectory,
                signal:this.controller.signal,stage,warmSession:this.amazonWarmSession,notify:notice=>this.notify(notice),
                preOpenedCheckout:attempt===1?preOpenedCheckout:null,
              });
              break;
            }catch(attemptError){
              if(order.finalizationStarted||this.controller.signal.aborted||!isTransientAmazonPreFinalizationError(attemptError)){
                throw attemptError;
              }
              if(attempt<maxAttempts){
                const waitMs=computeAmazonRetryDelayMs(attempt,attemptError,{backoffMs:this.amazonAttackBackoffMs,http503Ms:this.amazon503BackoffMs});
                const waitSec=Math.max(1,Math.round(waitMs/1000));
                await stage('REVALIDATING',`Tentativa ${attempt}/${maxAttempts} sem sucesso (${String(attemptError.message).slice(0,120)}). Nova tentativa em ${waitSec} s…`);
                await waitRetry(waitMs,this.controller.signal);
                continue;
              }
              order.human=null;
              order.status='CANCELLED';
              for(const it of order.items)this.exhaustedAmazonByProduct.set(it.productId,{offerId:it.offerId??null,exhaustedAt:Date.now()});
              order.failure={step:String(attemptError.purchaseStep??order.message).slice(0,250),name:String(attemptError.name??'Error'),detail:String(attemptError.message).slice(0,500),at:new Date().toISOString(),...(attemptError.diagnosticFile?{diagnosticFile:attemptError.diagnosticFile}:{})};
              order.message=`Janela de ataque encerrada após ${maxAttempts} tentativas sem estoque disponível. Compra automática permanece ativa.`;
              order.updatedAt=new Date().toISOString();
              await this.save(this.registry);
              if(typeof this.completePurchaseClaim==='function'&&activeClaims.length){
                for(const c of activeClaims){
                  await Promise.resolve(this.completePurchaseClaim(c.claimId,{status:'failed',details:{store:platform,error:order.message},title:'Vigia · janela de restock encerrada',message:order.message})).catch(()=>{});
                }
              }
              this.amazonWarmSession?.scheduleSurgicalCartCleanup?.(order.items[0]?.itemId);
              return;
            }
          }
        }else{
          result=await this.runner({order:structuredClone(order),settings,projectRoot:this.projectRoot,dataDirectory:this.dataDirectory,signal:this.controller.signal,stage,notify:notice=>this.notify(notice)});
        }
        const card=order.payment==='credit_card';
        if(!['pix','credit_card'].includes(order.payment)||result.payment!==order.payment||result.paid!==card||!card&&typeof result.code!=='string')throw new Error('O resultado da compra não confirmou a forma de pagamento escolhida.');
        const {orderReferences,...purchase}=result;
        Object.assign(order,purchase,{human:null,status:card?'CARD_PAID':'PIX_PENDING',message:card?'Pagamento com cartão confirmado. Compra automática desativada nos produtos deste pedido.':'Pix gerado. Compra automática desativada nos produtos deste pedido. Revise e pague manualmente no seu banco.',updatedAt:new Date().toISOString()});
        if(Array.isArray(orderReferences))order.historyVerification={status:'PENDING'};
        const disarmed=this.disarmProducts(order);order.autoDisabledAt=new Date().toISOString();
        await this.save(this.registry);
        if(disarmed.length)await Promise.resolve(this.onProductsDisarmed?.(disarmed)).catch(()=>{});
        await this.notify({id:randomUUID(),title:card?'Vigia · pagamento confirmado':'Vigia · Pix gerado',message:`Pedido com ${order.items.length} produto(s), total R$ ${(order.totalCents/100).toFixed(2).replace('.',',')}.${card?'':' Revise o Pix no painel.'}`}).catch(error=>{order.notificationError=String(error.message).slice(0,200);});
        if(typeof this.completePurchaseClaim==='function'&&activeClaims.length){
          const claimStatus=card?'completed':'pix_pending';
          const claimTitle=card?'Vigia · pagamento confirmado':'Vigia · Pix gerado';
          const claimMsg=`Pedido com ${order.items.length} produto(s), total R$ ${(order.totalCents/100).toFixed(2).replace('.',',')}.`;
          for(const c of activeClaims){
            await Promise.resolve(this.completePurchaseClaim(c.claimId,{
              status:claimStatus,
              details:{store:platform,total:order.totalCents!=null?order.totalCents/100:null,pixCode:order.code??null},
              title:claimTitle,
              message:claimMsg,
            })).catch(()=>{});
          }
        }
        if(Array.isArray(orderReferences)){
          order.historyVerification=await this.verifyHistory({
            store:platform,references:orderReferences,projectRoot:this.projectRoot,dataDirectory:this.dataDirectory,signal:this.controller.signal,
          }).catch(()=>({status:'UNAVAILABLE',at:new Date().toISOString()}));
          order.updatedAt=new Date().toISOString();
          await this.save(this.registry).catch(error=>{this.failure=String(error.message);});
        }
      }catch(error){
        const uncertain=order.finalizationStarted||['FINALIZING','PIX_PENDING','CARD_PAID'].includes(order.status);
        order.human=null;
        order.status=uncertain?'UNCERTAIN':this.controller.signal.aborted?'CANCELLED':'BLOCKED';
        const detail=String(error.message).slice(0,500),step=String(error.purchaseStep??order.message).slice(0,250);
        order.failure={step,name:String(error.name??'Error'),detail,at:new Date().toISOString(),...(error.cleanupWarning?{cleanupWarning:String(error.cleanupWarning).slice(0,250)}:{})};
        if(error.diagnosticFile)order.failure.diagnosticFile=error.diagnosticFile;
        if(error.diagnosticWarning)order.failure.diagnosticWarning=error.diagnosticWarning;
        order.message=(/timed out|timeout/i.test(detail)?'Tempo limite de comunicação com o Chrome. Etapa: '+step:detail).slice(0,350)+(uncertain?' Verifique '+ordersPage(order.store)+'. Não haverá nova tentativa automática.':'');order.updatedAt=new Date().toISOString();
        await this.save(this.registry);
        await this.notify({id:randomUUID(),title:uncertain?'Vigia · confira o pedido':'Vigia · compra interrompida',message:order.message}).catch(()=>{});
        if(!uncertain&&platform==='amazon'&&isCaptchaError(error)&&typeof this.onCaptcha==='function'){
          const targetProduct=this.getProducts().find(p=>p.id===order.items[0]?.productId);
          if(targetProduct)void Promise.resolve(this.onCaptcha(targetProduct)).catch(()=>{});
        }
        if(typeof this.completePurchaseClaim==='function'&&activeClaims.length){
          for(const c of activeClaims){
            await Promise.resolve(this.completePurchaseClaim(c.claimId,{
              status:'failed',
              details:{store:platform,error:order.message},
              title:uncertain?'Vigia · confira o pedido':'Vigia · compra interrompida',
              message:order.message,
            })).catch(()=>{});
          }
        }
      }finally{resumeMonitoring?.();}
    };
    this.task=Promise.resolve().then(work).catch(error=>{this.failure=String(error.message);order.message='Falha de persistência: '+this.failure;order.status='UNCERTAIN';}).finally(()=>{this.task=null;this.controller=null;});
  }
  async stop(){this.paused=true;this.controller?.abort();if(this.task)await this.task;}
  async resolve(id){
    if(this.task)throw new Error('Aguarde a compra em andamento.');
    const order=this.registry.purchaseOrders.find(o=>o.id===id);if(!order)throw new Error('Pedido não encontrado.');
    if(order.status==='FINALIZING')throw new Error('Pedido em finalização.');
    const succeeded=['PIX_PENDING','CARD_PAID'].includes(order.status);
    const disarmed=succeeded?this.disarmProducts(order):[];
    if(succeeded&&disarmed.length)order.autoDisabledAt??=new Date().toISOString();
    order.status='CLOSED';order.message=succeeded?'Revisado pelo usuário. Compra automática desativada nestes produtos.':'Tentativa arquivada pelo usuário. Compra automática mantida.';order.updatedAt=new Date().toISOString();await this.save(this.registry);
    if(disarmed.length)await Promise.resolve(this.onProductsDisarmed?.(disarmed)).catch(()=>{});
  }
}
