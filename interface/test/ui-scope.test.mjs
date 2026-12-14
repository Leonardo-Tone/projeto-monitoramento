import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const app=readFileSync(new URL('../app.js', import.meta.url),'utf8');
const html=readFileSync(new URL('../index.html', import.meta.url),'utf8');

test('product platform tabs are scoped independently of browser-test filters',()=>{
  assert.equal((app.match(/document\.querySelectorAll\('#products-view \.store-tab\[data-store\]'\)/g)||[]).length,3);
  assert.ok(!app.includes("document.querySelectorAll('.store-tab')"));
  assert.ok(app.includes("document.querySelectorAll('#bt-category-tabs [data-bt-category]')"));
});

test('returning to products preserves the active query; a changed account clears it',()=>{
  assert.ok(app.includes("$('nav-products').addEventListener('click',()=>setView('products'));"));
  assert.match(app,/if\(state\?\.auth\?\.user\?\.email!==next\.auth\?\.user\?\.email\)\{[\s\S]*?currentStore='all';\$\('search'\)\.value='';\$\('available-only'\)\.checked=false/);
});

test('add controls use one guard with a visible reason',()=>{
  assert.ok(app.includes("$('add-top').disabled=addBlocked;"));
  assert.ok(app.includes("$('empty-add').disabled=addBlocked;"));
  assert.ok(html.includes('id="product-add-note"'));
  assert.ok(html.includes('aria-describedby="product-add-note"'));
});

test('sync status requires an explicit synced state',()=>{
  assert.ok(app.includes("auth.syncStatus==='synced'"));
  assert.ok(app.includes("auth.syncStatus==='error'?'Falha de sincronização'"));
});
