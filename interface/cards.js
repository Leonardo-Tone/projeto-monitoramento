// Keep stable product photos and titles attached while prices and timestamps change.
function syncControlsState(before, after) {
  if (typeof before.querySelectorAll !== 'function' || typeof after.querySelectorAll !== 'function') return;
  const beforeInputs = before.querySelectorAll('input');
  const afterInputs = after.querySelectorAll('input');
  if (beforeInputs.length !== afterInputs.length) {
    before.replaceWith(after);
    return;
  }
  const active = typeof document !== 'undefined' ? document.activeElement : null;
  for (let i = 0; i < beforeInputs.length; i++) {
    const cur = beforeInputs[i], nxt = afterInputs[i];
    if (cur.type !== nxt.type || cur.dataset?.action !== nxt.dataset?.action || cur.dataset?.id !== nxt.dataset?.id) {
      before.replaceWith(after);
      return;
    }
    cur.disabled = nxt.disabled;
    if (cur.type === 'checkbox') {
      cur.checked = nxt.checked;
      cur.defaultChecked = nxt.defaultChecked;
    } else if (cur !== active) {
      cur.value = nxt.value;
      cur.defaultValue = nxt.defaultValue;
    }
  }
}
export function patchProductCard(current,next) {
  if(current.className!==next.className)current.className=next.className;
  if(current.ariaLabel!==next.ariaLabel)current.ariaLabel=next.ariaLabel;
  for(const selector of ['.product-art','.product-title','.product-tags','.seller-info','.last-check','.product-error','.price-area','.product-actions','.product-controls']) {
    const before=current.querySelector(selector),after=next.querySelector(selector);
    if(before&&after){
      if(selector==='.product-controls'){
        if(before.outerHTML!==after.outerHTML)before.replaceWith(after);
        else syncControlsState(before,after);
      }else if(before.outerHTML!==after.outerHTML)before.replaceWith(after);
    }
    else if(before)before.remove();
    else if(after&&selector==='.product-error')current.querySelector('.last-check').after(after);
  }
}
export function reconcileProductCards(list,products,renderCard) {
  const existing=new Map([...list.children].map(card=>[card.dataset.product,card]));
  const visible=new Set(products.map(p=>p.id));
  for(const card of [...list.children])if(!visible.has(card.dataset.product))card.remove();
  products.forEach((product,index)=>{
    const template=document.createElement('template');template.innerHTML=renderCard(product);
    const next=template.content.firstElementChild;
    const card=existing.get(product.id)??next;
    if(card!==next)patchProductCard(card,next);
    if(list.children[index]!==card)list.insertBefore(card,list.children[index]??null);
  });
}
