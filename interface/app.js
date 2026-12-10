'use strict';
import { reconcileProductCards } from './cards.js';
import { detectProductStore } from './product-store.js';
// The local service owns products, collector state and timestamps.
const icons = {
  chevron:'<path d="m6 9 6 6 6-6"/>',
  copy:'<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V4a1 1 0 0 0-1-1H4a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h4"/>',
  qr:'<rect x="3" y="3" width="6" height="6" rx="1"/><rect x="15" y="3" width="6" height="6" rx="1"/><rect x="3" y="15" width="6" height="6" rx="1"/><path d="M15 15h3v3h3M15 21v-3M21 12v3M12 3v3M3 12h3m6 0v3"/>',
  edit: '<path d="m15 4 5 5M4 20l5-1L21 7l-4-4L5 15Z"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  radar: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1"/><path d="m12 12 7-7M12 3v2M3 12h2M12 19v2M19 12h2"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  settings: '<path d="m9 3-1 3-3 1 1 3-2 2 2 2-1 3 3 1 1 3h5l1-3 3-1-1-3 2-2-2-2 1-3-3-1-1-3Z"/><circle cx="11.5" cy="12" r="3"/>',
  box: '<path d="m3 7 9-4 9 4v11l-9 4-9-4Zm0 0 9 4 9-4M12 11v11M7 5l10 4"/>',
  check: '<path d="m7 12 3 3 7-7"/><circle cx="12" cy="12" r="9"/>',
  bell: '<path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4"/>',
  bolt: '<path d="m14 2-10 12h7l-1 8 10-12h-7Z"/>',
  flame: '<path d="M12 2c.5 3.5-2 5.5-2 8.5a4 4 0 0 0 8 0c0-3-2-5-2-5s-.5 2-2 2.5C13.5 5 12 2 12 2Z"/><path d="M12 22a7 7 0 0 1-7-7c0-3.5 2.5-6.5 4.5-8.5 0 2 1 3.5 2.5 4.5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4 4"/>',
  play: '<path d="m8 4 12 8-12 8Z"/>',
  stop: '<rect x="5" y="5" width="14" height="14" rx="2"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7h.01"/>',
  shield: '<path d="m12 2 8 4v6c0 5-8 10-8 10S4 17 4 12V6Z"/><path d="m8 12 3 3 5-6"/>',
  truck: '<path d="M2 5h12v12H2ZM14 9h4l4 4v4h-8"/><circle cx="6" cy="18" r="2"/><circle cx="18" cy="18" r="2"/>',
  shop: '<path d="M3 9h18l-2-6H5ZM4 9v12h16V9M9 21v-7h6v7"/><path d="M3 9c0 4 5 4 5 0 0 4 8 4 8 0 0 4 5 4 5 0"/>',
  external: '<path d="M14 3h7v7M21 3 11 13M10 3H4v17h17v-6"/>',
  trash: '<path d="M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7M14 10v7"/>',
  x: '<path d="m6 6 12 12M6 18 18 6"/>',
  flask: '<path d="M9 3h6M10 3v7L4 20h16l-6-10V3M7 15h10"/>',
  refresh: '<path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/>',
};
const svg = (name) => `<svg viewBox="0 0 24 24" aria-hidden="true">${icons[name] || icons.box}</svg>`;
function hydrateIcons(root = document) {
  root.querySelectorAll('[data-icon]').forEach(el => { el.innerHTML = svg(el.dataset.icon); });
}
const $ = (id) => document.getElementById(id);
const themeSelect = $('theme-select');
const productList = $('product-list');
const productColumns = [...productList.querySelectorAll('.product-column')];
const escapeHtml = (value) => String(value).replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
const money = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const storeNames = { amazon: 'Amazon', ml: 'Mercado Livre' };
let products=[];
let monitoring=false;
let currentStore='all';
let removeId=null;
let editingId=null;
let state=null;
let token=null;
let busy=false;
let connected=false;
let serviceOutdated=false;
const requiredApiVersion=19;
const displayName=product=>product.name?.trim()||product.title||product.code;
const outdatedServiceMessage='Reinicie o Vigia para atualizar o serviço local.';
let toastTimer;
const seenEvents=new Set();
const failedImages=new Map();
const IMAGE_RETRY_TTL_MS=30_000;
function isImageTemporarilyFailed(url){
  const at=failedImages.get(url);
  if(!at)return false;
  if(Date.now()-at>=IMAGE_RETRY_TTL_MS){failedImages.delete(url);return false;}
  return true;
}
let eventsPrimed=false;
const dateTime=new Intl.DateTimeFormat('pt-BR',{timeZone:'America/Sao_Paulo',dateStyle:'short',timeStyle:'medium'});
function formatTime(value){return value&&!Number.isNaN(Date.parse(value))?dateTime.format(new Date(value)):'Ainda não consultado';}
function toast(message,target=$('toast')){
  target.textContent=message;
  target.hidden=false;
  if(target!==$('toast'))return;
  clearTimeout(toastTimer);
  toastTimer=setTimeout(()=>{target.hidden=true;},6000);
}
async function api(path,method='GET',body){
  const response=await fetch('/api/'+path,{method,headers:method==='GET'?{}:{'Content-Type':'application/json','X-Vigia-Token':token},body:method==='GET'?undefined:JSON.stringify(body??{}),cache:'no-store'});
  const result=await response.json();
  if(!response.ok)throw new Error(response.status===404&&path==='settings'?'O serviço local está desatualizado. Reinicie o Vigia para reconectar.':result.error??'O serviço local não respondeu.');
  return result;
}
let productEditQueue=Promise.resolve();
let pendingProductEditsCount=0;
const pendingControlPatches=new Map();
function mergePendingControlPatches(list){
  if(!pendingControlPatches.size)return list;
  return list.map(p=>{
    const pending=pendingControlPatches.get(p.id);
    return pending?{...p,...pending}:p;
  });
}
function applyState(next){
  if(next.token)token=next.token;
  state=next;products=mergePendingControlPatches(next.products);monitoring=next.running;serviceOutdated=!(next.apiVersion>=requiredApiVersion);connected=!serviceOutdated;
  for(const event of next.events??[]){
    if(!seenEvents.has(event.id)){
      seenEvents.add(event.id);
      const p=products.find(p=>p.id===event.productId);
      if(eventsPrimed&&p?.alert&&(p.target!=null?event.type==='ALVO_ATINGIDO':['AMAZON_DIRETA_AGORA_VISIVEL','DISPONIBILIDADE_CONFIRMADA'].includes(event.type)))toast(`Alerta: ${displayName(p)} · ${event.type==='ALVO_ATINGIDO'?'preço limite atingido':'disponibilidade observada'}`);
    }
  }
  if(next.appVersion){
    if($('app-version'))$('app-version').textContent=`Vigia · ${next.appVersion}`;
    if($('sidebar-app-version'))$('sidebar-app-version').textContent=`Vigia · v${next.appVersion}`;
  }
  eventsPrimed=true;
  renderDesktopPrefs();
  render();updateMonitor();updateAccounts();renderPurchases();updateAuth();
}
function queueProductControlPatch(id,patch){
  if(serviceOutdated)return Promise.reject(new Error(outdatedServiceMessage));
  const merged={...(pendingControlPatches.get(id)??{}),...patch};
  pendingControlPatches.set(id,merged);
  pendingProductEditsCount++;
  const run=productEditQueue.then(async()=>{
    try{
      const next=await api('products/'+encodeURIComponent(id),'PATCH',patch);
      const cur=pendingControlPatches.get(id);
      if(cur){
        for(const [k,v] of Object.entries(patch)){
          if(cur[k]===v)delete cur[k];
        }
        if(!Object.keys(cur).length)pendingControlPatches.delete(id);
      }
      pendingProductEditsCount=Math.max(0,pendingProductEditsCount-1);
      applyState(next);
      return next;
    }catch(error){
      const cur=pendingControlPatches.get(id);
      if(cur){
        for(const [k,v] of Object.entries(patch)){
          if(cur[k]===v)delete cur[k];
        }
        if(!Object.keys(cur).length)pendingControlPatches.delete(id);
      }
      pendingProductEditsCount=Math.max(0,pendingProductEditsCount-1);
      if(state)products=mergePendingControlPatches(state.products);
      throw error;
    }
  });
  productEditQueue=run.catch(()=>{});
  return run;
}
async function action(path,method='POST',body){
  if(serviceOutdated)throw new Error(outdatedServiceMessage);
  if(busy)throw new Error('Aguarde a ação em andamento.');
  busy=true;updateStats();
  try{const next=await api(path,method,body);applyState(next);return next;}
  finally{busy=false;updateStats();}
}
function artwork(type) {
  const art = {
    watch:'<path d="m18 3-2 11m14-11 2 11M16 34l2 11m14-11-2 11"/><rect x="12" y="12" width="24" height="24" rx="5" fill="#ceccc2"/><rect x="16" y="17" width="16" height="12" rx="1" fill="#e4e6d9"/><path d="M19 24h3m2 0h5M19 21h3m2 0h5"/>',
    headphones:'<path d="M10 25v-4a14 14 0 0 1 28 0v4M14 21a10 10 0 0 1 20 0"/><rect x="7" y="22" width="9" height="17" rx="4" fill="#454d57"/><rect x="32" y="22" width="9" height="17" rx="4" fill="#454d57"/>',
    console:'<path d="M16 5c-4 12-4 25-1 36h15c-2-15-2-24 1-36Z" fill="#fdfdfd"/><path d="M20 5c-3 14-3 25-1 36M26 5c-2 13-2 24 0 36"/><path d="M31 32c-1-4 11-4 11 0l2 9c-1 4-5 0-7-1-2 1-6 5-7 1Z" fill="#e2e4e8"/><path d="M33 34h4m-2-2v4m5-2h.1"/>',
    cards:'<rect x="10" y="8" width="27" height="34" rx="2" fill="#e8b37a"/><path d="M10 15h27M10 36h27"/><rect x="15" y="19" width="17" height="13" rx="2" fill="#faf2d2"/><path d="m18 29 5-8 6 8Z"/>',
    speaker:'<rect x="9" y="7" width="28" height="35" rx="12" fill="#75828b"/><path d="M14 13h18M13 17h20M13 21h20M13 25h20M13 29h20M14 33h18M17 37h12" stroke="#a5afb5"/><rect x="19" y="21" width="9" height="8" rx="1" fill="#d9825e" stroke="none"/>',
    shoe:'<path d="m9 18 8-5 8 11 12 4 7 7-1 6H7c-5-1-4-7-2-10Z" fill="#fdfdfd"/><path d="M5 35h39M18 22l7-3M21 26l7-3M17 28c4 7 11 3 20 0"/>',
  };
  return `<svg viewBox="0 0 48 48" aria-hidden="true">${art[type] || '<rect x="9" y="10" width="30" height="30" rx="4"/><path d="M9 18h30M24 18v22M19 10v8"/>'}</svg>`;
}
function productEditLocked(){return Boolean(state?.purchases?.busy);}
function isLocked(){return monitoring||Boolean(state?.purchases?.busy);}
const amazonPurchaseFields=['enabled','payment-method','card-last-four','free-shipping','max-shipping','include-shipping'].map(field=>'amazon-purchase-'+field);
function switchControl(p, key, label, icon) {
  return `<label class="control-label">${svg(icon)}${escapeHtml(label)}<span class="switch"><input type="checkbox" data-action="${key}" data-id="${escapeHtml(p.id)}" aria-label="${escapeHtml(label+' para '+displayName(p))}" ${p[key]?'checked':''} ${productEditLocked()?'disabled':''}><span class="switch-track"></span></span></label>`;
}
function productCard(p) {
  const status = p.error ? ['unknown','Leitura desatualizada'] : p.rawAvailable===true&&p.eligible===false ? ['unavailable','Fora do filtro'] : p.available === true ? ['available','Disponível'] : p.available === false ? ['unavailable','Indisponível'] : ['unknown',p.observation==='identity_mismatch'?'Oferta divergente':p.observation==='unknown_identity'?'Identidade não confirmada':p.lastCheckedAt?'Não observado':'Aguardando consulta'];
  const price = p.price === null ? '<div class="price empty">Preço não informado</div>' : `<div class="price"><small>R$</small>${money.format(p.price)}</div>`;
  const priorityTag = p.store === 'amazon' && p.priority ? '<span class="priority-tag">Prioridade · Buy Now</span>' : '';
  const priorityControl = p.store === 'amazon'
    ? `<label class="control-label priority-control ${p.priority ? 'is-active' : ''}" title="Consulta direta via Buy Now (máx. 2 produtos Amazon)">${svg('flame')}Prioridade<span class="switch"><input type="checkbox" data-action="priority" data-id="${escapeHtml(p.id)}" aria-label="Prioridade Buy Now para ${escapeHtml(displayName(p))}" ${p.priority ? 'checked' : ''} ${productEditLocked() ? 'disabled' : ''}><span class="switch-track"></span></span></label>`
    : '';
  return `<article class="product-card ${p.error?'has-error':''}" data-product="${escapeHtml(p.id)}" aria-label="${escapeHtml(displayName(p))}">
    <div class="product-main"><div class="product-art ${escapeHtml(p.art)}">${p.imageUrl&&!isImageTemporarilyFailed(p.imageUrl)?`<img class="product-photo" src="${escapeHtml(p.imageUrl)}" alt="${escapeHtml(displayName(p))}" loading="lazy" decoding="async" referrerpolicy="no-referrer">`:''}${artwork(p.art)}</div><div class="product-info"><div class="product-tags"><span class="store-name ${p.store==='amazon'?'amazon':'ml'}">${storeNames[p.store]}</span><span class="sku">${escapeHtml(p.code)}</span>${priorityTag}${p.pendingEdit?'<span class="sample-label">Alteração salva · próximo ciclo</span>':''}${p.sample?'<span class="sample-label">EXEMPLO</span>':''}</div><h3 class="product-title" title="${escapeHtml(displayName(p))}">${escapeHtml(displayName(p))}</h3><div class="seller-info"><span>${svg('shop')}Vendido por <strong>${escapeHtml(p.seller)}</strong></span><span>${svg('truck')}Entregue por <strong>${escapeHtml(p.delivery)}</strong></span>${p.store==='ml'?`<span class="reputation-label">Reputação: <strong>${escapeHtml(reputationLabel(p))}</strong></span>`:''}</div><div class="last-check">${svg('clock')}<span>Último monitoramento: <strong>${escapeHtml(formatTime(p.lastCheckedAt))}</strong></span>${p.error?'<span class="stale-tag">Desatualizado</span>':''}${p.eligibilityReason?`<span class="eligibility-note">${escapeHtml(p.eligibilityReason)}</span>`:''}</div>${p.error?`<div class="product-error">Tentativa em ${escapeHtml(formatTime(p.lastAttemptAt))}: ${escapeHtml(p.error)}</div>`:''}</div><div class="price-area">${price}<div class="freight-note">Preço sem frete · ${p.freight==null?'frete não informado':'frete R$ '+money.format(p.freight)}</div><span class="badge ${status[0]}"><i class="status-dot ${p.available===true?'green':''}"></i>${status[1]}</span></div><div class="product-actions">${p.url?`<a class="icon-button" href="${escapeHtml(p.url)}" target="_blank" rel="noopener noreferrer" aria-label="Abrir ${escapeHtml(displayName(p))} na loja" title="Abrir na loja">${svg('external')}</a>`:''}<button class="icon-button" data-action="history" data-id="${escapeHtml(p.id)}" title="Histórico de disponibilidade" aria-label="Histórico de disponibilidade de ${escapeHtml(displayName(p))}">${svg('clock')}</button><button class="icon-button" ${productEditLocked()?'disabled':''} data-action="edit" data-id="${escapeHtml(p.id)}" aria-label="Editar ${escapeHtml(displayName(p))}" title="Editar produto">${svg('edit')}</button><button class="icon-button delete-button" ${isLocked()?'disabled':''} data-action="remove" data-id="${escapeHtml(p.id)}" aria-label="Remover ${escapeHtml(displayName(p))}" title="Remover produto">${svg('trash')}</button></div></div>
    <div class="product-controls">${switchControl(p,'alert','Alerta de disponibilidade','bell')}<span class="controls-divider"></span><label class="quantity-control">Quantidade<input class="quantity-input" type="number" min="1" max="100" step="1" data-action="quantity" data-id="${escapeHtml(p.id)}" value="${p.quantity??1}" ${productEditLocked()?'disabled':''} aria-label="Quantidade desejada para ${escapeHtml(displayName(p))}"></label><label class="target-control">Limite por unidade<span class="target-wrap"><span>R$</span><input class="target-input" ${productEditLocked()?'disabled':''} inputmode="decimal" maxlength="15" placeholder="Sem limite" data-action="target" data-id="${escapeHtml(p.id)}" value="${p.target===null?'':money.format(p.target)}" aria-label="Preço limite para ${escapeHtml(displayName(p))}"></span></label><span class="controls-divider"></span>${switchControl(p,'auto','Comprar automaticamente','bolt')}${priorityControl}</div>
  </article>`;
}
function updateStats(){
  $('nav-count').textContent=products.length;$('total-badge').textContent=products.length;
  $('count-all').textContent=products.length;
  for(const store of ['amazon','ml']){
    const storeProducts=products.filter(p=>p.store===store);
    const counts={
      total:storeProducts.length,
      available:storeProducts.filter(p=>p.available===true&&!p.error&&p.eligible!==false).length,
      alerts:storeProducts.filter(p=>p.alert).length,
      auto:storeProducts.filter(p=>p.auto).length,
    };
    for(const [metric,count] of Object.entries(counts))$('stat-'+store+'-'+metric).textContent=String(count).padStart(2,'0');
    $('count-'+store).textContent=counts.total+'/10';
  }
  $('add-top').disabled=!connected||busy||monitoring||products.length>=20;
  $('empty-add').disabled=!connected||busy||isLocked();
  $('monitor-toggle').disabled=!connected||busy||(!monitoring&&!products.length);
  $('notification-test').disabled=!connected||busy;
  for(const id of [...amazonPurchaseFields,'amazon-only','ml-reputation-required','ml-leader-required','save-settings','purchase-enabled','purchase-payment-method','purchase-card-last-four','purchase-free-shipping','purchase-max-shipping','purchase-include-shipping'])$(id).disabled=!connected||busy||isLocked();
  $('ml-min-reputation').disabled=!connected||busy||isLocked()||!$('ml-reputation-required').checked;
  $('ml-min-leader').disabled=!connected||busy||isLocked()||!$('ml-leader-required').checked;
  $('ml-reputation-match').disabled=!connected||busy||isLocked()||!$('ml-reputation-required').checked||!$('ml-leader-required').checked;
  document.querySelectorAll('[data-settings-lock-note]').forEach(note=>{note.hidden=!isLocked();});
  document.querySelectorAll('.account-login').forEach(b=>{const store=b.dataset.account==='Amazon'?'amazon':'ml';const monitorBusy=b.dataset.purpose==='monitoramento'&&monitoring;b.disabled=!connected||busy||monitorBusy;});
}
function render(){
  const query=$('search').value.trim().toLocaleLowerCase('pt-BR');
  const visible=products.filter(p=>(!$('available-only').checked||(p.available===true&&!p.error&&p.eligible!==false))&&(currentStore==='all'||p.store===currentStore)&&`${p.name} ${p.title??''} ${p.code} ${p.seller}`.toLocaleLowerCase('pt-BR').includes(query));
  productList.classList.toggle('by-platform',currentStore==='all');
  let productRows=1;
  for(const column of productColumns){
    const offers=visible.filter(product=>product.store===column.dataset.store);
    productRows=Math.max(productRows,offers.length);
    column.hidden=visible.length===0||(currentStore!=='all'&&currentStore!==column.dataset.store);
    column.querySelector('.product-column-empty').hidden=offers.length>0;
    reconcileProductCards(column.querySelector('.product-grid'),offers,productCard);
  }
  productList.style.setProperty('--product-rows',String(productRows));
  $('empty-state').hidden=visible.length>0;
  $('empty-message').textContent=query?'Nenhum resultado para essa busca. Tente outro nome.':$('available-only').checked?'Nenhum produto disponível atende aos filtros atuais.':'Adicione um produto para começar a monitorar preços e disponibilidade.';
  $('empty-add').hidden=Boolean(query)||$('available-only').checked;
  $('list-summary').textContent=`Mostrando ${visible.length} de ${products.length} produto${products.length===1?'':'s'}`;
  updateStats();
}
function parseMoney(value){
  const clean=value.trim();if(!clean)return null;
  if(!/^(?:\d{1,3}(?:\.\d{3})+|\d+)(?:,\d{1,2})?$/.test(clean))return NaN;
  const n=Number(clean.replaceAll('.','').replace(',','.'));return n>0&&n<=99999999.99?n:NaN;
}
function updateMonitor(){
  const shops=state?.shops??{};
  const errors=Object.values(shops).filter(s=>s.status==='error');
  const starting=Object.values(shops).some(s=>s.status==='starting');
  const reconnecting=Object.values(shops).some(s=>s.status==='reconnecting');
  const stopping=Object.values(shops).some(s=>s.status==='stopping');
  const paused=state?.monitoringPaused===true;
  const connectionPill=$('connection-pill');
  if(connectionPill)connectionPill.innerHTML=connected?'<span class="status-dot green"></span> Conectado':'<span class="status-dot"></span> Desconectado';
  const sidebarDot=$('sidebar-status-dot');
  if(sidebarDot)sidebarDot.classList.toggle('green',connected);
  document.querySelector('.monitor-bar').classList.toggle('running',monitoring);
  document.querySelector('.monitor-console').classList.toggle('sweeping',connected&&monitoring&&!paused&&!starting&&!reconnecting&&!stopping);
  $('monitor-title').textContent=serviceOutdated?'Serviço precisa ser reiniciado':!connected?'Serviço local desconectado':stopping?'Encerrando monitoramento':reconnecting?'Reconectando o monitoramento':starting?'Preparando os monitores':paused?'Monitoramento pausado durante a compra':monitoring?'Monitoramento em andamento':errors.length?'Monitoramento requer atenção':'Tudo pronto para começar';
  $('monitor-state').textContent=!connected?'Offline':stopping?'Parando':reconnecting?'Reconectando':starting?'Iniciando':paused?'Pausado':monitoring?'Ativo':errors.length?'Interrompido':'Parado';
  $('monitor-state').className='badge '+(monitoring?'available':errors.length?'unavailable':'neutral');
  const currentIntervalSec=state?.monitoringSchedule?.intervalSeconds??state?.settings?.monitoring?.intervalSeconds??30;
  $('monitor-description').textContent=serviceOutdated?outdatedServiceMessage:!connected?'Reinicie o Vigia para reconectar ao serviço local.':`Amazon e Mercado Livre · atualizações a cada ${currentIntervalSec} segundos`;
  $('monitor-toggle').innerHTML=svg(monitoring?'stop':'play')+`<span>${monitoring?'Parar monitoramento':'Iniciar monitoramento'}</span>`;
  $('monitor-toggle').setAttribute('aria-pressed',String(monitoring));
  $('shop-status').innerHTML=['amazon','ml'].map(s=>`<div class="shop-status ${shops[s]?.status==='error'?'shop-error':''}"><strong>${storeNames[s]}</strong><span>${escapeHtml(shops[s]?.message??'Serviço não conectado.')}</span></div>`).join('');
  if(state?.storageError)$('monitor-description').textContent=state.storageError;
}
function updateAccounts(){
  document.querySelectorAll('.account-login').forEach(b=>{
    const store=b.dataset.account==='Amazon'?'amazon':'ml';
    const purpose=b.dataset.purpose==='compra'?'purchase':'monitor';
    const account=state?.accounts?.[store+'/'+purpose];
    const preparing=['open','opening'].includes(account?.status);
    b.innerHTML=(preparing?'Encerrar preparação':'Abrir perfil')+svg('external');
    b.dataset.loginOpen=preparing?'true':'false';
    const status=b.closest('.account-session').querySelector('small');
    status.innerHTML=`<span class="status-dot ${preparing?'green':''}"></span> ${preparing?'Perfil aberto · faça login':'Login não verificado'}`;
  });
}
function setTabs(){document.querySelectorAll('.store-tab').forEach(b=>{const selected=b.dataset.store===currentStore;b.classList.toggle('active',selected);b.setAttribute('aria-selected',String(selected));b.tabIndex=selected?0:-1;});}
function updateProductStore(){
  let store=null;
  try { store=detectProductStore(new URL($('product-url').value.trim())); } catch {}
  const count=products.filter(p=>p.store===store).length;
  $('product-store').textContent=store?storeNames[store]:'Loja identificada pelo link';
  $('capacity-note').textContent=store?`${count}/10 produtos`:'Até 10 produtos por plataforma';
  $('seller-field').hidden=store!=='ml';
  $('product-seller').disabled=store!=='ml';
}
function openProductDialog(){
  editingId=null;$('product-dialog-title').textContent='Adicionar produto';$('product-submit').innerHTML=svg('plus')+'Adicionar ao radar';
  $('product-form').reset();$('product-name').placeholder='Título do anúncio';$('product-quantity').value='1';$('product-error').textContent='';
  updateProductStore();$('product-dialog').showModal();
}
document.querySelectorAll('[data-close]').forEach(b=>b.addEventListener('click',()=>$(b.dataset.close).close()));
function applyTheme(value){
  const theme=value==='dark'?'dark':'light';
  document.documentElement.dataset.theme=theme;
  themeSelect.value=theme;
  document.querySelector('meta[name="theme-color"]').content=theme==='dark'?'#191a18':'#f4f3ef';
}
let savedTheme;
try{savedTheme=localStorage.getItem('vigia:theme');}catch{}
applyTheme(savedTheme);
themeSelect.addEventListener('change',()=>{
  applyTheme(themeSelect.value);
  try{localStorage.setItem('vigia:theme',themeSelect.value);}catch{}
});
document.querySelectorAll('dialog').forEach(d=>d.addEventListener('click',e=>{if(e.target===d){const r=d.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)d.close();}}));
['settings-top','nav-settings'].forEach(id=>$(id).addEventListener('click',()=>{
  loadSettingsForm();
  $('settings-dialog').showModal();
  document.querySelector('.settings-platforms .settings-tab.active').focus();
}));
$('nav-products').addEventListener('click',()=>{currentStore='all';$('search').value='';setTabs();render();setView('products');});
$('brand-home')?.addEventListener('click',e=>{e.preventDefault();setView('products');});
$('nav-devices')?.addEventListener('click',()=>{setView('devices');});
$('nav-admin')?.addEventListener('click',()=>{setView('admin');});
$('nav-browser-tests')?.addEventListener('click',()=>{setView('browser-tests');});
['add-top','empty-add'].forEach(id=>$(id).addEventListener('click',openProductDialog));
const STORE_TAB_ORDER={all:0,amazon:1,ml:2};
function animateProductList(direction){
  const list=$('product-list');
  if(!list)return;
  list.classList.remove('anim-from-right','anim-from-left');
  void list.offsetWidth;
  list.classList.add(direction>=0?'anim-from-right':'anim-from-left');
}
document.querySelectorAll('.store-tab').forEach(b=>b.addEventListener('click',()=>{
  const nextStore=b.dataset.store;
  if(nextStore===currentStore)return;
  const dir=(STORE_TAB_ORDER[nextStore]??0)-(STORE_TAB_ORDER[currentStore]??0);
  currentStore=nextStore;setTabs();render();animateProductList(dir);
}));
document.querySelector('.store-tabs').addEventListener('keydown',e=>{const tabs=[...document.querySelectorAll('.store-tab')],i=tabs.indexOf(document.activeElement);if(i<0||!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;e.preventDefault();tabs[e.key==='Home'?0:e.key==='End'?tabs.length-1:(i+(e.key==='ArrowRight'?1:-1)+tabs.length)%tabs.length].click();document.querySelector('.store-tab.active').focus();});
$('available-only').addEventListener('change',render);
$('search').addEventListener('input',render);$('product-url').addEventListener('input',updateProductStore);
$('product-form').addEventListener('submit',async e=>{
  e.preventDefault();const target=parseMoney($('product-target').value);
  if(Number.isNaN(target)){$('product-error').textContent='Use um preço maior que zero, como 1.299,90.';return;}
  try{
    const seller=$('product-seller');
    const payload={name:$('product-name').value.trim(),url:$('product-url').value.trim(),target,quantity:Number($('product-quantity').value),expectedSellerId:seller.disabled?null:seller.value.trim()||null};
    const editing=Boolean(editingId);
    await action(editing?'products/'+encodeURIComponent(editingId):'products',editing?'PATCH':'POST',payload);
    $('product-dialog').close();toast(editing?(monitoring?'Alteração salva. Será aplicada no próximo ciclo.':'Produto atualizado. Outro anúncio exige uma nova leitura.'):'Produto adicionado. A próxima consulta preencherá os dados.');
  }catch(error){$('product-error').textContent=error.message;}
});
$('product-list').addEventListener('error',e=>{if(e.target.classList.contains('product-photo')){failedImages.set(e.target.src,Date.now());e.target.hidden=true;}},true);
$('product-list').addEventListener('change',async e=>{
  const el=e.target,p=products.find(p=>p.id===el.dataset.id);if(!p)return;
  let patch;
  let priorityActivatedCount=null;
  if(el.dataset.action==='quantity'){const quantity=Number(el.value);if(!Number.isInteger(quantity)||quantity<1||quantity>100){toast('Use uma quantidade inteira entre 1 e 100.');render();return;}patch={quantity};}
  else if(el.dataset.action==='target'){const value=parseMoney(el.value);if(Number.isNaN(value)){toast('Preço não salvo. Use um valor como 1.299,90.');render();return;}patch={target:value};}
  else if(el.dataset.action==='priority'){
    if(el.checked&&p.target===null){el.checked=false;toast('Defina primeiro um preço limite.');return;}
    const activePriorities=products.filter(x=>x.store==='amazon'&&x.priority&&x.id!==p.id).length;
    if(el.checked&&activePriorities>=2){el.checked=false;toast('Limite de até 2 produtos em modo Prioridade atingido.');return;}
    patch=el.checked?(p.auto?{priority:true}:{auto:true,priority:true}):{priority:false};
    if(el.checked)priorityActivatedCount=activePriorities+1;
  }
  else if(['alert','auto'].includes(el.dataset.action)){
    if(el.dataset.action==='auto'&&el.checked&&p.target===null){el.checked=false;toast('Defina primeiro um preço limite.');return;}
    patch=(el.dataset.action==='auto'&&!el.checked&&p.priority)?{auto:false,priority:false}:{[el.dataset.action]:el.checked};
  }
  else return;
  try{await queueProductControlPatch(p.id,patch);if(monitoring)toast('Alteração salva para o próximo ciclo.');else if(priorityActivatedCount!=null)toast(`Prioridade ativada (${priorityActivatedCount}/2): consulta direta no Buy Now.`);else if(patch.auto)toast('Produto habilitado. Confira a compra automática nas configurações da loja.');}
  catch(error){toast(error.message);render();}
});
$('product-list').addEventListener('click',e=>{
  const b=e.target.closest('button[data-action]');if(!b)return;const p=products.find(p=>p.id===b.dataset.id);if(!p)return;
  if(b.dataset.action==='history'){void showAvailabilityHistory(p);return;}
  if(b.dataset.action==='edit'){
    editingId=p.id;$('product-form').reset();
    $('product-url').value=p.url;$('product-name').value=p.name??'';$('product-name').placeholder=p.title||'Título do anúncio';$('product-target').value=p.target===null?'':money.format(p.target);$('product-seller').value=p.expectedSellerId??'';$('product-quantity').value=String(p.quantity??1);
    $('product-error').textContent='';$('product-dialog-title').textContent='Editar produto';$('product-submit').innerHTML=svg('check')+'Salvar alterações';updateProductStore();$('product-dialog').showModal();
  }else if(b.dataset.action==='remove'){removeId=p.id;$('remove-message').textContent=displayName(p);$('remove-dialog').showModal();}
});
$('confirm-remove').addEventListener('click',async()=>{try{await action('products/'+encodeURIComponent(removeId),'DELETE');$('remove-dialog').close();toast('Produto removido.');}catch(error){toast(error.message);}});
$('monitor-toggle').addEventListener('click',async()=>{
  const stopping=monitoring;
  if(stopping){$('monitor-state').textContent='Parando…';$('monitor-toggle').disabled=true;}
  try{await action('monitor/'+(stopping?'stop':'start'));toast(stopping?'Monitoramento encerrado.':'Monitoramento solicitado. Acompanhe o estado de cada loja.');}
  catch(error){toast(error.message);}
});
document.querySelectorAll('.account-login').forEach(b=>b.addEventListener('click',async()=>{
  const store=b.dataset.account==='Amazon'?'amazon':'ml';
  const purpose=b.dataset.purpose==='compra'?'purchase':'monitor';
  const closing=b.dataset.loginOpen==='true';
  try{
    await action('accounts/'+store+'/'+purpose+'/'+(closing?'close':'open'));
    toast(closing?'Preparação encerrada. A sessão fica salva somente neste perfil.':'Faça login manualmente no perfil aberto. Depois encerre a preparação.');
  }catch(error){toast(error.message);}
}));

const reputationLevelLabels={'1_red':'Vermelha','2_orange':'Laranja','3_yellow':'Amarela','4_light_green':'Verde-claro','5_green':'Verde'};
const reputationMedalLabels={silver:'MercadoLíder',gold:'MercadoLíder Gold',platinum:'MercadoLíder Platinum'};
function reputationLabel(p){
  return [reputationLevelLabels[p.reputationLevel],reputationMedalLabels[p.powerSellerStatus]].filter(Boolean).join(' · ')||'Não informada';
}
const desktopPrefInputs = {
  launchAtLogin: $('pref-launch-at-login'),
  startMinimized: $('pref-start-minimized'),
  autoStartMonitoring: $('pref-auto-start-monitoring'),
};
let savingDesktopPrefs=false;
let desktopPrefsRevision=0;
function renderDesktopPrefs(){
  $('desktop-startup-card').hidden=!state?.desktopMode;
  if(savingDesktopPrefs)return;
  for(const [key,input] of Object.entries(desktopPrefInputs)){
    input.checked=state?.desktopPrefs?.[key]===true;
    input.disabled=false;
  }
}
for(const [key,input] of Object.entries(desktopPrefInputs)){
  input.addEventListener('change',async()=>{
    savingDesktopPrefs=true;
    desktopPrefsRevision++;
    for(const checkbox of Object.values(desktopPrefInputs))checkbox.disabled=true;
    const feedback=$('desktop-prefs-feedback');
    feedback.hidden=true;
    try{
      const result=await api('desktop-prefs','PATCH',{[key]:input.checked});
      state.desktopPrefs=result.desktopPrefs;
      toast('Preferência de inicialização salva.',feedback);
    }catch(error){
      toast(error.message,feedback);
    }finally{
      savingDesktopPrefs=false;
      renderDesktopPrefs();
    }
  });
}
function loadSettingsForm(){
  $('desktop-prefs-feedback').hidden=true;
  renderDesktopPrefs();
  const rules=state?.settings;$('amazon-only').checked=rules?.amazon.onlyAmazon??false;
  const amazonPurchase=rules?.amazon.purchase??{};
  $('amazon-purchase-enabled').checked=amazonPurchase.enabled??false;
  $('amazon-purchase-payment-method').value=amazonPurchase.paymentMethod??'pix';
  $('amazon-purchase-card-last-four').value=amazonPurchase.cardLastFour??'';
  updateAmazonCardField();
  $('amazon-purchase-free-shipping').checked=amazonPurchase.freeShippingOnly??false;
  $('amazon-purchase-max-shipping').value=amazonPurchase.maxShippingCents==null?'':money.format(amazonPurchase.maxShippingCents/100);
  $('amazon-purchase-include-shipping').checked=amazonPurchase.includeShipping??false;
  $('ml-reputation-required').checked=rules?.ml.requireReputation??false;$('ml-min-reputation').value=rules?.ml.minReputation??'5_green';$('ml-leader-required').checked=rules?.ml.requireLeader??false;$('ml-min-leader').value=rules?.ml.minLeader??'silver';$('ml-reputation-match').value=rules?.ml.matchMode??'all';const purchase=rules?.ml.purchase??{};$('purchase-payment-method').value=purchase.paymentMethod??'pix';$('purchase-card-last-four').value=purchase.cardLastFour??'';updateCardField();$('purchase-enabled').checked=purchase.enabled??false;$('purchase-free-shipping').checked=purchase.freeShippingOnly??false;$('purchase-max-shipping').value=purchase.maxShippingCents==null?'':money.format(purchase.maxShippingCents/100);$('purchase-include-shipping').checked=purchase.includeShipping??false;
  $('settings-error').textContent='';updateStats();
}
function selectSettingsTab(selected){
  if(selected.getAttribute('aria-selected')==='true')return;
  for(const tab of selected.parentElement.children){
    const active=tab===selected;
    $(tab.getAttribute('aria-controls')).hidden=!active;
    tab.classList.toggle('active',active);
    tab.setAttribute('aria-selected',String(active));
    tab.tabIndex=active?0:-1;
  }
  $('settings-dialog').querySelector('.dialog-body').scrollTop=0;
  if(selected.id==='settings-tab-general')void loadPairedDevices();
}

let qrCountdownTimer=null;
function clearQrCountdown(){
  if(qrCountdownTimer){clearInterval(qrCountdownTimer);qrCountdownTimer=null;}
}
function renderQrMatrix(matrix){
  const svg=$('qr-svg');
  if(!svg||!matrix?.modules)return;
  const quiet=4;
  const n=matrix.size;
  const total=n+quiet*2;
  svg.setAttribute('viewBox',`0 0 ${total} ${total}`);
  while(svg.firstChild)svg.removeChild(svg.firstChild);
  const ns='http://www.w3.org/2000/svg';
  svg.setAttribute('stroke','none');
  const bg=document.createElementNS(ns,'rect');
  bg.setAttribute('width',String(total));
  bg.setAttribute('height',String(total));
  bg.setAttribute('fill','#ffffff');
  bg.setAttribute('stroke','none');
  svg.appendChild(bg);
  let pathData='';
  for(let r=0;r<n;r++){
    for(let c=0;c<n;c++){
      if(matrix.modules[r][c])pathData+=`M${c+quiet},${r+quiet}h1v1h-1z`;
    }
  }
  const path=document.createElementNS(ns,'path');
  path.setAttribute('d',pathData);
  path.setAttribute('fill','#111111');
  path.setAttribute('stroke','none');
  svg.appendChild(path);
}
function renderPairedDevicesList(devices){
  const box=$('paired-devices-list');
  if(!box)return;
  box.textContent='';
  if(!Array.isArray(devices)||!devices.length){
    const empty=document.createElement('p');
    empty.className='devices-meta';
    empty.textContent='Nenhum celular conectado ainda.';
    box.appendChild(empty);
    return;
  }
  for(const dev of devices){
    const row=document.createElement('div');
    row.className='paired-device-item';
    const info=document.createElement('div');
    info.className='paired-device-info';
    const name=document.createElement('strong');
    name.textContent=dev.deviceName||'Dispositivo Android';
    const meta=document.createElement('small');
    const seen=dev.lastSeenAt?new Date(dev.lastSeenAt).toLocaleString('pt-BR'):'agora';
    meta.textContent=`${dev.platform||'android'} · ${dev.hasFcmToken?'Push ativo':'Sem push'} · último acesso: ${seen}`;
    info.append(name,meta);
    const btn=document.createElement('button');
    btn.type='button';
    btn.className='button secondary';
    btn.textContent='Desconectar';
    btn.addEventListener('click',async()=>{
      btn.disabled=true;
      $('devices-error').textContent='';
      try {
        const res=await api(`devices/${encodeURIComponent(dev.deviceId)}`,'DELETE',{});
        renderPairedDevicesList(res.devices??[]);
      }catch(err){
        $('devices-error').textContent=err.message;
        btn.disabled=false;
      }
    });
    row.append(info,btn);
    box.appendChild(row);
  }
}
function renderMonitoringScheduleSummary(schedule,pcs){
  const note=$('monitoring-effective-note');
  const input=$('monitoring-interval-input');
  if(!note||!input)return;
  if(hasUnrestrictedInterval()){
    input.min='1';
    input.removeAttribute('max');
  }else{
    input.min='15';
    input.max='120';
  }
  const intervalSec=schedule?.intervalSeconds??30;
  input.value=String(intervalSec);
  const onlineCount=schedule?.activePcCount??(Array.isArray(pcs)?pcs.filter(p=>p.online).length:0);
  if(onlineCount>1&&schedule?.effectiveIntervalMs){
    const effSec=Math.max(1,Math.round(schedule.effectiveIntervalMs/1000));
    note.textContent=`${onlineCount} PCs online · amostragem efetiva estimada: a cada ~${effSec} s (intervalo individual de ${intervalSec} s).`;
  } else {
    note.textContent=`${Math.max(1,onlineCount)} PC online · intervalo individual de ${intervalSec} s.`;
  }
}
async function loadPairedDevices(){
  const errEl=$('devices-error');
  if(errEl)errEl.textContent='';
  try {
    const res=await fetch('/api/devices',{cache:'no-store'});
    const data=await res.json().catch(()=>({}));
    if(!res.ok)throw new Error(data.error||'Não foi possível carregar dispositivos.');
    renderPairedDevicesList(data.devices??[]);
    renderMonitoringScheduleSummary(data.schedule,data.pcs);
  }catch(err){
    if(errEl)errEl.textContent=err.message;
  }
}
$('refresh-devices-btn')?.addEventListener('click',()=>{void loadPairedDevices();});
$('save-interval-btn')?.addEventListener('click',async()=>{
  const errEl=$('general-settings-error')||$('devices-error');
  if(errEl)errEl.textContent='';
  const val=Number($('monitoring-interval-input').value);
  const unrestricted=hasUnrestrictedInterval();
  if(!Number.isInteger(val)||(unrestricted?(val<1||val>86400):(val<15||val>120))){
    if(errEl)errEl.textContent=unrestricted?'Informe um intervalo inteiro a partir de 1 segundo.':'Informe um intervalo inteiro entre 15 e 120 segundos.';
    return;
  }
  try {
    const res=await api('monitoring/interval','POST',{intervalSeconds:val});
    renderMonitoringScheduleSummary(res.schedule,null);
    toast(`Intervalo de monitoramento atualizado para ${val} segundos.`);
  }catch(err){
    if(errEl)errEl.textContent=err.message;
  }
});
$('generate-qr-btn')?.addEventListener('click',async()=>{
  const errEl=$('devices-error');
  errEl.textContent='';
  clearQrCountdown();
  try {
    const res=await api('devices/pairing-token','POST',{});
    renderQrMatrix(res.qrMatrix);
    $('qr-box').hidden=false;
    const expiresMs=Date.parse(res.expiresAt);
    const tick=()=>{
      const leftSec=Math.max(0,Math.ceil((expiresMs-Date.now())/1000));
      if(leftSec<=0){
        $('qr-expiry').textContent='QR Code expirado. Gere um novo código.';
        clearQrCountdown();
      } else {
        $('qr-expiry').textContent=`Válido por ${leftSec} s · uso único.`;
      }
    };
    tick();
    qrCountdownTimer=setInterval(tick,1000);
  }catch(err){
    errEl.textContent=err.message;
  }
});
document.querySelectorAll('.settings-tabs').forEach(tablist=>{
  const tabs=[...tablist.children];
  tabs.forEach(tab=>tab.addEventListener('click',()=>selectSettingsTab(tab)));
  tablist.addEventListener('keydown',e=>{
    const index=tabs.indexOf(e.target);
    if(index<0||!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;
    e.preventDefault();
    const last=tabs.length-1;
    const next=e.key==='Home'?0:e.key==='End'?last:(index+(e.key==='ArrowRight'?1:last))%tabs.length;
    selectSettingsTab(tabs[next]);
    tabs[next].focus();
  });
});
$('ml-reputation-required').addEventListener('change',updateStats);
$('ml-leader-required').addEventListener('change',updateStats);
function updateAmazonCardField(){$('amazon-purchase-card-field').hidden=$('amazon-purchase-payment-method').value==='pix';}
$('amazon-purchase-payment-method').addEventListener('change',updateAmazonCardField);
function updateCardField(){$('purchase-card-field').hidden=$('purchase-payment-method').value==='pix';}
$('purchase-payment-method').addEventListener('change',updateCardField);
function readFreight(id){
  const value=$(id).value.trim();
  return !value?null:/^0(?:,0{1,2})?$/.test(value)?0:parseMoney(value);
}
$('save-settings').addEventListener('click',async()=>{
  const maxShipping=readFreight('purchase-max-shipping');
  const amazonMaxShipping=readFreight('amazon-purchase-max-shipping');
  const amazonPaymentMethod=$('amazon-purchase-payment-method').value;
  const amazonCardLastFour=amazonPaymentMethod==='pix'?null:$('amazon-purchase-card-last-four').value.trim();
  const paymentMethod=$('purchase-payment-method').value;
  const cardLastFour=paymentMethod==='pix'?null:$('purchase-card-last-four').value.trim();
  const invalidField=Number.isNaN(amazonMaxShipping)?$('amazon-purchase-max-shipping'):
    amazonCardLastFour!==null&&!/^\d{4}$/.test(amazonCardLastFour)?$('amazon-purchase-card-last-four'):
    Number.isNaN(maxShipping)?$('purchase-max-shipping'):
    cardLastFour!==null&&!/^\d{4}$/.test(cardLastFour)?$('purchase-card-last-four'):null;
  if(invalidField){
    const shop=invalidField.id.startsWith('amazon-')?'amazon':'ml';
    selectSettingsTab($('settings-tab-'+shop));
    selectSettingsTab($('settings-tab-'+shop+'-purchase'));
    $('settings-error').textContent=invalidField.id.endsWith('max-shipping')
      ?'Teto de frete inválido. Use 0, 19,90 ou deixe em branco.'
      :'Informe os quatro últimos dígitos do cartão salvo no perfil Compra.';
    invalidField.focus();
    return;
  }
  $('settings-error').textContent='';
  try{
    await action('settings','PATCH',{
      amazon:{onlyAmazon:$('amazon-only').checked,purchase:{
        enabled:$('amazon-purchase-enabled').checked,
        paymentMethod:amazonPaymentMethod,
        cardLastFour:amazonCardLastFour,
        freeShippingOnly:$('amazon-purchase-free-shipping').checked,
        maxShippingCents:amazonMaxShipping===null?null:Math.round(amazonMaxShipping*100),
        includeShipping:$('amazon-purchase-include-shipping').checked,
      }},
      ml:{
        requireReputation:$('ml-reputation-required').checked,
        minReputation:$('ml-min-reputation').value,
        requireLeader:$('ml-leader-required').checked,
        minLeader:$('ml-min-leader').value,
        matchMode:$('ml-reputation-match').value,
        purchase:{
          enabled:$('purchase-enabled').checked,paymentMethod,cardLastFour,
          freeShippingOnly:$('purchase-free-shipping').checked,
          maxShippingCents:maxShipping===null?null:Math.round(maxShipping*100),
          includeShipping:$('purchase-include-shipping').checked,
        },
      },
    });
    $('settings-dialog').close();
    toast('Configurações salvas.');
  }catch(error){$('settings-error').textContent=error.message;}
});


let purchasesMarkup='';
const purchaseTime=new Intl.DateTimeFormat('pt-BR',{timeZone:'America/Sao_Paulo',day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'});
try{$('purchase-panel').open=localStorage.getItem('vigia:pix-panel-open')==='true';}catch{}
$('purchase-panel').addEventListener('toggle',()=>{try{localStorage.setItem('vigia:pix-panel-open',String($('purchase-panel').open));}catch{}});
function purchaseOrderMarkup(o){
  const labels={QUEUED:'Na fila',PAUSING_MONITORS:'Pausando monitoramento',REVALIDATING:'Conferindo anúncios',CART:'Ajustando carrinho',CHECKOUT:'Conferindo checkout',WAITING_HUMAN:'Aguardando sua verificação',RESUMING:'Revalidando',FINALIZING:'Gerando pedido',PIX_PENDING:'Pix aguardando pagamento',CARD_PAID:'Pagamento confirmado no cartão',UNCERTAIN:'Confira Minhas compras',BLOCKED:'Compra interrompida',CANCELLED:'Interrompido',CLOSED:'Pedido revisado'};
  const tone=o.status==='PIX_PENDING'?'pending':['UNCERTAIN','BLOCKED'].includes(o.status)?'warning':['CLOSED','CANCELLED'].includes(o.status)?'muted':'progress';
  const items=o.items??[],units=items.reduce((sum,item)=>sum+(item.quantity??0),0);
  const time=o.createdAt&&!Number.isNaN(Date.parse(o.createdAt))?purchaseTime.format(new Date(o.createdAt)):'Horário não informado';
  const total=o.totalCents!=null?'R$ '+money.format(o.totalCents/100):'Em conferência';
  const historyLabel=o.store==='amazon'?'Seus pedidos':'Minhas compras';
  const historyUrl=o.store==='amazon'?'https://www.amazon.com.br/gp/your-account/order-history':'https://myaccount.mercadolivre.com.br/my_purchases/list#nav-header';
  const historyMessages={
    PENDING:'Consultando o histórico da loja.',
    VERIFIED:'Pedido localizado no histórico da loja.',
    NOT_FOUND:'O pedido ainda não apareceu no histórico da loja.',
    NO_REFERENCE:'Histórico consultado. O checkout não informou um identificador verificável.',
    UNAVAILABLE:'Não foi possível verificar o histórico da loja.',
  };
  const historyMessage=historyMessages[o.historyVerification?.status];
  const financialRow=(label,cents,discount=false)=>cents==null?'':`<div><span>${label}</span><strong>${discount?'− ':''}R$ ${money.format(cents/100)}</strong></div>`;
  return `<details class="purchase-order" data-purchase-order="${escapeHtml(o.id)}"><summary class="purchase-order-summary"><span class="purchase-order-dot ${tone}"></span><span class="purchase-order-overview"><span class="purchase-order-line"><strong class="order-status ${tone}">${escapeHtml(labels[o.status]??'Pedido')}</strong><time title="${escapeHtml(formatTime(o.createdAt))}">${escapeHtml(time)}</time></span><span class="purchase-order-description">${storeNames[o.store]??storeNames.ml} · ${items.length} ${items.length===1?'produto':'produtos'} · ${units} ${units===1?'unidade':'unidades'} · ${o.payment==='credit_card'?'Cartão':o.payment==='pix'?'Pix':'Pagamento a definir'}<span class="purchase-order-product"> · ${escapeHtml(items[0]?.name??'Lote de compra')}${items.length>1?' + '+(items.length-1):''}</span></span></span><span class="purchase-order-total"><small>Total do pedido</small><strong>${total}</strong></span><span class="purchase-chevron">${svg('chevron')}</span></summary>
    <div class="purchase-order-body"><p class="purchase-order-message">${escapeHtml(o.message??'')}</p><div class="purchase-detail-grid"><div><h3>Produtos do pedido</h3><ul class="purchase-item-list">${items.map(i=>`<li><span>${escapeHtml(i.name??i.itemId)}</span><small>${i.quantity} ${i.quantity===1?'unidade':'unidades'}${i.requestedQuantity!=null&&i.requestedQuantity!==i.quantity?' de '+i.requestedQuantity+' solicitadas':''}${i.unitCents!=null?' · R$ '+money.format(i.unitCents/100)+' por unidade':''}</small></li>`).join('')}</ul></div><div class="purchase-recap"><h3>Resumo</h3>${financialRow('Produtos',o.subtotalCents)}${o.couponDiscountCents>0?financialRow('Cupons',o.couponDiscountCents,true):''}${o.pixDiscountCents>0?financialRow('Desconto Pix',o.pixDiscountCents,true):''}${financialRow('Frete',o.shippingCents)}${o.totalCents!=null?`<div class="purchase-recap-total"><span>Total</span><strong>${total}</strong></div>`:'<p>Valores exibidos após a conferência.</p>'}</div></div>
    ${o.status==='PIX_PENDING'?`<div class="purchase-pix"><div class="purchase-pix-heading"><div><h3>Pix Copia e Cola</h3><p>Confira o valor no aplicativo do banco antes de pagar.</p></div><button class="button primary" data-copy-pix="${escapeHtml(o.id)}">${svg('copy')}Copiar Pix</button></div><textarea readonly class="pix-code" aria-label="Código Pix do pedido de ${escapeHtml(time)}">${escapeHtml(o.code??'')}</textarea><span class="purchase-disarmed">${svg('shield')}${o.autoDisabledAt?'Compra automática desativada nos produtos deste pedido.':'Pagamento manual no aplicativo do banco.'}</span></div>`:''}
  ${historyMessage?`<p class="purchase-order-message">${historyMessage} <a href="${historyUrl}" target="_blank" rel="noopener noreferrer">${historyLabel}</a></p>`:''}
  ${['PIX_PENDING','CARD_PAID','UNCERTAIN','BLOCKED','CANCELLED'].includes(o.status)?`<div class="purchase-order-footer"><button class="button secondary resolve-order" data-resolve-order="${escapeHtml(o.id)}">Já revisei ${svg('check')}</button></div>`:''}</div></details>`;
}
function renderPurchases(){
  const purchase=state?.purchases,orders=purchase?.orders??[];
  const waiting=orders.find(o=>o.status==='WAITING_HUMAN'),pending=orders.filter(o=>o.status==='PIX_PENDING').length;
  const enabled=['amazon','ml'].filter(store=>state?.settings?.[store]?.purchase?.enabled).map(store=>storeNames[store]);
  $('purchase-status').textContent=waiting?waiting.message:purchase?.busy?'Preparando um pedido no perfil Compra.':enabled.length?'Compra automática ativa em '+enabled.join(' e ')+'.':'Compra automática desativada.';
  $('purchase-count').textContent=String(orders.length);
  $('purchase-summary-meta').textContent=orders.length?'Expanda para consultar valores, produtos e códigos Pix.':'Seu histórico de pedidos, em um só lugar.';
  const attention=$('purchase-attention');attention.hidden=!pending&&!purchase?.busy;attention.textContent=pending?`${pending} Pix ${pending===1?'pendente':'pendentes'}`:waiting?'Verificação necessária':'Preparando compra';
  const markup=orders.length?orders.slice().reverse().map(purchaseOrderMarkup).join(''):'<div class="purchase-empty">'+svg('qr')+'<div><strong>Nenhum pedido por enquanto</strong><p>Os pedidos e seus pagamentos aparecerão aqui.</p></div></div>';
  if(markup!==purchasesMarkup){
    const list=$('purchase-orders'),scroll=list.scrollTop,open=new Set([...list.querySelectorAll('details[data-purchase-order][open]')].map(d=>d.dataset.purchaseOrder));
    list.innerHTML=markup;list.querySelectorAll('details[data-purchase-order]').forEach(d=>{d.open=open.has(d.dataset.purchaseOrder);});list.scrollTop=scroll;purchasesMarkup=markup;
  }
  const last=state?.notifications?.at(-1);$('notification-status').textContent=last?.status==='FAILED'?'Falha ao notificar o Windows: '+last.error:last?.status==='SENT'?'Última notificação enviada ao Windows.':'';
}
$('notification-test').addEventListener('click',async()=>{try{await action('notifications/test');const last=state.notifications.at(-1);toast(last?.status==='SENT'?'Notificação enviada ao Windows.':last?.error??'Confira o estado das notificações.');}catch(e){toast(e.message);}});
$('purchase-orders').addEventListener('click',async e=>{
  const copy=e.target.closest('[data-copy-pix]');if(copy){const order=state.purchases.orders.find(o=>o.id===copy.dataset.copyPix);if(order)try{await navigator.clipboard.writeText(order.code);toast('Código Pix copiado. Confira o valor no banco antes de pagar.');}catch{toast('Selecione o código no campo para copiar.');}return;}
  const resolve=e.target.closest('[data-resolve-order]');if(resolve){const targetOrder=state?.purchases?.orders?.find(o=>o.id===resolve.dataset.resolveOrder);const succeeded=['PIX_PENDING','CARD_PAID'].includes(targetOrder?.status);try{await action('purchases/'+encodeURIComponent(resolve.dataset.resolveOrder)+'/resolve');toast(succeeded?'Pedido revisado. O estado de pagamento não foi alterado.':'Tentativa arquivada. Compra automática mantida.');}catch(error){toast(error.message);}}
});

async function refresh(){
  if(busy||savingDesktopPrefs)return;
  // Avoid replacing an input while the user types a target price.
  if(document.activeElement?.matches('.target-input,.quantity-input,.pix-code'))return;
  try{
    const revision=desktopPrefsRevision;
    const next=await api('state');
    if(revision===desktopPrefsRevision)applyState(next);
  }
  catch{connected=false;updateStats();updateMonitor();syncAdminControls();}
}
hydrateIcons();setTabs();render();updateMonitor();
if(location.protocol==='file:'){toast('Para usar o monitoramento real, abra o Vigia pelo aplicativo.');}
else{refresh();setInterval(refresh,2000);}

let historyRequest=0,historyEntries=[];
$('global-history').addEventListener('click',()=>showAvailabilityHistory());
for(const id of ['history-search','history-store','history-period','history-sort'])$(id).addEventListener(id==='history-search'?'input':'change',renderAvailabilityHistory);
async function showAvailabilityHistory(product){
 const request=++historyRequest;$('history-title').textContent=product?'Histórico do produto':'Histórico global';$('history-product').textContent=product?displayName(product):'Linha do tempo de ofertas elegíveis na Amazon e no Mercado Livre';$('history-search').value='';$('history-store').value='all';$('history-period').value='all';$('history-sort').value='recent';$('history-stats').textContent='';$('history-content').textContent='Carregando histórico…';$('history-dialog').showModal();
 try{
  const {entries}=await api('availability-history'+(product?'?productId='+encodeURIComponent(product.id):''));if(request!==historyRequest)return;
  historyEntries=entries;renderAvailabilityHistory();
 }catch(error){if(request===historyRequest)$('history-content').textContent=error.message;}
}
function renderAvailabilityHistory(){
 const query=$('history-search').value.trim().toLocaleLowerCase('pt-BR'),store=$('history-store').value,days=$('history-period').value,sort=$('history-sort').value;
 const entries=historyEntries.filter(row=>(store==='all'||row.product.store===store)&&(days==='all'||Date.parse(row.at)>=Date.now()-Number(days)*86400000)&&(!query||[row.product.name,row.product.title,row.product.code,row.product.seller].some(v=>String(v??'').toLocaleLowerCase('pt-BR').includes(query))));
 entries.sort((a,b)=>sort==='price'?(a.product.price??Infinity)-(b.product.price??Infinity):sort==='oldest'?Date.parse(a.at)-Date.parse(b.at):Date.parse(b.at)-Date.parse(a.at));
 const priced=entries.filter(row=>Number.isFinite(row.product.price));
 $('history-stats').innerHTML=`<span><strong>${entries.length}</strong> disponibilidades</span><span><strong>${new Set(entries.map(row=>row.productId)).size}</strong> produtos</span><span><strong>${priced.length?'R$ '+money.format(Math.min(...priced.map(row=>row.product.price))):'—'}</strong> menor preço no recorte</span>`;
  const field=(label,value)=>`<div><dt>${label}</dt><dd>${escapeHtml(value??'Não informado')}</dd></div>`;
  $('history-content').innerHTML=entries.length?entries.map(row=>{
   const p=row.product,f=row.filters;
   const minRepLabel=reputationLevelLabels[f.minReputation]??f.minReputation;
   const minLeaderLabel=reputationMedalLabels[f.minLeader]??f.minLeader;
   const filters=p.store==='amazon'?(f.onlyAmazon?'Somente vendidos e entregues pela Amazon':'Todas as ofertas Amazon elegíveis'):[f.requireReputation?'Reputação mínima: '+minRepLabel:null,f.requireLeader?'Medalha mínima: '+minLeaderLabel:null].filter(Boolean).join(f.matchMode==='any'?' OU ':' E ')||'Sem filtro de reputação';
   return `<details class="history-entry"><summary><span><strong>${escapeHtml(displayName(p))}</strong><small>${escapeHtml(storeNames[p.store])} · ${row.type==='PRIMEIRA_OBSERVACAO_DISPONIVEL'?'Primeira observação disponível':'Disponibilidade confirmada'} · ${escapeHtml(formatTime(row.at))}</small></span><b>${p.price==null?'Preço não informado':'R$ '+money.format(p.price)}</b></summary><div class="history-entry-body"><h3>${escapeHtml(displayName(p))}</h3><p class="history-filters">Filtros na leitura: ${escapeHtml(filters)}</p><dl>${field('Plataforma',storeNames[p.store])}${field('Anúncio',p.code)}${field('Vendido por',p.seller)}${field('ID do vendedor',p.sellerId)}${field('Entregue por',p.delivery)}${field('Frete',p.freight==null?'Não informado':'R$ '+money.format(p.freight))}${field('Reputação',reputationLevelLabels[p.reputationLevel]??p.reputationLevel)}${field('MercadoLíder',reputationMedalLabels[p.powerSellerStatus]??p.powerSellerStatus)}${field('Quantidade configurada',p.quantity??1)}${field('Limite por unidade',p.target==null?'Sem limite':'R$ '+money.format(p.target))}</dl><p class="history-url">${escapeHtml(p.url)}</p></div></details>`;
  }).join(''):'<div class="purchase-empty"><div><strong>Nenhuma disponibilidade neste recorte</strong><p>Ajuste os filtros ou aguarde uma nova confirmação. O histórico começa nesta atualização e funciona mesmo com os alertas desativados.</p></div></div>';
}

let waitingForUpdateReload = false;
let fastUpdatePollTimer = null;

function formatUpdateMegabytes(bytes) {
  const mb = Math.max(0, Number(bytes) || 0) / (1024 * 1024);
  return `${mb.toFixed(1).replace('.', ',')} MB`;
}
let activeView = 'products';
let adminEntries = [];
let adminBusy = false;
let pendingRevokeEmail = null;

function canAccessAdmin(auth) {
  return Boolean(auth?.enabled && auth.authenticated && auth.user?.role === 'admin');
}

function hasUnrestrictedInterval() {
  return !state?.auth?.enabled || canAccessAdmin(state?.auth);
}

function isAdminWriteLocked() {
  return !connected || !canAccessAdmin(state?.auth) || Boolean(state?.auth?.offlineMode) || adminBusy;
}

function syncAdminControls() {
  const isOffline = Boolean(state?.auth?.offlineMode);
  const locked = isAdminWriteLocked();
  const offlineNotice = $('admin-offline-notice');
  if (offlineNotice) offlineNotice.hidden = !isOffline;
  for (const id of ['admin-email-input', 'admin-role-input', 'admin-note-input', 'admin-submit-btn']) {
    const el = $(id);
    if (el) el.disabled = locked;
  }
  const refreshBtn = $('admin-refresh');
  if (refreshBtn) refreshBtn.disabled = locked;
  const intervalInput = $('monitoring-interval-input');
  if (intervalInput) {
    if (hasUnrestrictedInterval()) {
      intervalInput.min = '1';
      intervalInput.removeAttribute('max');
    } else {
      intervalInput.min = '15';
      intervalInput.max = '120';
    }
  }
  if (activeView === 'admin') {
    document.querySelectorAll('#admin-allowlist-list [data-toggle-role-email], #admin-allowlist-list [data-revoke-email]').forEach(btn => {
      btn.disabled = locked;
    });
  }
}

function setView(view) {
  const allowedAdmin = canAccessAdmin(state?.auth);
  const next = view === 'devices'
    ? 'devices'
    : (view === 'admin' || view === 'browser-tests') && allowedAdmin ? view : 'products';
  const changed = activeView !== next;
  activeView = next;
  const productsView = $('products-view');
  const devicesView = $('devices-view');
  const adminView = $('admin-view');
  const btView = $('browser-tests-view');
  if (productsView) productsView.hidden = next !== 'products';
  if (devicesView) devicesView.hidden = next !== 'devices';
  if (adminView) adminView.hidden = next !== 'admin';
  if (btView) btView.hidden = next !== 'browser-tests';
  $('nav-products')?.classList.toggle('active', next === 'products');
  $('nav-devices')?.classList.toggle('active', next === 'devices');
  $('nav-admin')?.classList.toggle('active', next === 'admin');
  $('nav-browser-tests')?.classList.toggle('active', next === 'browser-tests');
  const breadcrumb = $('breadcrumb-current');
  if (breadcrumb) {
    breadcrumb.textContent = next === 'devices'
      ? 'Conectar dispositivos'
      : next === 'admin'
        ? 'Administração'
        : next === 'browser-tests'
          ? 'Testes do navegador'
          : 'Produtos';
  }
  window.scrollTo({ top: 0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
  if (next === 'devices') {
    void loadPairedDevices();
  } else {
    clearQrCountdown();
    const qrBox = $('qr-box');
    if (qrBox) qrBox.hidden = true;
  }
  if (next === 'admin') {
    syncAdminControls();
    if (changed || !adminEntries.length) {
      if (state?.auth?.offlineMode) {
        renderAdminAllowlist();
      } else {
        void loadAdminAllowlist();
      }
    }
  }
  if (next === 'browser-tests') {
    void loadBrowserTests();
  } else {
    stopBrowserTestsPolling();
  }
}

function updateAuth() {
  const auth = state?.auth;
  const upd = state?.update;
  const gate = $('auth-gate');
  const pill = $('auth-user-pill');
  const navAdmin = $('nav-admin');
  const banner = $('update-banner');
  const bannerText = $('update-banner-text');
  const spinner = $('update-spinner');
  const applyBtn = $('update-apply-btn');
  const overlay = $('update-overlay');
  const overlayVersion = $('update-overlay-version');
  const overlayTitle = $('update-overlay-title');
  const overlaySubtitle = $('update-overlay-subtitle');
  const progressStage = $('update-progress-stage');
  const progressPercent = $('update-progress-percent');
  const progressBar = $('update-progress-bar');
  const progressFill = $('update-progress-fill');
  const progressBytes = $('update-progress-bytes');
  const overlayNotes = $('update-overlay-notes');

  const overlayActive = Boolean(upd && ['downloading', 'installing', 'restarting'].includes(upd.status));
  if (overlayActive && !fastUpdatePollTimer) {
    fastUpdatePollTimer = setInterval(refresh, 500);
  } else if (!overlayActive && fastUpdatePollTimer) {
    clearInterval(fastUpdatePollTimer);
    fastUpdatePollTimer = null;
  }

  if (overlay) {
    if (overlayActive) {
      overlay.hidden = false;
      const ver = upd.availableVersion ? `v${upd.availableVersion}` : '';
      if (overlayVersion) {
        overlayVersion.hidden = !ver;
        overlayVersion.textContent = ver;
      }
      const downloaded = Number(upd.downloadedBytes) || 0;
      const total = Number(upd.totalBytes) || 0;
      const hasProgress = upd.status === 'downloading' && total > 0;
      const pct = upd.status === 'restarting'
        ? 100
        : hasProgress
          ? Math.max(0, Math.min(100, Math.round((downloaded / total) * 100)))
          : null;

      if (overlayTitle) {
        overlayTitle.textContent = upd.status === 'downloading'
          ? 'Baixando atualização'
          : upd.status === 'installing'
            ? 'Instalando atualização'
            : 'Reiniciando o Vigia';
      }
      if (overlaySubtitle) {
        overlaySubtitle.textContent = upd.status === 'downloading'
          ? 'Baixando e validando a nova versão. Não feche o aplicativo.'
          : upd.status === 'installing'
            ? 'Aplicando os novos arquivos e preparando o instalador…'
            : 'Atualização aplicada com sucesso. O Vigia será reaberto automaticamente.';
      }
      if (progressStage) {
        progressStage.textContent = upd.status === 'downloading'
          ? 'Baixando instalador…'
          : upd.status === 'installing'
            ? 'Verificando e instalando…'
            : 'Concluído · reiniciando…';
      }
      if (progressPercent) {
        progressPercent.textContent = pct !== null ? `${pct}%` : '';
      }
      if (progressFill) {
        if (pct !== null) {
          progressFill.classList.remove('indeterminate');
          progressFill.style.width = `${pct}%`;
        } else {
          progressFill.classList.add('indeterminate');
          progressFill.style.width = '';
        }
      }
      if (progressBar) {
        if (pct !== null) progressBar.setAttribute('aria-valuenow', String(pct));
        else progressBar.removeAttribute('aria-valuenow');
      }
      if (progressBytes) {
        progressBytes.textContent = upd.status === 'downloading' && total > 0
          ? `${formatUpdateMegabytes(downloaded)} de ${formatUpdateMegabytes(total)}`
          : upd.status === 'downloading' && downloaded > 0
            ? `${formatUpdateMegabytes(downloaded)} baixados…`
            : '';
      }
      if (overlayNotes) {
        const notesText = String(upd.notes || '').trim();
        overlayNotes.hidden = !notesText;
        overlayNotes.textContent = notesText;
      }
      if (upd.status === 'restarting' && !waitingForUpdateReload) {
        waitingForUpdateReload = true;
        setTimeout(() => location.reload(), 2500);
      }
    } else {
      overlay.hidden = true;
    }
  }

  const topbarUpdateBtn = $('topbar-update-btn');
  const topbarUpdateLabel = $('topbar-update-label');
  if (topbarUpdateBtn) {
    const showTopbarUpdate = Boolean(upd && ['available', 'ready'].includes(upd.status));
    topbarUpdateBtn.hidden = !showTopbarUpdate;
    if (showTopbarUpdate) {
      const ver = upd.availableVersion ? ` v${upd.availableVersion}` : '';
      const purchaseBusy = Boolean(state?.purchases?.busy);
      topbarUpdateBtn.disabled = busy || purchaseBusy;
      topbarUpdateBtn.title = purchaseBusy
        ? 'Aguarde a compra em andamento antes de atualizar'
        : upd.status === 'ready'
          ? `Atualização${ver} pronta · clique para reiniciar e instalar`
          : `Nova atualização${ver} disponível · clique para baixar e instalar`;
      if (topbarUpdateLabel) {
        topbarUpdateLabel.textContent = upd.status === 'ready'
          ? `Reiniciar p/ atualizar${ver}`
          : `Atualizar${ver}`;
      }
    }
  }

  if (banner && bannerText) {
    banner.hidden = true;
    if (applyBtn) applyBtn.hidden = true;
  }

  const syncNote = $('storage-sync-note');
  if (syncNote) {
    const synced = Boolean(auth?.enabled && auth.authenticated && !auth.offlineMode);
    syncNote.innerHTML = `<span class="status-dot ${synced ? 'green' : ''}"></span> ${synced ? 'Sincronizado automaticamente' : 'Salvo localmente'}`;
  }

  const isAdmin = canAccessAdmin(auth);
  if (navAdmin) navAdmin.hidden = !isAdmin;
  const navBrowserTests = $('nav-browser-tests');
  if (navBrowserTests) navBrowserTests.hidden = !isAdmin;
  if (!isAdmin) {
    adminEntries = [];
    pendingRevokeEmail = null;
    btState = null;
    btSelectedRunId = null;
    stopBrowserTestsPolling();
    if ($('revoke-access-dialog')?.open) $('revoke-access-dialog').close();
    if ($('bt-screenshot-dialog')?.open) $('bt-screenshot-dialog').close();
    if (activeView === 'admin' || activeView === 'browser-tests') setView('products');
  }

  if (!auth || !auth.enabled) {
    if (gate) gate.hidden = true;
    if (pill) pill.hidden = true;
    return;
  }
  if (!auth.authenticated) {
    if (gate) gate.hidden = false;
    if (pill) pill.hidden = true;
    const btn = $('auth-google-btn');
    if (btn && auth.loginUrl) btn.href = auth.loginUrl;
    const note = $('auth-gate-note');
    if (note) {
      note.textContent = auth.offlineExpired
        ? 'Sua sessão offline expirou (mais de 7 dias sem conexão). Conecte-se à internet para renovar.'
        : '';
      note.hidden = !note.textContent;
    }
    return;
  }
  if (gate) gate.hidden = true;
  if (pill) pill.hidden = false;
  const emailEl = $('auth-user-email');
  if (emailEl) {
    const statusTag = auth.offlineMode
      ? ` · offline (${auth.offlineDaysRemaining}d)`
      : auth.syncStatus === 'error'
        ? ' · erro sync'
        : auth.syncStatus === 'syncing'
          ? ' · sincronizando…'
          : '';
    emailEl.textContent = (auth.user?.email ?? '') + statusTag;
    emailEl.title = auth.lastSyncError || (auth.lastSyncedAt ? `Última sincronização: ${formatTime(auth.lastSyncedAt)}` : 'Conectado ao servidor');
  }
  const avatarEl = $('auth-user-avatar');
  if (avatarEl) {
    const pic = auth.user?.picture;
    if (typeof pic === 'string' && pic.startsWith('https://lh3.googleusercontent.com/')) {
      avatarEl.src = pic;
      avatarEl.hidden = false;
    } else {
      avatarEl.removeAttribute('src');
      avatarEl.hidden = true;
    }
  }
  syncAdminControls();
}

function updateAdminStats() {
  const total = adminEntries.length;
  const admins = adminEntries.filter(e => e.role === 'admin').length;
  const users = total - admins;
  const active = adminEntries.filter(e => Boolean(e.lastLoginAt)).length;
  const pad = n => String(n).padStart(2, '0');
  if ($('admin-stat-total')) $('admin-stat-total').textContent = pad(total);
  if ($('admin-stat-admins')) $('admin-stat-admins').textContent = pad(admins);
  if ($('admin-stat-users')) $('admin-stat-users').textContent = pad(users);
  if ($('admin-stat-active')) $('admin-stat-active').textContent = pad(active);
}

async function loadAdminAllowlist() {
  const list = $('admin-allowlist-list');
  const errEl = $('admin-allowlist-error');
  if (!list) return;
  if (state?.auth?.offlineMode) {
    renderAdminAllowlist();
    return;
  }
  if (errEl) errEl.textContent = '';
  list.innerHTML = '<div class="admin-empty">Carregando lista de acessos…</div>';
  adminBusy = true;
  syncAdminControls();
  try {
    const { entries } = await api('admin/allowlist');
    adminEntries = Array.isArray(entries) ? entries : [];
    renderAdminAllowlist();
  } catch (err) {
    if (errEl) errEl.textContent = err.message;
    list.innerHTML = '<div class="admin-empty">Não foi possível carregar as contas autorizadas.</div>';
  } finally {
    adminBusy = false;
    syncAdminControls();
  }
}

function renderAdminAllowlist() {
  updateAdminStats();
  const list = $('admin-allowlist-list');
  if (!list) return;
  const query = ($('admin-search')?.value ?? '').trim().toLocaleLowerCase('pt-BR');
  const roleFilter = $('admin-role-filter')?.value ?? 'all';
  const filtered = adminEntries.filter(entry => {
    if (roleFilter !== 'all' && entry.role !== roleFilter) return false;
    if (!query) return true;
    return [entry.email, entry.name, entry.note]
      .some(value => String(value ?? '').toLocaleLowerCase('pt-BR').includes(query));
  });
  const countEl = $('admin-list-count');
  if (countEl) {
    countEl.textContent = filtered.length === adminEntries.length
      ? String(adminEntries.length)
      : `${filtered.length}/${adminEntries.length}`;
  }
  if (!adminEntries.length) {
    list.innerHTML = `<div class="admin-empty">${state?.auth?.offlineMode ? 'Conecte-se ao servidor para visualizar e gerenciar as contas autorizadas.' : 'Nenhum Gmail cadastrado.'}</div>`;
    return;
  }
  if (!filtered.length) {
    list.innerHTML = '<div class="admin-empty">Nenhuma conta corresponde aos filtros atuais.</div>';
    return;
  }
  const currentEmail = state?.auth?.user?.email;
  const locked = isAdminWriteLocked();
  list.innerHTML = filtered.map(entry => {
    const isSelf = entry.email === currentEmail;
    const isAdminRole = entry.role === 'admin';
    const nextRole = isAdminRole ? 'user' : 'admin';
    const toggleLabel = isAdminRole ? 'Tornar Usuário' : 'Tornar Admin';
    const lastLogin = entry.lastLoginAt ? `Último login: ${formatTime(entry.lastLoginAt)}` : 'Nunca entrou';
    const details = [entry.note ? `Nota: ${entry.note}` : null, lastLogin].filter(Boolean).join(' · ');
    return `
      <div class="admin-allowlist-item">
        <div class="admin-allowlist-meta">
          <div class="admin-allowlist-title">
            <strong>${escapeHtml(entry.email)}</strong>
            <span class="badge ${isAdminRole ? 'available' : 'neutral'}">${isAdminRole ? 'Admin' : 'Usuário'}</span>
            ${isSelf ? '<span class="badge neutral">Você</span>' : ''}
          </div>
          ${entry.name ? `<span class="admin-allowlist-sub">${escapeHtml(entry.name)}</span>` : ''}
          <small>${escapeHtml(details)}</small>
        </div>
        ${isSelf ? '' : `
          <div class="admin-allowlist-actions">
            <button type="button" class="button secondary" data-toggle-role-email="${escapeHtml(entry.email)}" data-next-role="${nextRole}" ${locked ? 'disabled' : ''}>${toggleLabel}</button>
            <button type="button" class="button danger" data-revoke-email="${escapeHtml(entry.email)}" ${locked ? 'disabled' : ''}>Revogar acesso</button>
          </div>
        `}
      </div>
    `;
  }).join('');
}

$('auth-logout')?.addEventListener('click', () => {
  const email = state?.auth?.user?.email;
  const msg = $('logout-message');
  if (msg) msg.textContent = email ? `Deseja encerrar a sessão de ${email}?` : 'Deseja encerrar sua sessão no Vigia?';
  $('logout-dialog')?.showModal();
});

async function triggerPendingUpdate() {
  if (state?.purchases?.busy) {
    toast('Aguarde a conclusão da compra em andamento antes de atualizar.');
    return;
  }
  try {
    if (monitoring) await action('monitor/stop');
    await action('updates/apply', 'POST', {});
    void refresh();
  } catch (err) {
    toast(err.message);
  }
}

$('update-apply-btn')?.addEventListener('click', triggerPendingUpdate);
$('topbar-update-btn')?.addEventListener('click', triggerPendingUpdate);

$('confirm-logout')?.addEventListener('click', async () => {
  try {
    await action('auth/logout', 'POST', {});
    $('logout-dialog')?.close();
    toast('Sessão encerrada.');
  } catch (err) {
    toast(err.message);
  }
});

$('admin-refresh')?.addEventListener('click', () => {
  void loadAdminAllowlist();
});
$('admin-search')?.addEventListener('input', renderAdminAllowlist);
$('admin-role-filter')?.addEventListener('change', renderAdminAllowlist);

$('admin-allowlist-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (isAdminWriteLocked()) return;
  const errEl = $('admin-allowlist-error');
  if (errEl) errEl.textContent = '';
  adminBusy = true;
  syncAdminControls();
  try {
    const email = $('admin-email-input').value.trim();
    const role = $('admin-role-input').value;
    const note = $('admin-note-input').value.trim();
    const result = await api('admin/allowlist', 'POST', { email, role, note });
    $('admin-email-input').value = '';
    $('admin-note-input').value = '';
    adminEntries = Array.isArray(result.entries) ? result.entries : [];
    renderAdminAllowlist();
    toast(`Acesso liberado para ${email}.`);
  } catch (err) {
    if (errEl) errEl.textContent = err.message;
  } finally {
    adminBusy = false;
    syncAdminControls();
  }
});

$('admin-allowlist-list')?.addEventListener('click', async (e) => {
  const toggleBtn = e.target.closest('[data-toggle-role-email]');
  if (toggleBtn) {
    if (isAdminWriteLocked()) return;
    const email = toggleBtn.dataset.toggleRoleEmail;
    const nextRole = toggleBtn.dataset.nextRole === 'admin' ? 'admin' : 'user';
    const existing = adminEntries.find(item => item.email === email);
    const errEl = $('admin-allowlist-error');
    if (errEl) errEl.textContent = '';
    adminBusy = true;
    syncAdminControls();
    try {
      const result = await api('admin/allowlist', 'POST', { email, role: nextRole, note: existing?.note ?? '' });
      adminEntries = Array.isArray(result.entries) ? result.entries : [];
      renderAdminAllowlist();
      toast(`Papel de ${email} atualizado para ${nextRole === 'admin' ? 'Administrador' : 'Usuário'}.`);
    } catch (err) {
      if (errEl) errEl.textContent = err.message;
      toast(err.message);
    } finally {
      adminBusy = false;
      syncAdminControls();
    }
    return;
  }

  const revokeBtn = e.target.closest('[data-revoke-email]');
  if (!revokeBtn || isAdminWriteLocked()) return;
  pendingRevokeEmail = revokeBtn.dataset.revokeEmail;
  const msg = $('revoke-access-message');
  if (msg) msg.textContent = `Revogar o acesso de ${pendingRevokeEmail}?`;
  $('revoke-access-dialog')?.showModal();
});

$('confirm-revoke-access')?.addEventListener('click', async () => {
  if (!pendingRevokeEmail || isAdminWriteLocked()) return;
  const email = pendingRevokeEmail;
  const errEl = $('admin-allowlist-error');
  if (errEl) errEl.textContent = '';
  adminBusy = true;
  syncAdminControls();
  try {
    const result = await api('admin/allowlist/' + encodeURIComponent(email), 'DELETE', {});
    pendingRevokeEmail = null;
    $('revoke-access-dialog')?.close();
    adminEntries = Array.isArray(result.entries) ? result.entries : [];
    renderAdminAllowlist();
    toast(`Acesso revogado de ${email}.`);
  } catch (err) {
    if (errEl) errEl.textContent = err.message;
    toast(err.message);
  } finally {
    adminBusy = false;
    syncAdminControls();
  }
});

// ============================================================
// Testes do navegador headless (somente administradores)
// ============================================================
let btState = null;
let btBusy = false;
let btCategory = 'all';
let btSelectedRunId = null;
let btPollTimer = null;
let btLastActiveRunId = null;
let btLastActiveBatch = null;

const btCategoryLabels = {
  runtime: 'Runtime',
  detectors: 'Detectores',
  stability: 'Estabilidade',
  purchase: 'Compras',
};

const btStatusMeta = {
  passed: { label: 'Aprovado', cls: 'available' },
  warning: { label: 'Atenção', cls: 'neutral' },
  failed: { label: 'Falhou', cls: 'unavailable' },
  cancelled: { label: 'Cancelado', cls: 'neutral' },
  running: { label: 'Executando', cls: 'neutral' },
};

function formatDurationMs(ms) {
  if (ms == null || !Number.isFinite(ms)) return '—';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const totalSec = ms / 1000;
  if (totalSec < 60) return `${totalSec.toFixed(1)} s`;
  const min = Math.floor(totalSec / 60);
  const sec = Math.round(totalSec % 60);
  return `${min}m ${String(sec).padStart(2, '0')}s`;
}

function stopBrowserTestsPolling() {
  if (btPollTimer) {
    clearTimeout(btPollTimer);
    btPollTimer = null;
  }
}

function scheduleBrowserTestsPolling() {
  stopBrowserTestsPolling();
  if (activeView !== 'browser-tests' || (!btState?.activeRun && !btState?.activeBatch)) return;
  btPollTimer = setTimeout(() => {
    void loadBrowserTests({ silent: true });
  }, 1500);
}

async function loadBrowserTests({ silent = false } = {}) {
  if (!canAccessAdmin(state?.auth)) return;
  if (!silent) {
    btBusy = true;
    renderBrowserTests();
  }
  try {
    const prevActiveId = btLastActiveRunId;
    const prevBatch = btLastActiveBatch;
    const next = await api('admin/browser-tests');
    btState = next;
    btLastActiveRunId = next.activeRun?.id ?? null;
    btLastActiveBatch = next.activeBatch ? { ...next.activeBatch } : null;
    if (prevBatch && !next.activeBatch) {
      const batchRuns = (next.history ?? []).filter(item => item.batchId === prevBatch.id);
      if (batchRuns.length) btSelectedRunId = batchRuns[0].id;
      const passedCount = batchRuns.filter(r => r.status === 'passed').length;
      toast(`Bateria concluída: ${prevBatch.label} · ${passedCount}/${batchRuns.length || prevBatch.total} aprovados`);
    } else if (prevActiveId && !next.activeRun && !next.activeBatch) {
      const finished = (next.history ?? []).find(item => item.id === prevActiveId);
      if (finished) {
        btSelectedRunId = finished.id;
        const meta = btStatusMeta[finished.status] ?? { label: finished.status };
        toast(`Teste concluído: ${finished.testName} · ${meta.label}`);
      }
    } else if (!btSelectedRunId && next.history?.length) {
      btSelectedRunId = next.history[0].id;
    }
    renderBrowserTests();
    scheduleBrowserTestsPolling();
  } catch (err) {
    if (!silent) toast(err.message);
  } finally {
    if (!silent) {
      btBusy = false;
      renderBrowserTests();
    }
  }
}

function renderSummaryDetails(run) {
  const s = run.summary;
  if (!s) return '';
  if (s.kind === 'pixelscan') {
    const verdictMap = {
      human: { label: 'Humano (aprovado)', cls: 'available' },
      bot: { label: 'Bot detectado', cls: 'unavailable' },
      inconclusive: { label: 'Inconclusivo', cls: 'neutral' },
      error: { label: 'Erro na coleta', cls: 'unavailable' },
    };
    const vm = verdictMap[s.verdict] ?? { label: String(s.verdict ?? '—'), cls: 'neutral' };
    const groups = s.groups ? Object.entries(s.groups).map(([k, v]) =>
      `<div class="bt-kv-item"><dt>${escapeHtml(k)}</dt><dd><span class="badge ${v === 'Clear' ? 'available' : v === 'Detected' ? 'unavailable' : 'neutral'}">${escapeHtml(v)}</span></dd></div>`
    ).join('') : '';
    const detected = s.detectedChecks?.length
      ? `<div class="bt-error-box">Checks marcados como Detected: ${escapeHtml(s.detectedChecks.join(', '))}</div>`
      : '';
    return `
      <dl class="bt-kv-grid">
        <div class="bt-kv-item"><dt>Veredito PixelScan</dt><dd><span class="badge ${vm.cls}">${escapeHtml(vm.label)}</span></dd></div>
        <div class="bt-kv-item"><dt>Navegador</dt><dd>${escapeHtml(s.browser ?? '—')}</dd></div>
        ${groups}
      </dl>
      ${detected}
    `;
  }
  if (s.kind === 'creepjs') {
    const ratings = s.ratings && typeof s.ratings === 'object'
      ? Object.entries(s.ratings).map(([k, v]) =>
        `<div class="bt-kv-item"><dt>${escapeHtml(k)}</dt><dd>${escapeHtml(typeof v === 'object' ? JSON.stringify(v) : String(v))}</dd></div>`
      ).join('')
      : '';
    const matchText = s.pageWorkerMatch === true
      ? 'Compatível (Página = Worker)'
      : s.pageWorkerMatch === false
        ? 'Divergente (Página ≠ Worker)'
        : 'Não medido';
    const matchCls = s.pageWorkerMatch === true ? 'available' : s.pageWorkerMatch === false ? 'unavailable' : 'neutral';
    return `
      <dl class="bt-kv-grid">
        <div class="bt-kv-item"><dt>Navegador</dt><dd>${escapeHtml(s.browser ?? '—')}</dd></div>
        <div class="bt-kv-item"><dt>Identidade Página vs. Worker</dt><dd><span class="badge ${matchCls}">${escapeHtml(matchText)}</span></dd></div>
        ${ratings}
      </dl>
    `;
  }
  if (s.kind === 'integration') {
    return `
      <dl class="bt-kv-grid">
        <div class="bt-kv-item"><dt>Ciclos aprovados</dt><dd>${escapeHtml(`${s.passedRounds ?? 0} / ${s.totalRounds ?? 0}`)}</dd></div>
        <div class="bt-kv-item"><dt>Navegador</dt><dd>${escapeHtml(s.browser ?? '—')}</dd></div>
      </dl>
    `;
  }
  if (s.kind === 'stability') {
    const casesHtml = Array.isArray(s.cases) && s.cases.length
      ? `<div class="bt-cases-list">${s.cases.map(c => `
          <div class="bt-case-row">
            <span>${escapeHtml(c.name)}</span>
            <span>
              <small>${escapeHtml(formatDurationMs(c.durationMs))}</small>
              <span class="badge ${c.status === 'passed' ? 'available' : 'unavailable'}">${c.status === 'passed' ? 'OK' : 'Falhou'}</span>
            </span>
          </div>
        `).join('')}</div>`
      : '';
    return `
      <dl class="bt-kv-grid">
        <div class="bt-kv-item"><dt>Casos aprovados</dt><dd>${escapeHtml(`${s.passedCases ?? 0} / ${s.totalCases ?? 0}`)}</dd></div>
        <div class="bt-kv-item"><dt>Navegador</dt><dd>${escapeHtml(s.browser ?? '—')}</dd></div>
        ${s.soakSamples ? `<div class="bt-kv-item"><dt>Amostras de soak</dt><dd>${escapeHtml(String(s.soakSamples))}</dd></div>` : ''}
      </dl>
      ${casesHtml}
    `;
  }
  if (s.kind === 'workers') {
    const attHtml = Array.isArray(s.attachments) && s.attachments.length
      ? `<div class="bt-cases-list">${s.attachments.map(a => `
          <div class="bt-case-row">
            <span>${escapeHtml(a.type)}</span>
            <span class="badge ${a.accepted && a.resumed && !a.error ? 'available' : 'unavailable'}">${a.accepted && a.resumed && !a.error ? 'OK' : escapeHtml(a.error || 'Falhou')}</span>
          </div>
        `).join('')}</div>`
      : '';
    return `
      <dl class="bt-kv-grid">
        <div class="bt-kv-item"><dt>Navegador</dt><dd>${escapeHtml(s.browser ?? '—')}</dd></div>
        ${s.mode ? `<div class="bt-kv-item"><dt>Modo</dt><dd>${escapeHtml(s.mode)}</dd></div>` : ''}
      </dl>
      ${attHtml}
    `;
  }
  if (s.kind === 'verify') {
    const filesHtml = Array.isArray(s.files) && s.files.length
      ? `<div class="bt-cases-list">${s.files.map(f => `<div class="bt-case-row"><span>${escapeHtml(f)}</span><span class="badge available">OK</span></div>`).join('')}</div>`
      : '';
    return `
      <dl class="bt-kv-grid">
        <div class="bt-kv-item"><dt>Arquivos verificados</dt><dd>${escapeHtml(String(s.verifiedCount ?? 0))}</dd></div>
      </dl>
      ${filesHtml}
    `;
  }
  if (s.kind === 'purchase') {
    const totalFmt = Number.isInteger(s.totalCents) ? formatPrice(s.totalCents / 100) : '—';
    const faultsHtml = Array.isArray(s.recoveredFaults) && s.recoveredFaults.length
      ? `<div class="bt-cases-list">${s.recoveredFaults.map(f => `<div class="bt-case-row"><span>Falha injetada: ${escapeHtml(f)}</span><span class="badge available">Recuperada</span></div>`).join('')}</div>`
      : '';
    return `
      <dl class="bt-kv-grid">
        <div class="bt-kv-item"><dt>Loja</dt><dd>${escapeHtml(s.storeLabel ?? '—')}</dd></div>
        <div class="bt-kv-item"><dt>Pagamento</dt><dd>${escapeHtml(s.paymentLabel ?? '—')}</dd></div>
        ${s.flowLabel ? `<div class="bt-kv-item"><dt>Caminho simulado</dt><dd>${escapeHtml(s.flowLabel)}</dd></div>` : ''}
        <div class="bt-kv-item"><dt>Total validado</dt><dd>${escapeHtml(totalFmt)}</dd></div>
        <div class="bt-kv-item"><dt>Cliques confiáveis</dt><dd>${escapeHtml(String(s.trustedClicks ?? '—'))}</dd></div>
        <div class="bt-kv-item"><dt>Finalizações</dt><dd>${escapeHtml(String(s.finalClicks ?? '—'))}</dd></div>
      </dl>
      ${faultsHtml}
    `;
  }
  if (s.kind === 'unit') {
    return `
      <dl class="bt-kv-grid">
        <div class="bt-kv-item"><dt>Testes aprovados</dt><dd>${escapeHtml(s.passed != null ? `${s.passed} / ${s.total ?? s.passed}` : '—')}</dd></div>
        <div class="bt-kv-item"><dt>Falhas</dt><dd>${escapeHtml(String(s.failed ?? 0))}</dd></div>
      </dl>
    `;
  }
  return '';
}

function renderBrowserTests() {
  if (!btState) return;
  const runtimeEl = $('bt-env-runtime');
  const chromeEl = $('bt-env-chrome');
  const statusEl = $('bt-env-status');
  const countEl = $('bt-env-count');
  if (runtimeEl) runtimeEl.textContent = btState.runtimeAvailable ? 'Disponível' : 'Ausente';
  if (chromeEl) chromeEl.textContent = btState.chromeAvailable ? (btState.chromeExecutable || 'Encontrado') : 'Não encontrado';
  const running = Boolean(btState.activeRun || btState.activeBatch);
  if (statusEl) {
    statusEl.textContent = btState.activeBatch
      ? `Bateria (${btState.activeBatch.currentIndex}/${btState.activeBatch.total})`
      : btState.activeRun
        ? 'Executando…'
        : 'Pronto';
  }
  if (countEl) countEl.textContent = String((btState.history ?? []).length).padStart(2, '0');

  const runAllBtn = $('bt-run-all');
  if (runAllBtn) {
    runAllBtn.disabled = !connected || btBusy || running || !btState.runtimeAvailable || !btState.chromeAvailable;
  }

  const activePanel = $('bt-active-panel');
  if (activePanel) {
    const active = btState.activeRun;
    const batch = btState.activeBatch;
    activePanel.hidden = !active && !batch;
    if (active || batch) {
      $('bt-active-name').textContent = active ? active.testName : `Preparando bateria: ${batch.label}`;
      const startedRef = active?.startedAt || batch?.startedAt;
      const elapsed = startedRef ? Math.max(0, Date.now() - Date.parse(startedRef)) : 0;
      $('bt-active-meta').textContent = `Iniciado em ${formatTime(startedRef)} · decorrido ${formatDurationMs(elapsed)}`;
      const cancelBtn = $('bt-cancel-btn');
      if (cancelBtn) {
        cancelBtn.innerHTML = svg('stop') + (batch ? 'Cancelar bateria' : 'Cancelar teste');
      }
      const batchBox = $('bt-batch-progress');
      if (batchBox) {
        batchBox.hidden = !batch;
        if (batch) {
          $('bt-batch-label').textContent = `Bateria: ${batch.label} · ${batch.passed} aprovado(s)${batch.failed ? `, ${batch.failed} falha(s)` : ''}`;
          $('bt-batch-counter').textContent = `${batch.currentIndex} / ${batch.total}`;
          const pct = batch.total > 0 ? Math.min(100, Math.round((batch.completed / batch.total) * 100)) : 0;
          const fill = $('bt-progress-fill');
          if (fill) fill.style.width = `${pct}%`;
        }
      }
      const logEl = $('bt-active-log');
      if (logEl) {
        logEl.textContent = active?.log || 'Aguardando saída do processo…';
        logEl.scrollTop = logEl.scrollHeight;
      }
    }
  }

  const catalog = Array.isArray(btState.catalog) ? btState.catalog : [];
  const history = Array.isArray(btState.history) ? btState.history : [];
  const latestByTest = new Map();
  for (const item of history) {
    if (!latestByTest.has(item.testId)) latestByTest.set(item.testId, item);
  }
  const classActions = $('bt-class-actions');
  if (classActions) {
    const categories = ['runtime', 'detectors', 'stability', 'purchase'];
    classActions.innerHTML = categories.map(cat => {
      const items = catalog.filter(item => item.category === cat);
      if (!items.length) return '';
      const needsChrome = cat !== 'runtime' && !btState.chromeAvailable;
      const disabled = !connected || btBusy || running || !btState.runtimeAvailable || needsChrome;
      return `<button type="button" class="button secondary" data-bt-run-category="${cat}" ${disabled ? 'disabled' : ''}>${svg('play')}Rodar ${escapeHtml(btCategoryLabels[cat])} (${items.length})</button>`;
    }).join('');
  }
  const filtered = btCategory === 'all' ? catalog : catalog.filter(item => item.category === btCategory);
  if ($('bt-catalog-count')) $('bt-catalog-count').textContent = String(filtered.length);
  const catalogList = $('bt-catalog-list');
  if (catalogList) {
    catalogList.innerHTML = filtered.map(item => {
      const last = latestByTest.get(item.id);
      const lastMeta = last ? (btStatusMeta[last.status] ?? { label: last.status, cls: 'neutral' }) : null;
      const isThisRunning = btState.activeRun?.testId === item.id;
      const needsChromeMissing = item.category !== 'runtime' && !btState.chromeAvailable;
      const disabled = !connected || btBusy || running || !btState.runtimeAvailable || needsChromeMissing;
      return `
        <article class="bt-test-card">
          <div class="bt-test-meta">
            <div class="bt-test-head">
              <strong>${escapeHtml(item.name)}</strong>
              ${lastMeta ? `<span class="badge ${lastMeta.cls}">${escapeHtml(lastMeta.label)}</span>` : ''}
            </div>
            <p class="bt-test-desc">${escapeHtml(item.description)}</p>
            <div class="bt-test-tags">
              <span class="bt-tag">${escapeHtml(btCategoryLabels[item.category] ?? item.category)}</span>
              <span class="bt-tag">${escapeHtml(item.estimatedDuration)}</span>
              <span class="bt-tag">${item.needsNetwork ? 'Requer internet' : 'Local'}</span>
              ${item.needsReference ? '<span class="bt-tag">Identidade nativa</span>' : ''}
            </div>
          </div>
          <div class="bt-test-actions">
            <button type="button" class="button primary" data-bt-run="${escapeHtml(item.id)}" ${disabled ? 'disabled' : ''}>
              ${svg('play')}${isThisRunning ? 'Executando…' : 'Executar'}
            </button>
          </div>
        </article>
      `;
    }).join('');
  }

  // History list
  if ($('bt-history-count')) $('bt-history-count').textContent = String(history.length);
  const clearBtn = $('bt-clear-history');
  if (clearBtn) clearBtn.disabled = !connected || btBusy || !history.length;
  const historyList = $('bt-history-list');
  if (historyList) {
    if (!history.length) {
      historyList.innerHTML = '<div class="admin-empty">Nenhum teste executado ainda.</div>';
    } else {
      historyList.innerHTML = history.map(item => {
        const meta = btStatusMeta[item.status] ?? { label: item.status, cls: 'neutral' };
        const selected = item.id === btSelectedRunId;
        return `
          <button type="button" class="bt-history-item ${selected ? 'selected' : ''}" data-bt-select="${escapeHtml(item.id)}">
            <div>
              <strong>${escapeHtml(item.testName)}</strong>
              <small>${escapeHtml(formatTime(item.finishedAt || item.startedAt))} · ${escapeHtml(formatDurationMs(item.durationMs))}</small>
            </div>
            <span class="badge ${meta.cls}">${escapeHtml(meta.label)}</span>
          </button>
        `;
      }).join('');
    }
  }

  // Detail card
  const selected = history.find(item => item.id === btSelectedRunId) ?? history[0] ?? null;
  const detailBody = $('bt-detail-body');
  const detailSubtitle = $('bt-detail-subtitle');
  if (detailBody) {
    if (!selected) {
      if (detailSubtitle) detailSubtitle.textContent = 'Selecione uma execução ou inicie um teste para ver o diagnóstico.';
      detailBody.innerHTML = '<div class="admin-empty">Nenhuma execução selecionada ainda.</div>';
    } else {
      const meta = btStatusMeta[selected.status] ?? { label: selected.status, cls: 'neutral' };
      if (detailSubtitle) detailSubtitle.textContent = `${formatTime(selected.finishedAt || selected.startedAt)} · Duração: ${formatDurationMs(selected.durationMs)}`;
      const screenshotUrl = selected.hasScreenshot ? `/api/admin/browser-tests/runs/${encodeURIComponent(selected.id)}/screenshot` : null;
      detailBody.innerHTML = `
        <div class="bt-detail-header">
          <div>
            <strong>${escapeHtml(selected.testName)}</strong>
            <small>ID: ${escapeHtml(selected.artifactId || selected.id)}</small>
          </div>
          <span class="badge ${meta.cls}">${escapeHtml(meta.label)}</span>
        </div>
        ${selected.error ? `<div class="bt-error-box">${escapeHtml(selected.error)}</div>` : ''}
        ${renderSummaryDetails(selected)}
        ${screenshotUrl ? `
          <div class="bt-screenshot-wrap">
            <img class="bt-screenshot-thumb" src="${escapeHtml(screenshotUrl)}" data-bt-screenshot="${escapeHtml(screenshotUrl)}" data-bt-screenshot-title="${escapeHtml(selected.testName)}" alt="Captura de tela do teste ${escapeHtml(selected.testName)}">
            <small>Clique na imagem para ampliar a captura completa.</small>
          </div>
        ` : ''}
        <details class="bt-log-details" ${selected.status === 'failed' ? 'open' : ''}>
          <summary>Saída do terminal (log)</summary>
          <pre class="bt-log">${escapeHtml(selected.log || '(sem saída)')}</pre>
        </details>
      `;
    }
  }
}

$('browser-tests-refresh')?.addEventListener('click', () => {
  void loadBrowserTests();
});

$('bt-category-tabs')?.addEventListener('click', e => {
  const btn = e.target.closest('[data-bt-category]');
  if (!btn) return;
  btCategory = btn.dataset.btCategory;
  document.querySelectorAll('#bt-category-tabs [data-bt-category]').forEach(tab => {
    const active = tab.dataset.btCategory === btCategory;
    tab.classList.toggle('active', active);
    tab.setAttribute('aria-selected', String(active));
  });
  renderBrowserTests();
});

$('bt-catalog-list')?.addEventListener('click', async e => {
  const btn = e.target.closest('[data-bt-run]');
  if (!btn || btBusy) return;
  const testId = btn.dataset.btRun;
  btBusy = true;
  renderBrowserTests();
  try {
    const result = await api('admin/browser-tests/run', 'POST', { testId });
    btState = result.state;
    btLastActiveRunId = result.run?.id ?? null;
    toast(`Teste iniciado: ${result.run?.testName ?? testId}`);
    renderBrowserTests();
    scheduleBrowserTestsPolling();
  } catch (err) {
    toast(err.message);
  } finally {
    btBusy = false;
    renderBrowserTests();
  }
});

async function runBrowserTestBatch(category) {
  if (btBusy) return;
  btBusy = true;
  renderBrowserTests();
  try {
    const result = await api('admin/browser-tests/run-batch', 'POST', { category });
    btState = result.state;
    btLastActiveRunId = result.state?.activeRun?.id ?? null;
    btLastActiveBatch = result.batch ? { ...result.batch } : null;
    toast(`Bateria iniciada: ${result.batch?.label ?? category} (${result.batch?.total ?? 0} testes)`);
    renderBrowserTests();
    scheduleBrowserTestsPolling();
  } catch (err) {
    toast(err.message);
  } finally {
    btBusy = false;
    renderBrowserTests();
  }
}

$('bt-run-all')?.addEventListener('click', () => {
  void runBrowserTestBatch('all');
});

$('bt-class-actions')?.addEventListener('click', e => {
  const btn = e.target.closest('[data-bt-run-category]');
  if (!btn) return;
  void runBrowserTestBatch(btn.dataset.btRunCategory);
});

$('bt-cancel-btn')?.addEventListener('click', async () => {
  if (!btState?.activeRun && !btState?.activeBatch) return;
  try {
    const result = await api('admin/browser-tests/cancel', 'POST', {});
    btState = result.state;
    toast('Cancelamento solicitado.');
    renderBrowserTests();
    scheduleBrowserTestsPolling();
  } catch (err) {
    toast(err.message);
  }
});

$('bt-history-list')?.addEventListener('click', e => {
  const btn = e.target.closest('[data-bt-select]');
  if (!btn) return;
  btSelectedRunId = btn.dataset.btSelect;
  renderBrowserTests();
});

$('bt-clear-history')?.addEventListener('click', async () => {
  if (btBusy) return;
  btBusy = true;
  renderBrowserTests();
  try {
    btState = await api('admin/browser-tests/history', 'DELETE', {});
    btSelectedRunId = null;
    toast('Histórico de testes limpo.');
  } catch (err) {
    toast(err.message);
  } finally {
    btBusy = false;
    renderBrowserTests();
  }
});

$('bt-detail-body')?.addEventListener('click', e => {
  const img = e.target.closest('[data-bt-screenshot]');
  if (!img) return;
  const dialog = $('bt-screenshot-dialog');
  const full = $('bt-screenshot-full');
  const title = $('bt-screenshot-title');
  if (full) full.src = img.dataset.btScreenshot;
  if (title) title.textContent = `Captura · ${img.dataset.btScreenshotTitle || 'Teste do navegador'}`;
  dialog?.showModal();
});



