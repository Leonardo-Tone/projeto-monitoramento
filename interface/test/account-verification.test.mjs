import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkMonitorAccount, checkoutOrderReferences, matchPurchaseHistory } from '../server/account-verification.mjs';
import { monitorFailure } from '../server/monitor-recovery.mjs';
import { cleanupProfileCache } from '../server/profiles.mjs';

const projectRoot = fileURLToPath(new URL('../..', import.meta.url));

test('session preflight accepts the signed-in account pages and rejects login redirects', async () => {
  for (const { store, requested, authenticated, login, html } of [
    {
      store: 'ml',
      requested: 'https://www.mercadolivre.com.br/accounts/profile#menu-user',
      authenticated: 'https://www.mercadolivre.com.br/pampa/profile',
      login: 'https://www.mercadolivre.com.br/auth/login',
      html: '<title>(4) Meu Perfil</title>',
    },
    {
      store: 'amazon',
      requested: 'https://www.amazon.com.br/gp/css/homepage.html',
      authenticated: 'https://www.amazon.com.br/gp/css/homepage.html',
      login: 'https://www.amazon.com.br/ap/signin',
      html: '<title>Sua conta</title><li class="ya-card-cell">Seus pedidos</li>',
    },
  ]) {
    let closed = 0;
    const check = url => checkMonitorAccount({
      store, purpose: 'monitor', projectRoot, signal: new AbortController().signal,
      browser: { newPage: async () => ({
        goto: async target => { assert.equal(target, requested); return { status: () => 200 }; },
        url: () => url, content: async () => html, close: async () => { closed++; },
      }) },
    });
    await check(authenticated);
    await assert.rejects(check(login), err => {
      assert.match(err.message, /perfil Monitoramento/);
      assert.equal(err.code, 'SESSION_REQUIRED');
      return true;
    });
    assert.equal(closed, 2);
  }
});

test('session preflight preserves transient network/timeout errors instead of wrapping them as session errors', async () => {
  for (const rawError of [
    new Error('net::ERR_FAILED at https://www.amazon.com.br/gp/css/homepage.html'),
    new Error('Navigation timeout of 15000 ms exceeded'),
    Object.assign(new Error('Target closed'), { code: 'BROWSER_DISCONNECTED' }),
  ]) {
    let closed = 0;
    await assert.rejects(
      checkMonitorAccount({
        store: 'ml',
        purpose: 'monitor',
        projectRoot,
        signal: new AbortController().signal,
        browser: {
          newPage: async () => ({
            goto: async () => { throw rawError; },
            url: () => 'about:blank',
            content: async () => '',
            close: async () => { closed++; },
          }),
        },
      }),
      err => {
        assert.equal(err, rawError);
        assert.equal(monitorFailure(err).retryable, true);
        assert.notEqual(err.code, 'SESSION_REQUIRED');
        return true;
      }
    );
    assert.equal(closed, 1);
  }
});

test('session preflight treats transient HTTP 5xx/408 statuses as retryable instead of SESSION_REQUIRED', async () => {
  for (const status of [408, 500, 502, 504]) {
    let closed = 0;
    await assert.rejects(
      checkMonitorAccount({
        store: 'amazon',
        purpose: 'monitor',
        projectRoot,
        signal: new AbortController().signal,
        browser: {
          newPage: async () => ({
            goto: async () => ({ status: () => status }),
            url: () => 'https://www.amazon.com.br/gp/css/homepage.html',
            content: async () => '<html><body>Service error</body></html>',
            close: async () => { closed++; },
          }),
        },
      }),
      err => {
        assert.equal(err.status, status);
        assert.equal(monitorFailure(err).retryable, true);
        assert.notEqual(err.code, 'SESSION_REQUIRED');
        return true;
      }
    );
    assert.equal(closed, 1);
  }
});

test('Amazon history matches the order ID from checkout, even if another order has the same product', () => {
  const store = 'amazon';
  const url = 'https://www.amazon.com.br/your-orders/orders';
  const references = checkoutOrderReferences({ store, urls: ['https://www.amazon.com.br/checkout/p/p-701-0000001-0000002/spc'] });
  const check = (id, reference = references) => matchPurchaseHistory({
    store, url, references: reference, projectRoot,
    html: `<title>Seus pedidos</title><div class="order-card"><a href="/your-orders/order-details?orderID=${id}">Mesmo produto</a></div>`,
  });
  assert.equal(check('701-0000001-0000002'), 'VERIFIED');
  assert.equal(check('701-0000001-0000003'), 'NOT_FOUND');
  assert.equal(check('701-0000001-0000002', []), 'NO_REFERENCE');
});

test('Mercado Livre history requires the same checkout references in the purchase list', () => {
  const store = 'ml';
  const url = 'https://myaccount.mercadolivre.com.br/my_purchases/list#nav-header';
  const references = checkoutOrderReferences({
    store, urls: ['https://www.mercadolivre.com.br/gz/checkout/congrats?pack_id=2000000001&order_id=2000000002'],
  });
  const check = (href, destination = url) => matchPurchaseHistory({
    store, url: destination, references, projectRoot,
    html: `<title>(6) Minhas compras</title><div id="purchase-content-wrapper"><a href="${href}">Mesmo produto</a></div>`,
  });
  assert.equal(check('/post-purchase/my-purchases/2000000003/status?packId=2000000001&amp;orderId=2000000002'), 'VERIFIED');
  assert.equal(check('/post-purchase/my-purchases/2000000003/status?packId=2000000001&amp;orderId=2000000004'), 'NOT_FOUND');
  assert.equal(check('https://example.com/post-purchase/my-purchases/2000000003/status?orderId=2000000002'), 'NOT_FOUND');
  assert.equal(check('/post-purchase/my-purchases/2000000003/status?orderId=2000000002', 'https://www.mercadolivre.com.br/auth/login'), 'UNAVAILABLE');
});

test('cleanupProfileCache removes cache and history while preserving cookies and respects thresholds', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'vigia-cache-clean-'));
  try {
    await mkdir(join(dir, 'Default', 'Cache'), { recursive: true });
    await mkdir(join(dir, 'Default', 'Network'), { recursive: true });
    await writeFile(join(dir, 'Default', 'Cache', 'f_000001'), 'x'.repeat(1024));
    await writeFile(join(dir, 'Default', 'History'), 'sqlite-history');
    await writeFile(join(dir, 'Default', 'Network', 'Cookies'), 'session-cookie-data');
    await writeFile(join(dir, 'Default', 'Login Data'), 'saved-login');

    const t0 = 1_700_000_000_000;
    const first = await cleanupProfileCache(dir, { force: true, now: t0 });
    assert.equal(first.cleaned, true);
    assert.equal(first.removed, 2);
    assert.ok(first.freedBytes > 1024);

    // Cache and History removed, Cookies and Login Data preserved
    await assert.rejects(stat(join(dir, 'Default', 'Cache')));
    await assert.rejects(stat(join(dir, 'Default', 'History')));
    await stat(join(dir, 'Default', 'Network', 'Cookies'));
    await stat(join(dir, 'Default', 'Login Data'));

    // Re-create small cache within 24h: non-forced run skips cleanup
    await mkdir(join(dir, 'Default', 'Cache'), { recursive: true });
    await writeFile(join(dir, 'Default', 'Cache', 'f_000002'), 'small');
    const skipped = await cleanupProfileCache(dir, { force: false, maxAgeMs: 24 * 60 * 60 * 1000, maxBytes: 1024 * 1024, now: t0 + 60_000 });
    assert.equal(skipped.cleaned, false);
    assert.equal(skipped.reason, 'threshold_not_met');
    await stat(join(dir, 'Default', 'Cache', 'f_000002'));

    // Exceeding size threshold triggers cleanup even within 24h
    const bySize = await cleanupProfileCache(dir, { force: false, maxAgeMs: 24 * 60 * 60 * 1000, maxBytes: 4, now: t0 + 60_000 });
    assert.equal(bySize.cleaned, true);
    assert.equal(bySize.reason, 'threshold');
    await assert.rejects(stat(join(dir, 'Default', 'Cache')));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
