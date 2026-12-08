import test from 'node:test';
import assert from 'node:assert/strict';
import { patchProductCard } from '../cards.js';

function fakeInput({ type, action, id, checked = false, value = '', disabled = false }) {
  return {
    type,
    dataset: { action, id },
    checked,
    defaultChecked: checked,
    value,
    defaultValue: value,
    disabled,
  };
}

function fakeControls(outerHTML, inputs) {
  return {
    outerHTML,
    replacedWith: null,
    querySelectorAll(sel) {
      return sel === 'input' ? inputs : [];
    },
    replaceWith(node) {
      this.replacedWith = node;
    },
  };
}

function fakeCard(controls) {
  return {
    className: 'product-card',
    ariaLabel: 'Item',
    querySelector(sel) {
      return sel === '.product-controls' ? controls : null;
    },
  };
}

test('patchProductCard sincroniza .checked quando outerHTML coincide mas checkbox divergiu no DOM', () => {
  const html = '<div class="product-controls"><input type="checkbox" data-action="auto" data-id="p1"></div>';
  const curInput = fakeInput({ type: 'checkbox', action: 'auto', id: 'p1', checked: false });
  // Simula clique do usuário: muda apenas a propriedade .checked sem alterar outerHTML
  curInput.checked = true;
  const nextInput = fakeInput({ type: 'checkbox', action: 'auto', id: 'p1', checked: false });

  const curControls = fakeControls(html, [curInput]);
  const nextControls = fakeControls(html, [nextInput]);

  patchProductCard(fakeCard(curControls), fakeCard(nextControls));

  assert.equal(curControls.replacedWith, null);
  assert.equal(curInput.checked, false);
  assert.equal(curInput.defaultChecked, false);
});

test('patchProductCard sincroniza .value e .disabled quando outerHTML coincide', () => {
  const html = '<div class="product-controls"><input type="number" data-action="quantity" data-id="p1" value="1"></div>';
  const curInput = fakeInput({ type: 'number', action: 'quantity', id: 'p1', value: '1', disabled: false });
  curInput.value = '99';
  const nextInput = fakeInput({ type: 'number', action: 'quantity', id: 'p1', value: '1', disabled: true });

  const curControls = fakeControls(html, [curInput]);
  const nextControls = fakeControls(html, [nextInput]);

  patchProductCard(fakeCard(curControls), fakeCard(nextControls));

  assert.equal(curInput.value, '1');
  assert.equal(curInput.disabled, true);
});
