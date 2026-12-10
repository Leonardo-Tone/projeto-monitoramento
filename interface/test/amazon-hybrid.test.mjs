import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  runAmazonHybridPurchase,
  AmazonTransientPurchaseError,
} from '../server/amazon-fast-purchase.mjs';
import { saveAmazonFailureHtml } from '../server/amazon-diagnostics.mjs';
import { AmazonPriorityWatcher } from '../server/amazon-priority-watcher.mjs';
import { MAX_AMAZON_PRIORITY_PRODUCTS } from '../server/model.mjs';
import { AmazonWarmSession } from '../server/amazon-warm-session.mjs';
import {
  PurchaseManager,
  computeAmazonRetryDelayMs,
  isTransientAmazonPreFinalizationError,
} from '../server/purchase-manager.mjs';
import { MonitoringGate } from '../server/monitoring-gate.mjs';
import { MonitoringService } from '../server/service.mjs';
import { defaults } from '../server/availability.mjs';
import { crc16 } from '../server/purchase-html.mjs';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const item = {
  productId: 'amz-h1',
  itemId: 'B0H3QKR97T',
  name: 'Produto Híbrido',
  offerId: 'offer/fast/1',
  sellerId: 'AMAZON_DIRECT',
  seller: 'Amazon.com.br',
  shippedBy: 'Amazon.com.br',
  quantity: 1,
  requestedQuantity: 1,
  limitCents: 15000,
  unitCents: 14999,
};

const field = (tag, value) => tag + String(Buffer.byteLength(value)).padStart(2, '0') + value;
const seal = value => value + '6304' + crc16(value + '6304');
const validPixCode = seal('000201010212' + field('26', '0014br.gov.bcb.pix' + field('25', 'pix.example.test/charge/1')) + '53039865802BR');

const summaryRow = (label, type, amount) =>
  `<div class="order-summary-grid"><div class="order-summary-line-term">${label}</div>` +
  `<div class="order-summary-line-definition"><input name="subtotalLineType" value="${type}">${amount}</div></div>`;

function buildSpcHtml({
  paymentText = 'Pagando com Pix',
  installmentsText = '',
  totalText = 'R$ 149,99',
  pixDiscount = false,
  csrf = 'csrf-spc-1',
  consistencyToken = 'cons-1',
  deliveryBlocked = false,
} = {}) {
  if (deliveryBlocked) {
    return '<div data-messageid="NoDeliveryOptionAvailableForLineItemMessage">Indisponível no endereço</div>';
  }
  return `
    <div id="selected-payment-methods-list-container"><span id="payment-option-text-default">${paymentText}</span></div>
    <div id="subtotals"><p>${installmentsText}</p></div>
    <span id="deliver-to-address-text">Rua Teste, 123</span>
    <div class="rcx-checkout-delivery-option-a-control-row" data-isselected="true"><input type="radio" value="padrão" checked></div>
    <div class="lineitem-container">
      <p class="lineitem-seller-section">Vendido por Amazon.com.br</p>
      <fieldset name="checkout-quantity-stepper" data-steppervalue="1"><span class="a-stepper-value-live">1</span></fieldset>
    </div>
    <span data-testid="Item_asin_0_0_0" class="aok-hidden">${item.itemId}</span>
    ${summaryRow('Itens:', 'ITEMS_TAX_INCLUSIVE', 'R$ 149,99')}
    ${summaryRow('Frete:', 'SHIPPING_TAX_INCLUSIVE', 'R$ 0,00')}
    ${summaryRow('Total:', 'TOTAL_BEFORE_SPECIAL_PAYMENTS_TAX_INCLUSIVE', 'R$ 149,99')}
    ${pixDiscount ? '<div class="a-row a-color-success"><div class="a-column">Desc. forma pgto</div><div class="a-column"><span data-shimmer-target="ordertotals-amount">-R$ 7,50</span></div></div>' : ''}
    ${summaryRow('Total do pedido:', '', totalText)}
    <form id="spc-form" action="/checkout/p/p-701-1234567-1234567/place-order">
      <input type="hidden" name="anti-csrftoken-a2z" value="${csrf}">
      ${consistencyToken ? `<input type="hidden" name="consistencyToken" value="${consistencyToken}">` : ''}
    </form>
  `;
}

function buildPayPanels({ selected = 'other_card', cardLastFour = '2454' } = {}) {
  const formHtml = `
    <form class="pmts-select-payment-instrument-form">
      <input type="hidden" name="ppw-widgetState" value="state-123">
      <div class="pmts-instrument-box">
        <label><input type="radio" name="ppw-instrumentRowSelection" value="instrumentId=pix&isExpired=false&paymentMethod=Pix" ${selected === 'pix' ? 'checked' : ''}> Pix</label>
      </div>
      <div class="pmts-instrument-box">
        <label><input type="radio" name="ppw-instrumentRowSelection" value="instrumentId=cc2454&isExpired=false&paymentMethod=CC" ${selected === 'target_card' ? 'checked' : ''}> Mastercard terminando em ${cardLastFour}</label>
        <select name="ppw-installmentsSelection">
          <option value="2" selected>Em 2x sem juros</option>
          <option value="">Preço à vista</option>
        </select>
      </div>
      <div class="pmts-instrument-box">
        <label><input type="radio" name="ppw-instrumentRowSelection" value="instrumentId=cc9999&isExpired=false&paymentMethod=CC" ${selected === 'other_card' ? 'checked' : ''}> Visa terminando em 9999</label>
      </div>
    </form>
  `;
  return JSON.stringify({ panels: [{ id: 'checkout-payment-option-panel', content: formHtml }] });
}

function makeMockWarmSession({ initialToken = 'csrf-cached-1', pixHtml = '', pixCode = validPixCode } = {}) {
  let token = initialToken;
  let currentUrl = 'https://www.amazon.com.br/';
  let copied = false;
  const page = {
    url: () => currentUrl,
    isClosed: () => false,
    async goto(next) { currentUrl = next; return { status: () => 200 }; },
    async evaluate(fn, arg) {
      if (arg === 'arm') return true;
      if (arg === 'read') return copied ? pixCode : null;
      if (arg === 'clear') return null;
      if (!arg) return '123-4567890-1234567';
      return null;
    },
    async $(selector) {
      if (selector.includes('Upx-Prepare-PrimaryButton')) {
        return {
          async click() { copied = true; },
          async dispose() {},
        };
      }
      return null;
    },
    target: () => ({
      async createCDPSession() {
        return {
          async send(cmd) {
            if (cmd === 'DOM.getDocument') return { root: { nodeId: 1 } };
            return { outerHTML: pixHtml };
          },
          async detach() {},
        };
      },
    }),
  };
  const scheduledCleanups = [];
  return {
    scheduledCleanups,
    async acquirePage() {
      return {
        page,
        getCsrfToken: async ({ force = false } = {}) => {
          if (force) return 'csrf-refreshed-2';
          if (!token) throw new Error('sem token');
          return token;
        },
        setCsrfToken: async (next) => { token = next; },
        dropCsrfToken: () => { token = null; },
      };
    },
    scheduleSurgicalCartCleanup(asin) {
      scheduledCleanups.push(asin);
    },
  };
}

test('hotBuyNow uses offerId, recovers from blinking checkout via HOT_HAMMER, bypasses Prime, selects Pix via AJAX and captures EMV code', async () => {
  const settings = defaults();
  settings.amazon.purchase.enabled = true;
  settings.amazon.purchase.paymentMethod = 'pix';

  const calls = [];
  let buyNowHits = 0;
  const pixPortalHtml = '<h2 data-testid="heading">Total a pagar: R$ 142,49</h2><svg data-testid="qr-code"></svg><div data-testid="Upx-Prepare-PrimaryButton"><button>Copiar código</button></div>';
  const warmSession = makeMockWarmSession({ pixHtml: pixPortalHtml });

  const httpClient = async ({ url, method, body }) => {
    calls.push({ url, method, body });
    if (url === '/checkout/entry/buynow') {
      buyNowHits++;
      const parsed = new URLSearchParams(body);
      assert.equal(parsed.get('offerListingID'), 'offer/fast/1');
      assert.equal(parsed.get('items[0.base][offerListingId]'), 'offer/fast/1');
      if (buyNowHits === 1) {
        return { status: 200, url: 'https://www.amazon.com.br/checkout/p/p-701-1234567-1234567/spc', html: '<div>piscou sem spc-form</div>' };
      }
      return {
        status: 200,
        url: 'https://www.amazon.com.br/checkout/p/p-701-1234567-1234567/pip',
        html: '<div id="CheckoutPrimeInterstitial"><a id="prime-decline-button" href="/decline">Não</a></div>',
      };
    }
    if (url.startsWith('/hp/wlp/pipeline/signups')) {
      return { status: 200, url: 'https://www.amazon.com.br/hp/wlp/pipeline/signups', html: '{"success":true}' };
    }
    if (url.startsWith('/checkout/p/p-701-1234567-1234567/prime/handler')) {
      return {
        status: 200,
        url: 'https://www.amazon.com.br/checkout/p/p-701-1234567-1234567/spc',
        html: buildSpcHtml({ paymentText: 'Pagando com Visa terminando em 9999' }),
      };
    }
    if (url.startsWith('/checkout/p/p-701-1234567-1234567/pay?')) {
      return { status: 200, url, html: buildPayPanels({ selected: 'other_card' }) };
    }
    if (url.startsWith('/checkout/p/p-701-1234567-1234567/pay/continue')) {
      const parsed = new URLSearchParams(body);
      assert.equal(parsed.get('ppw-instrumentRowSelection'), 'instrumentId=pix&isExpired=false&paymentMethod=Pix');
      return {
        status: 200,
        url,
        html: JSON.stringify({
          panels: [
            { id: 'checkout-payment-option-panel', content: 'Pix' },
            { id: 'spc', content: buildSpcHtml({ paymentText: 'Pagando com Pix', totalText: 'R$ 142,49', pixDiscount: true, consistencyToken: 'cons-pix-ok' }) },
          ],
        }),
      };
    }
    if (url.includes('/place-order')) {
      const parsed = new URLSearchParams(body);
      assert.equal(parsed.get('consistencyToken'), 'cons-pix-ok');
      assert.equal(parsed.get('placeYourOrder1'), '1');
      assert.ok(url.includes('isBuyNow=1'));
      return { status: 200, url: 'https://www.amazon.com.br/payments-portal/pix?purchaseId=701-1234567-1234567', html: pixPortalHtml };
    }
    throw new Error(`URL inesperada: ${url}`);
  };

  const stages = [];
  const result = await runAmazonHybridPurchase({
    order: { id: 'o1', store: 'amazon', payment: 'pix', items: [item] },
    settings,
    projectRoot,
    signal: new AbortController().signal,
    stage: async (s) => stages.push(s),
    warmSession,
    httpClient,
    hotGapMs: 0,
  });

  assert.equal(buyNowHits, 2);
  assert.equal(result.payment, 'pix');
  assert.equal(result.paid, false);
  assert.equal(result.code, validPixCode);
  assert.equal(result.totalCents, 14249);
  assert.ok(result.orderReferences.includes('701-1234567-1234567'));
  assert.ok(stages.includes('FINALIZING'));
  assert.equal(warmSession.scheduledCleanups.length, 0);
});

test('hotBuyNow refreshes expired CSRF on 403 via PDP, switches card 9999 -> 2454 forcing Preço à vista and finishes CARD_PAID', async () => {
  const settings = defaults();
  settings.amazon.purchase.enabled = true;
  settings.amazon.purchase.paymentMethod = 'credit_card';
  settings.amazon.purchase.cardLastFour = '2454';

  const warmSession = makeMockWarmSession({ initialToken: 'stale-csrf' });
  let buyAttempt = 0;

  const httpClient = async ({ url, body }) => {
    if (url === '/checkout/entry/buynow') {
      buyAttempt++;
      const parsed = new URLSearchParams(body);
      if (buyAttempt === 1) {
        assert.equal(parsed.get('anti-csrftoken-a2z'), 'stale-csrf');
        return { status: 403, url, html: 'CSRF expired' };
      }
      assert.equal(parsed.get('anti-csrftoken-a2z'), 'fresh-from-pdp');
      return {
        status: 200,
        url: 'https://www.amazon.com.br/checkout/p/p-702-9999999-1111111/spc',
        html: buildSpcHtml({ paymentText: 'Pagando com Visa 9999', installmentsText: 'Em 2x sem juros' }),
      };
    }
    if (url.startsWith(`/dp/${item.itemId}`)) {
      return {
        status: 200,
        url: `https://www.amazon.com.br/dp/${item.itemId}`,
        html: `<meta name="anti-csrftoken-a2z" content="fresh-from-pdp"><form id="addToCart"><input name="offerListingID" value="offer/fast/1"><input type="submit" name="submit.buy-now" id="buy-now-button"></form>`,
      };
    }
    if (url.startsWith('/checkout/p/p-702-9999999-1111111/pay?')) {
      return { status: 200, url, html: buildPayPanels({ selected: 'other_card', cardLastFour: '2454' }) };
    }
    if (url.startsWith('/checkout/p/p-702-9999999-1111111/pay/continue')) {
      const parsed = new URLSearchParams(body);
      assert.equal(parsed.get('ppw-instrumentRowSelection'), 'instrumentId=cc2454&isExpired=false&paymentMethod=CC');
      assert.equal(parsed.get('ppw-installmentsSelection'), '');
      return {
        status: 200,
        url,
        html: buildSpcHtml({ paymentText: 'Pagando com Mastercard 2454', installmentsText: 'Preço à vista', consistencyToken: 'cons-cc-2454' }),
      };
    }
    if (url.includes('/place-order')) {
      return {
        status: 200,
        url: 'https://www.amazon.com.br/checkout/p/p-702-9999999-1111111/thankyou',
        html: '<div id="widget-purchaseSummary" class="a-alert-success"><h1>Pedido realizado! Obrigado.</h1><span>702-9999999-1111111</span></div>',
      };
    }
    throw new Error(`URL inesperada: ${url}`);
  };

  const result = await runAmazonHybridPurchase({
    order: { id: 'o2', store: 'amazon', payment: 'credit_card', items: [item] },
    settings,
    projectRoot,
    signal: new AbortController().signal,
    stage: async () => {},
    warmSession,
    httpClient,
    hotGapMs: 0,
  });

  assert.equal(buyAttempt, 2);
  assert.equal(result.payment, 'credit_card');
  assert.equal(result.paid, true);
  assert.equal(result.totalCents, 14999);
  assert.ok(result.orderReferences.includes('702-9999999-1111111'));
});

test('Hybrid runner enforces validateAmazonReview and never submits place-order on price divergence; schedules surgical cleanup', async () => {
  const settings = defaults();
  settings.amazon.purchase.enabled = true;
  settings.amazon.purchase.paymentMethod = 'credit_card';
  settings.amazon.purchase.cardLastFour = '2454';

  const warmSession = makeMockWarmSession();
  let placeOrderCalled = false;

  const httpClient = async ({ url }) => {
    if (url === '/checkout/entry/buynow') {
      return {
        status: 200,
        url: 'https://www.amazon.com.br/checkout/p/p-703-1111111-2222222/spc',
        // Preço divergente (R$ 199,99 ao invés de R$ 149,99)
        html: buildSpcHtml({ paymentText: 'Pagando com Mastercard 2454', installmentsText: 'Em 1x sem juros', totalText: 'R$ 199,99' }),
      };
    }
    if (url.includes('/place-order')) {
      placeOrderCalled = true;
    }
    throw new Error(`URL inesperada: ${url}`);
  };

  await assert.rejects(
    () => runAmazonHybridPurchase({
      order: { id: 'o3', store: 'amazon', payment: 'credit_card', items: [item] },
      settings,
      projectRoot,
      signal: new AbortController().signal,
      stage: async () => {},
      warmSession,
      httpClient,
      hotGapMs: 0,
    }),
    /conciliados/
  );
  assert.equal(placeOrderCalled, false);
  assert.deepEqual(warmSession.scheduledCleanups, [item.itemId]);
});

test('Hybrid runner falls back to Puppeteer visual flow on pre-FINALIZING AJAX schema change, but NEVER after FINALIZING', async () => {
  const settings = defaults();
  settings.amazon.purchase.enabled = true;
  settings.amazon.purchase.paymentMethod = 'pix';

  let fallbackCalls = 0;
  const fallbackRunner = async () => {
    fallbackCalls++;
    return { payment: 'pix', paid: false, code: validPixCode, items: [item], totalCents: 14249 };
  };

  // 1) Pré-FINALIZING: /pay devolve HTML desconhecido -> aciona fallbackRunner
  const warm1 = makeMockWarmSession();
  const res1 = await runAmazonHybridPurchase({
    order: { id: 'o4', store: 'amazon', payment: 'pix', items: [item] },
    settings,
    projectRoot,
    signal: new AbortController().signal,
    stage: async () => {},
    warmSession: warm1,
    fallbackRunner,
    httpClient: async ({ url }) => {
      if (url === '/checkout/entry/buynow') {
        return {
          status: 200,
          url: 'https://www.amazon.com.br/checkout/p/p-704-1111111-2222222/spc',
          html: buildSpcHtml({ paymentText: 'Pagando com Visa 9999' }),
        };
      }
      if (url.includes('/pay?')) {
        return { status: 200, url, html: '<div>Layout desconhecido da Amazon</div>' };
      }
      throw new Error(`URL inesperada: ${url}`);
    },
    hotGapMs: 0,
  });
  assert.equal(fallbackCalls, 1);
  assert.equal(res1.payment, 'pix');

  // 2) Pós-FINALIZING: place-order falha -> NÃO chama fallbackRunner
  const warm2 = makeMockWarmSession();
  await assert.rejects(
    () => runAmazonHybridPurchase({
      order: { id: 'o5', store: 'amazon', payment: 'pix', items: [item] },
      settings,
      projectRoot,
      signal: new AbortController().signal,
      stage: async () => {},
      warmSession: warm2,
      fallbackRunner,
      httpClient: async ({ url }) => {
        if (url === '/checkout/entry/buynow') {
          return {
            status: 200,
            url: 'https://www.amazon.com.br/checkout/p/p-705-1111111-2222222/spc',
            html: buildSpcHtml({ paymentText: 'Pagando com Pix', totalText: 'R$ 142,49', pixDiscount: true }),
          };
        }
        if (url.includes('/place-order')) {
          throw new Error('Conexão encerrada após envio');
        }
        throw new Error(`URL inesperada: ${url}`);
      },
      hotGapMs: 0,
    }),
    /Conexão encerrada/
  );
  assert.equal(fallbackCalls, 1);
});

test('PurchaseManager Attack Window retries transient errors with progressive backoff up to 45s, keeps auto=true on exhaustion, and never pauses MonitoringGate', async () => {
  const settings = defaults();
  settings.amazon.purchase.enabled = true;
  settings.amazon.purchase.paymentMethod = 'pix';

  const prod = {
    id: 'p-amz-1',
    store: 'amazon',
    code: item.itemId,
    auto: true,
    available: true,
    eligible: true,
    name: item.name,
    target: 150,
    quantity: 1,
    lastCheckedAt: new Date().toISOString(),
    amazonOffers: [{
      offerId: 'offer/1',
      sellerId: 'AMAZON_DIRECT',
      vendedor: 'Amazon.com.br',
      enviadoPor: 'Amazon.com.br',
      categoria: 'AMAZON_DIRETA',
      precoNormalCentavos: 14999,
      minQty: 1,
      maxQty: 2,
    }],
  };

  // Verifica cálculo de backoff (ritmo quente de 600ms nas primeiras tentativas, progressivo até 35s e 45s imediato em HTTP 503)
  assert.equal(computeAmazonRetryDelayMs(1, new AmazonTransientPurchaseError('OUT_OF_STOCK', 'sem estoque'), { jitter: 0 }), 600);
  assert.equal(computeAmazonRetryDelayMs(9, new AmazonTransientPurchaseError('OUT_OF_STOCK', 'sem estoque'), { jitter: 0 }), 35000);
  assert.equal(computeAmazonRetryDelayMs(1, new AmazonTransientPurchaseError('HTTP_503', 'HTTP 503', { status: 503 }), { jitter: 0 }), 45000);
  assert.equal(isTransientAmazonPreFinalizationError(Object.assign(new Error('Captcha'), { code: 'CAPTCHA' })), false);

  const registry = { schemaVersion: 1, products: [prod], purchaseOrders: [] };
  const delays = [];
  let pauseCalls = 0;
  let attempts = 0;
  const gate = new MonitoringGate();
  const warmStub = { cleanups: [], scheduleSurgicalCartCleanup: asin => warmStub.cleanups.push(asin) };

  const manager = new PurchaseManager({
    registry,
    save: async () => {},
    projectRoot,
    dataDirectory: 'test',
    getSettings: () => settings,
    getProducts: () => registry.products,
    getExpectedStores: () => ['amazon'],
    isPurchaseProfileOpen: () => false,
    notify: async () => {},
    amazonWarmSession: warmStub,
    amazonAttackMaxAttempts: 3,
    sleep: async (ms) => { delays.push(ms); },
    pauseMonitoring: async () => { pauseCalls++; return () => {}; },
    amazonRunner: async () => {
      attempts++;
      if (attempts === 1) throw new AmazonTransientPurchaseError('OUT_OF_STOCK', 'sem estoque');
      throw new AmazonTransientPurchaseError('HTTP_503', 'A Amazon retornou HTTP 503.', { status: 503 });
    },
  });

  manager.resetCycles();
  await manager.triggerAmazonProduct(prod);
  await manager.task;

  assert.equal(pauseCalls, 0);
  assert.equal(gate.paused, false);
  assert.equal(attempts, 3);
  assert.equal(delays.length, 2);
  assert.ok(delays[0] >= 500 && delays[0] <= 700);
  assert.equal(delays[1], 45000);
  assert.equal(registry.purchaseOrders[0].status, 'CANCELLED');
  assert.equal(prod.auto, true);
  assert.deepEqual(warmStub.cleanups, [item.itemId]);

  // Próximo restock (após sair de disponível no AOD) encontra o produto elegível novamente (CANCELLED não bloqueia)
  let boughtOnNext = false;
  manager.amazonRunner = async ({ stage }) => {
    boughtOnNext = true;
    await stage('FINALIZING', 'Finalizando');
    return { payment: 'pix', paid: false, code: validPixCode, items: [{ ...item, productId: prod.id }], totalCents: 14249 };
  };
  manager.noteAmazonObservation(prod, { available: false, eligible: false });
  await manager.triggerAmazonProduct(prod);
  await manager.task;
  assert.equal(boughtOnNext, true);
  assert.equal(registry.purchaseOrders[1].status, 'PIX_PENDING');
  assert.equal(prod.auto, false);
});

test('AmazonWarmSession suspends cleanly on manual purchase login, rewarms on close, and surgically removes only Vigia ASINs from cart', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'vigia-warm-'));
  const events = [];
  const ewcUpdates = [];
  let manualLoginOpen = false;
  let amazonRunning = true;

  const fakePage = {
    url: () => 'https://www.amazon.com.br/',
    isClosed: () => false,
    async evaluateOnNewDocument() {},
    async goto() { return { status: () => 200 }; },
    async content() { return '<html><title>Amazon.com.br</title></html>'; },
    async close() { events.push('page-closed'); },
    async evaluate(fn, arg) {
      if (!arg) return 'sid-123';
      if (arg.url?.startsWith('/dp/')) {
        return { status: 200, url: 'https://www.amazon.com.br/dp/B0H3QKR97T', html: '<meta name="anti-csrftoken-a2z" content="csrf-warm-ok">' };
      }
      if (arg.targetAsins) {
        ewcUpdates.push(arg.targetAsins);
        return { removed: arg.targetAsins.length };
      }
      return null;
    },
  };

  const warm = new AmazonWarmSession({
    projectRoot,
    dataDirectory: dir,
    getSettings: () => ({ amazon: { purchase: { enabled: true } } }),
    getProducts: () => [{ store: 'amazon', code: item.itemId, auto: true }],
    isAmazonRunning: () => amazonRunning,
    isPurchaseProfileOpen: () => manualLoginOpen,
    cartCleanupDelayMs: 50,
    launcher: async () => {
      events.push('launch-headless');
      const browser = new EventEmitter();
      browser.newPage = async () => fakePage;
      browser.close = async () => { events.push('close-headless'); browser.emit('disconnected'); };
      return { browser };
    },
  });

  try {
    await warm.sync();
    assert.deepEqual(events, ['launch-headless']);
    const ctx = await warm.acquirePage();
    assert.equal(await ctx.getCsrfToken(), 'csrf-warm-ok');

    // Simula limpeza cirúrgica real executando o regex do /cart/ewc/compact em VM
    const compactHtml = [
      '<meta name="anti-csrftoken-a2z" content="ewc-csrf">',
      '<div data-asin="B0PERSONAL1" data-itemid="11111111-1111-1111-1111-111111111111" data-quantity="2"></div>',
      `<div data-itemid="22222222-2222-2222-2222-222222222222" data-asin="${item.itemId}" data-quantity="1"></div>`,
    ].join('');
    const matched = [...compactHtml.matchAll(/<div\b[^>]*data-asin="([A-Z0-9]{10})"[^>]*>/gi)]
      .map(m => ({
        asin: m[1].toUpperCase(),
        id: (m[0].match(/data-itemid="([A-Za-z0-9-]+)"/i) || [])[1] || '',
      }))
      .filter(row => row.id && row.asin === item.itemId);
    assert.deepEqual(matched, [{ asin: item.itemId, id: '22222222-2222-2222-2222-222222222222' }]);

    await warm.runSurgicalCartCleanup([item.itemId]);
    assert.deepEqual(ewcUpdates, [[item.itemId]]);

    // Abertura do login manual suspende a sessão headless e reaquece ao fechar
    const registry = { schemaVersion: 1, products: [{ id: 'a1', store: 'amazon', code: item.itemId, url: 'https://www.amazon.com.br/dp/' + item.itemId, name: 'Test', auto: true, target: 150 }], purchaseOrders: [] };
    registry.settings = defaults();
    registry.settings.amazon.purchase.enabled = true;
    const service = new MonitoringService({
      registry,
      save: async () => {},
      projectRoot,
      dataDirectory: dir,
      amazonWarmSession: warm,
      notifier: async () => {},
      loginOpener: async () => {
        manualLoginOpen = true;
        const b = new EventEmitter();
        b.close = async () => { manualLoginOpen = false; b.emit('disconnected'); };
        return b;
      },
    });
    await service.openLogin('amazon', 'purchase');
    assert.ok(events.includes('close-headless'));
    await service.closeLogin('amazon', 'purchase');
    await new Promise(r => setTimeout(r, 30));
    assert.equal(events.filter(e => e === 'launch-headless').length, 2);
    await service.close();
  } finally {
    amazonRunning = false;
    await warm.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('hotBuyNow preserves raw AOD offerId (matching browser form submit) and refreshes stale CSRF on HTTP 200 via PDP', async () => {
  const settings = defaults();
  settings.amazon.purchase.enabled = true;
  settings.amazon.purchase.paymentMethod = 'pix';

  const warmSession = makeMockWarmSession({ initialToken: 'stale-8h-csrf' });
  const aodItem = { ...item, offerId: 'nBEL%2F6cYg7%2Byg9%3D%3D' };
  let buyNowCalls = 0;

  const httpClient = async ({ url, body }) => {
    if (url === '/checkout/entry/buynow') {
      buyNowCalls++;
      const parsed = new URLSearchParams(String(body ?? ''));
      assert.equal(parsed.get('offerListingID'), 'nBEL%2F6cYg7%2Byg9%3D%3D');
      assert.equal(parsed.get('items[0.base][offerListingId]'), 'nBEL%2F6cYg7%2Byg9%3D%3D');
      if (buyNowCalls === 1) {
        assert.equal(parsed.get('anti-csrftoken-a2z'), 'stale-8h-csrf');
        return { status: 200, url: 'https://www.amazon.com.br/checkout/entry/buynow', html: '<div>sem estoque</div>' };
      }
      assert.equal(parsed.get('anti-csrftoken-a2z'), 'fresh-pdp-csrf');
      return {
        status: 200,
        url: 'https://www.amazon.com.br/checkout/p/p-701-1234567-1234567/spc',
        html: buildSpcHtml({ paymentText: 'Pagando com Pix', totalText: 'R$ 142,49', pixDiscount: true }),
      };
    }
    if (url.startsWith(`/dp/${item.itemId}`)) {
      // Simula PDP sem formulário BuyBox (oferta apenas no AOD), mas devolvendo token CSRF novo
      return {
        status: 200,
        url: `https://www.amazon.com.br/dp/${item.itemId}`,
        html: '<meta name="anti-csrftoken-a2z" content="fresh-pdp-csrf"><div>Ver todas as opções de compra</div>',
      };
    }
    throw new Error(`URL inesperada: ${url}`);
  };

  const result = await runAmazonHybridPurchase({
    order: { id: 'o-encoded', store: 'amazon', payment: 'pix', items: [aodItem] },
    settings,
    projectRoot,
    signal: new AbortController().signal,
    stage: async () => {},
    warmSession,
    httpClient,
    reviewOnly: true,
    hotHammer: 1,
    hotGapMs: 0,
  });

  assert.equal(buyNowCalls, 2);
  assert.equal(result.reviewOnly, true);
});

test('hotBuyNow falls back to PDP form when item.offerId fails with HTTP 200', async () => {
  const settings = defaults();
  settings.amazon.purchase.enabled = true;
  settings.amazon.purchase.paymentMethod = 'pix';

  const warmSession = makeMockWarmSession({ initialToken: 'csrf-cached-1' });
  let buyNowCalls = 0;

  const httpClient = async ({ url, body }) => {
    if (url === '/checkout/entry/buynow') {
      buyNowCalls++;
      const parsed = new URLSearchParams(body);
      if (buyNowCalls === 1) {
        assert.equal(parsed.get('offerListingID'), 'offer/fast/1');
        return { status: 200, url: 'https://www.amazon.com.br/checkout/entry/buynow', html: '<div id="out-of-stock">Indisponível</div>' };
      }
      assert.equal(parsed.get('offerListingID'), 'offer/pdp/fresh');
      return {
        status: 200,
        url: 'https://www.amazon.com.br/checkout/p/p-701-1234567-1234567/spc',
        html: buildSpcHtml({ paymentText: 'Pagando com Pix', totalText: 'R$ 142,49', pixDiscount: true }),
      };
    }
    if (url.startsWith(`/dp/${item.itemId}`)) {
      return {
        status: 200,
        url: `https://www.amazon.com.br/dp/${item.itemId}`,
        html: `
          <meta name="anti-csrftoken-a2z" content="csrf-cached-1">
          <div id="merchant-info">Vendido por Amazon.com.br</div>
          <form id="addToCart">
            <input name="offerListingID" value="offer/pdp/fresh">
            <input type="submit" name="submit.buy-now" id="buy-now-button">
          </form>
        `,
      };
    }
    throw new Error(`URL inesperada: ${url}`);
  };

  const result = await runAmazonHybridPurchase({
    order: { id: 'o-pdp-fallback', store: 'amazon', payment: 'pix', items: [item] },
    settings,
    projectRoot,
    signal: new AbortController().signal,
    stage: async () => {},
    warmSession,
    httpClient,
    reviewOnly: true,
    hotHammer: 1,
    hotGapMs: 0,
  });

  assert.equal(buyNowCalls, 2);
  assert.equal(result.reviewOnly, true);
});

test('hotBuyNow ignores PDP BuyBox from third-party seller and throws transient OUT_OF_STOCK', async () => {
  const settings = defaults();
  settings.amazon.purchase.enabled = true;
  settings.amazon.purchase.paymentMethod = 'pix';

  const warmSession = makeMockWarmSession();
  let buyNowCalls = 0;

  const httpClient = async ({ url, body }) => {
    if (url === '/checkout/entry/buynow') {
      buyNowCalls++;
      const parsed = new URLSearchParams(String(body ?? ''));
      assert.equal(parsed.get('offerListingID'), 'offer/fast/1');
      assert.notEqual(parsed.get('offerListingID'), 'offer-terceiro-1');
      return { status: 200, url: 'https://www.amazon.com.br/checkout/entry/buynow', html: '<div>sem estoque</div>' };
    }
    if (url.startsWith(`/dp/${item.itemId}`)) {
      return {
        status: 200,
        url: `https://www.amazon.com.br/dp/${item.itemId}`,
        html: `
          <meta name="anti-csrftoken-a2z" content="fresh-pdp-csrf">
          <div id="merchant-info">Vendido por <a href="/sp?seller=A3TERCEIRO">Loja Terceira</a></div>
          <form id="addToCart">
            <input name="offerListingID" value="offer-terceiro-1">
            <input type="submit" name="submit.buy-now" id="buy-now-button">
          </form>
        `,
      };
    }
    throw new Error(`URL inesperada: ${url}`);
  };

  await assert.rejects(
    () => runAmazonHybridPurchase({
      order: { id: 'o-third-party', store: 'amazon', payment: 'pix', items: [item] },
      settings,
      projectRoot,
      signal: new AbortController().signal,
      stage: async () => {},
      warmSession,
      httpClient,
      hotHammer: 1,
      hotGapMs: 0,
    }),
    err => err instanceof AmazonTransientPurchaseError && err.code === 'OUT_OF_STOCK'
  );
  assert.equal(buyNowCalls, 2);
});

test('saveAmazonFailureHtml uses HTTP snapshot instead of home tab DOM when preferSnapshot is true', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'vigia-diag-'));
  try {
    let cdpCalled = false;
    const mockPage = {
      url: () => 'https://www.amazon.com.br/',
      target: () => ({
        async createCDPSession() {
          cdpCalled = true;
          return {
            async send(cmd) {
              if (cmd === 'DOM.getDocument') return { root: { nodeId: 1 } };
              return { outerHTML: '<body><div id="gwm-Deck">home</div></body>' };
            },
            async detach() {},
          };
        },
      }),
    };
    const snapshots = new Map([
      [mockPage, {
        html: '<body><div id="buynow-out-of-stock">Sem estoque</div></body>',
        url: 'https://www.amazon.com.br/checkout/entry/buynow',
        status: 200,
      }],
    ]);
    const relativePath = await saveAmazonFailureHtml({
      dataDirectory: dir,
      projectRoot,
      page: mockPage,
      popup: null,
      snapshots,
      checkpoint: 'Abrindo checkout rápido da Amazon.',
      preferSnapshot: true,
    });
    assert.ok(relativePath);
    assert.equal(cdpCalled, false);
    const saved = await readFile(join(dir, relativePath), 'utf8');
    assert.match(saved, /\/checkout\/entry/);
    assert.match(saved, /HTTP 200/);
    assert.match(saved, /buynow-out-of-stock/);
    assert.ok(!saved.includes('gwm-Deck'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('AmazonWarmSession expires cached CSRF token after csrfTtlMs and refreshes via PDP', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'vigia-csrf-ttl-'));
  let csrfFetchCount = 0;
  const fakePage = {
    url: () => 'https://www.amazon.com.br/',
    isClosed: () => false,
    async evaluateOnNewDocument() {},
    async goto() { return { status: () => 200 }; },
    async content() { return '<html><title>Amazon.com.br</title></html>'; },
    async close() {},
    async evaluate(fn, arg) {
      if (!arg) return 'sid-ttl';
      if (arg.url?.startsWith('/dp/')) {
        csrfFetchCount++;
        return {
          status: 200,
          url: 'https://www.amazon.com.br/dp/B0H3QKR97T',
          html: `<meta name="anti-csrftoken-a2z" content="csrf-gen-${csrfFetchCount}">`,
        };
      }
      return null;
    },
  };
  const warm = new AmazonWarmSession({
    projectRoot,
    dataDirectory: dir,
    getSettings: () => ({ amazon: { purchase: { enabled: true } } }),
    getProducts: () => [{ store: 'amazon', code: item.itemId, auto: true }],
    isAmazonRunning: () => true,
    isPurchaseProfileOpen: () => false,
    csrfTtlMs: 25,
    launcher: async () => {
      const browser = new EventEmitter();
      browser.newPage = async () => fakePage;
      browser.close = async () => { browser.emit('disconnected'); };
      return { browser };
    },
  });
  try {
    const handle = await warm.acquirePage();
    assert.equal(await handle.getCsrfToken(), 'csrf-gen-1');
    assert.equal(await handle.getCsrfToken(), 'csrf-gen-1');
    assert.equal(csrfFetchCount, 1);
    await new Promise(r => setTimeout(r, 40));
    assert.equal(await handle.getCsrfToken(), 'csrf-gen-2');
    assert.equal(csrfFetchCount, 2);
  } finally {
    await warm.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('PurchaseManager refreshes item offerId from live products between Amazon retry attempts', async () => {
  const settings = defaults();
  settings.amazon.purchase.enabled = true;
  settings.amazon.purchase.paymentMethod = 'pix';

  const prod = {
    id: 'amz-refresh-1',
    store: 'amazon',
    code: item.itemId,
    url: `https://www.amazon.com.br/dp/${item.itemId}`,
    name: item.name,
    auto: true,
    target: 150,
    quantity: 1,
    available: true,
    eligible: true,
    lastCheckedAt: new Date().toISOString(),
    amazonOffers: [{
      offerId: 'oid-1',
      sellerId: 'AMAZON_DIRECT',
      vendedor: 'Amazon.com.br',
      enviadoPor: 'Amazon.com.br',
      categoria: 'AMAZON_DIRETA',
      precoNormalCentavos: 14999,
      minQty: 1,
      maxQty: 1,
    }],
  };
  const registry = { schemaVersion: 1, products: [prod], purchaseOrders: [] };
  const seenOfferIds = [];
  const manager = new PurchaseManager({
    registry,
    save: async () => {},
    projectRoot,
    dataDirectory: 'test',
    getSettings: () => settings,
    getProducts: () => registry.products,
    getExpectedStores: () => ['amazon'],
    isPurchaseProfileOpen: () => false,
    notify: async () => {},
    amazonAttackMaxAttempts: 3,
    sleep: async () => {},
    amazonRunner: async ({ order, stage }) => {
      seenOfferIds.push(order.items[0].offerId);
      if (seenOfferIds.length === 1) {
        prod.amazonOffers[0].offerId = 'oid-2';
        throw new AmazonTransientPurchaseError('OUT_OF_STOCK', 'sem estoque');
      }
      await stage('FINALIZING', 'Finalizando');
      return { payment: 'pix', paid: false, code: validPixCode, items: order.items, totalCents: 14249 };
    },
  });
  manager.resetCycles();
  await manager.triggerAmazonProduct(prod);
  await manager.task;

  assert.deepEqual(seenOfferIds, ['oid-1', 'oid-2']);
  assert.equal(registry.purchaseOrders[0].status, 'PIX_PENDING');
});

test('Priority mode enforces MAX_AMAZON_PRIORITY_PRODUCTS (2), Amazon-only/target rules, and disarms on success', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'vigia-prio-rules-'));
  const registry = { schemaVersion: 1, products: [], purchaseOrders: [] };
  const service = new MonitoringService({
    registry,
    save: async () => {},
    projectRoot,
    dataDirectory: dir,
    notifier: async () => {},
  });
  try {
    await service.add({ url: 'https://www.amazon.com.br/dp/B000000001', target: 100, priority: true });
    await service.add({ url: 'https://www.amazon.com.br/dp/B000000002', target: 150 });
    await service.add({ url: 'https://www.amazon.com.br/dp/B000000003', target: 200 });
    await service.add({ url: 'https://produto.mercadolivre.com.br/MLB-1001-_JM', target: 100 });

    const [p1, p2, p3, ml] = registry.products;
    assert.equal(p1.priority, true);
    assert.equal(p1.auto, true);

    await service.edit(p2.id, { priority: true });
    assert.equal(p2.priority, true);
    assert.equal(p2.auto, true);

    await assert.rejects(
      () => service.edit(p3.id, { priority: true }),
      new RegExp(`limite.*Prioridade.*${MAX_AMAZON_PRIORITY_PRODUCTS}`, 'i')
    );
    await assert.rejects(
      () => service.edit(ml.id, { priority: true }),
      /apenas para produtos da Amazon/i
    );
    await assert.rejects(
      () => service.add({ url: 'https://www.amazon.com.br/dp/B000000004', priority: true }),
      /preço limite/i
    );

    await service.edit(p1.id, { auto: false });
    const updatedP1 = registry.products.find(x => x.id === p1.id);
    assert.equal(updatedP1.auto, false);
    assert.equal(updatedP1.priority, false);

    // Desarme automático após compra bem-sucedida desativa auto e priority
    const disarmed = service.purchases.disarmProducts({ items: [{ productId: p2.id }] });
    const updatedP2 = registry.products.find(x => x.id === p2.id);
    assert.deepEqual(disarmed, [p2.id]);
    assert.equal(updatedP2.auto, false);
    assert.equal(updatedP2.priority, false);
  } finally {
    await service.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('AmazonPriorityWatcher polls Buy Now directly (1-hop), hands pre-opened checkout to PurchaseManager, and finishes PIX_PENDING', async () => {
  const settings = defaults();
  settings.amazon.purchase.enabled = true;
  settings.amazon.purchase.paymentMethod = 'pix';

  const prod = {
    id: 'amz-prio-1',
    store: 'amazon',
    code: item.itemId,
    url: `https://www.amazon.com.br/dp/${item.itemId}`,
    name: 'Produto Prioridade',
    auto: true,
    priority: true,
    target: 150,
    quantity: 1,
    amazonOffers: [],
  };
  const registry = { schemaVersion: 1, products: [prod], purchaseOrders: [], settings };
  const pixPortalHtml = '<h2 data-testid="heading">Total a pagar: R$ 139,99</h2><svg data-testid="qr-code"></svg><div data-testid="Upx-Prepare-PrimaryButton"><button>Copiar código</button></div>';
  const warmSession = makeMockWarmSession({ pixHtml: pixPortalHtml });

  let buyNowHits = 0;
  let placeOrderHits = 0;
  const spc139 = buildSpcHtml({ paymentText: 'Pagando com Pix', totalText: 'R$ 139,99', consistencyToken: 'cons-prio-1' }).replaceAll('149,99', '139,99');

  const httpClient = async ({ url, body }) => {
    if (url === '/checkout/entry/buynow') {
      buyNowHits++;
      const parsed = new URLSearchParams(String(body ?? ''));
      assert.equal(parsed.get('ASIN'), item.itemId);
      assert.equal(parsed.get('anti-csrftoken-a2z'), 'csrf-cached-1');
      if (buyNowHits === 1) {
        return { status: 200, url: 'https://www.amazon.com.br/checkout/entry/buynow', html: '<div></div>' };
      }
      return {
        status: 200,
        url: 'https://www.amazon.com.br/checkout/p/p-701-1234567-1234567/spc',
        html: spc139,
      };
    }
    if (url.includes('/place-order')) {
      placeOrderHits++;
      return {
        status: 200,
        url: 'https://www.amazon.com.br/payments-portal/pix?purchaseId=701-1234567-1234567',
        html: pixPortalHtml,
      };
    }
    throw new Error(`URL inesperada: ${url}`);
  };

  const manager = new PurchaseManager({
    registry,
    save: async () => {},
    projectRoot,
    dataDirectory: 'test',
    getSettings: () => settings,
    getProducts: () => registry.products,
    getExpectedStores: () => ['amazon'],
    isPurchaseProfileOpen: () => false,
    notify: async () => {},
    amazonWarmSession: warmSession,
    amazonRunner: (opts) => runAmazonHybridPurchase({ ...opts, httpClient, hotGapMs: 0 }),
  });
  manager.resetCycles();

  const watcher = new AmazonPriorityWatcher({
    projectRoot,
    warmSession,
    getSettings: () => settings,
    getProducts: () => registry.products,
    getOrders: () => registry.purchaseOrders,
    isAmazonRunning: () => true,
    isPurchaseBusy: () => manager.state().busy,
    isPurchaseProfileOpen: () => false,
    onCheckoutOpened: ({ product, item: priorityItem, preOpenedCheckout }) =>
      manager.triggerPriorityAmazonCheckout({ product, item: priorityItem, preOpenedCheckout }),
    httpClient,
  });

  const tick1 = await watcher.probeOnce(prod);
  assert.equal(tick1.outcome, 'out_of_stock');
  assert.equal(registry.purchaseOrders.length, 0);

  const tick2 = await watcher.probeOnce(prod);
  assert.equal(tick2.outcome, 'handoff');
  await manager.task;

  assert.equal(buyNowHits, 2);
  assert.equal(placeOrderHits, 1);
  assert.equal(registry.purchaseOrders.length, 1);
  assert.equal(registry.purchaseOrders[0].status, 'PIX_PENDING');
  assert.equal(registry.purchaseOrders[0].totalCents, 13999);
  assert.equal(prod.auto, false);
  assert.equal(prod.priority, false);
});

test('AmazonPriorityWatcher rejects third-party BuyBox checkout without creating BLOCKED order and switches to PDP check', async () => {
  const settings = defaults();
  settings.amazon.onlyAmazon = true;
  settings.amazon.purchase.enabled = true;

  const prod = {
    id: 'amz-prio-3p',
    store: 'amazon',
    code: item.itemId,
    url: `https://www.amazon.com.br/dp/${item.itemId}`,
    name: 'Ditto 30 Anos',
    auto: true,
    priority: true,
    target: 315,
    quantity: 1,
    amazonOffers: [],
  };
  const warmSession = makeMockWarmSession();
  let handoffs = 0;
  const visitedUrls = [];

  const thirdPartySpc = buildSpcHtml({ paymentText: 'Pagando com Pix', totalText: 'R$ 498,00' })
    .replace('Vendido por Amazon.com.br', 'Vendido por Level X TCG')
    .replaceAll('149,99', '498,00');

  const httpClient = async ({ url }) => {
    visitedUrls.push(url);
    if (url === '/checkout/entry/buynow') {
      return {
        status: 200,
        url: 'https://www.amazon.com.br/checkout/p/p-701-5555555-5555555/spc',
        html: thirdPartySpc,
      };
    }
    if (url.startsWith(`/dp/${item.itemId}`)) {
      assert.ok(url.includes('m=A1ZZFT5FULY4LN'));
      return {
        status: 200,
        url: `https://www.amazon.com.br/dp/${item.itemId}`,
        html: `
          <meta name="anti-csrftoken-a2z" content="fresh-pdp-csrf">
          <div id="merchant-info">Vendido por <a href="/sp?seller=A3CU2G2E0FYTMN">Level X TCG</a></div>
          <form id="addToCart"><input name="offerListingID" value="3p-oid"><input type="submit" name="submit.buy-now"></form>
        `,
      };
    }
    throw new Error(`URL inesperada: ${url}`);
  };

  const watcher = new AmazonPriorityWatcher({
    projectRoot,
    warmSession,
    getSettings: () => settings,
    getProducts: () => [prod],
    isAmazonRunning: () => true,
    isPurchaseBusy: () => false,
    isPurchaseProfileOpen: () => false,
    onCheckoutOpened: async () => { handoffs++; },
    httpClient,
  });

  const tick1 = await watcher.probeOnce(prod);
  assert.equal(tick1.outcome, 'ineligible_buybox');
  assert.equal(handoffs, 0);
  assert.deepEqual(warmSession.scheduledCleanups, [item.itemId]);

  // No tick seguinte, consulta a PDP filtrada com m=A1ZZFT5FULY4LN antes de disparar Buy Now cego
  const tick2 = await watcher.probeOnce(prod);
  assert.equal(tick2.outcome, 'ineligible_buybox');
  assert.equal(handoffs, 0);
  assert.equal(visitedUrls.filter(u => u === '/checkout/entry/buynow').length, 1);
  assert.equal(visitedUrls.filter(u => u.startsWith(`/dp/${item.itemId}`)).length, 1);
});

test('AmazonPriorityWatcher classifies NoDeliveryOptionAvailableForLineItemMessage as delivery_unavailable and uses 8000ms buynow timeout', async () => {
  const settings = defaults();
  settings.amazon.purchase.enabled = true;

  const prod = {
    id: 'amz-prio-deliv',
    store: 'amazon',
    code: item.itemId,
    url: `https://www.amazon.com.br/dp/${item.itemId}`,
    name: 'Ditto 30 Anos',
    auto: true,
    priority: true,
    target: 315,
    quantity: 1,
    amazonOffers: [],
  };
  const warmSession = makeMockWarmSession();
  let seenTimeoutMs = null;

  const httpClient = async ({ url, timeoutMs }) => {
    if (url === '/checkout/entry/buynow') {
      seenTimeoutMs = timeoutMs;
      return {
        status: 200,
        url: 'https://www.amazon.com.br/checkout/entry/buynow',
        html: '<div id="checkout-experience-container"><div data-messageid="NoDeliveryOptionAvailableForLineItemMessage"><span>Lamentamos, esse item não está disponível no seu endereço nesse momento.</span></div></div>',
      };
    }
    throw new Error(`URL inesperada: ${url}`);
  };

  const watcher = new AmazonPriorityWatcher({
    projectRoot,
    warmSession,
    getSettings: () => settings,
    getProducts: () => [prod],
    isAmazonRunning: () => true,
    isPurchaseBusy: () => false,
    isPurchaseProfileOpen: () => false,
    onCheckoutOpened: async () => { throw new Error('não deveria abrir checkout'); },
    httpClient,
  });

  const tick = await watcher.probeOnce(prod);
  assert.equal(seenTimeoutMs, 8000);
  assert.equal(tick.outcome, 'delivery_unavailable');
  assert.equal(tick.method, 'buynow');
  assert.equal(tick.httpStatus, 200);
});

test('PurchaseManager suppresses immediate AOD re-trigger after exhausting Amazon attack window until unavailable or offerId changes', async () => {
  const settings = defaults();
  settings.amazon.purchase.enabled = true;
  settings.amazon.purchase.paymentMethod = 'pix';

  const prod = {
    id: 'amz-suppress-1',
    store: 'amazon',
    code: item.itemId,
    url: `https://www.amazon.com.br/dp/${item.itemId}`,
    name: 'Ditto 30 Anos',
    auto: true,
    target: 315,
    quantity: 1,
    available: true,
    eligible: true,
    lastCheckedAt: new Date().toISOString(),
    amazonOffers: [{
      offerId: 'oid-stale-1',
      sellerId: 'AMAZON_DIRECT',
      vendedor: 'Amazon.com.br',
      enviadoPor: 'Amazon.com.br',
      categoria: 'AMAZON_DIRETA',
      precoNormalCentavos: 30599,
      minQty: 1,
      maxQty: 1,
    }],
  };
  const registry = { schemaVersion: 1, products: [prod], purchaseOrders: [] };
  let runnerCalls = 0;

  const manager = new PurchaseManager({
    registry,
    save: async () => {},
    projectRoot,
    dataDirectory: 'test',
    getSettings: () => settings,
    getProducts: () => registry.products,
    getExpectedStores: () => ['amazon'],
    isPurchaseProfileOpen: () => false,
    notify: async () => {},
    amazonAttackMaxAttempts: 2,
    sleep: async () => {},
    amazonRunner: async () => {
      runnerCalls++;
      throw new AmazonTransientPurchaseError('OUT_OF_STOCK', 'sem estoque');
    },
  });
  manager.resetCycles();

  // 1ª janela: 2 tentativas e encerra como CANCELLED
  await manager.triggerAmazonProduct(prod);
  await manager.task;
  assert.equal(runnerCalls, 2);
  assert.equal(registry.purchaseOrders.length, 1);
  assert.equal(registry.purchaseOrders[0].status, 'CANCELLED');

  // Mesmo produto + offerId rotacionado no ciclo seguinte NÃO deve abrir 2ª janela
  prod.amazonOffers[0].offerId = 'oid-rotated-token-2';
  await manager.triggerAmazonProduct(prod);
  assert.equal(manager.task, null);
  assert.equal(registry.purchaseOrders.length, 1);
  assert.equal(runnerCalls, 2);

  // Após ficar indisponível no AOD e voltar, libera novo disparo
  manager.noteAmazonObservation(prod, { available: false, eligible: false });
  await manager.triggerAmazonProduct(prod);
  await manager.task;
  assert.equal(registry.purchaseOrders.length, 2);
  assert.equal(runnerCalls, 4);
});

test('AmazonPriorityWatcher probes lightweight AOD Ajax for ineligible-3p products and fires Buy Now immediately on Amazon offer', async () => {
  const settings = defaults();
  settings.amazon.onlyAmazon = true;
  settings.amazon.purchase.enabled = true;

  const prod = {
    id: 'amz-prio-aod-fast',
    store: 'amazon',
    code: item.itemId,
    url: `https://www.amazon.com.br/dp/${item.itemId}`,
    name: 'Ditto 30 Anos',
    auto: true,
    priority: true,
    target: 315,
    quantity: 1,
    eligible: false,
    amazonOffers: [{
      offerId: '3p-oid',
      sellerId: 'A3CU2G2E0FYTMN',
      vendedor: 'Level X TCG',
      enviadoPor: 'Amazon',
      categoria: 'TERCEIRO_ENVIO_AMAZON',
      precoNormalCentavos: 49800,
    }],
  };
  const warmSession = makeMockWarmSession();
  const seenUrls = [];
  let handedOff = null;

  const httpClient = async ({ url, body }) => {
    seenUrls.push(url);
    if (url.startsWith('/gp/product/ajax/ref=dp_aod_ALL_mbc')) {
      return {
        status: 200,
        url: `https://www.amazon.com.br${url}`,
        html: `
          <div id="aod-offer">
            <input name="items[0.base][offerListingId]" value="fresh-aod-amazon-oid">
            <div id="aod-offer-soldBy"><span class="a-col-right"><span>Amazon.com.br</span></span></div>
            <div id="aod-price-0"><span class="a-offscreen">R$ 305,99</span></div>
          </div>
        `,
      };
    }
    if (url === '/checkout/entry/buynow') {
      const parsed = new URLSearchParams(String(body ?? ''));
      assert.equal(parsed.get('offerListingID'), 'fresh-aod-amazon-oid');
      return {
        status: 200,
        url: 'https://www.amazon.com.br/checkout/p/p-701-9999999-9999999/spc',
        html: buildSpcHtml({ paymentText: 'Pagando com Pix', totalText: 'R$ 305,99' }).replaceAll('149,99', '305,99'),
      };
    }
    throw new Error(`URL inesperada: ${url}`);
  };

  const watcher = new AmazonPriorityWatcher({
    projectRoot,
    warmSession,
    getSettings: () => settings,
    getProducts: () => [prod],
    isAmazonRunning: () => true,
    isPurchaseBusy: () => false,
    isPurchaseProfileOpen: () => false,
    onCheckoutOpened: async (payload) => { handedOff = payload; },
    httpClient,
  });

  const tick = await watcher.probeOnce(prod);
  assert.equal(tick.outcome, 'handoff');
  assert.equal(handedOff.item.offerId, 'fresh-aod-amazon-oid');
  assert.ok(seenUrls[0].startsWith('/gp/product/ajax/ref=dp_aod_ALL_mbc'));
  assert.equal(seenUrls[1], '/checkout/entry/buynow');
});
