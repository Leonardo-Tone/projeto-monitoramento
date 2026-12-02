import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createVpsServer } from '../../vps-server/server.mjs';
import { createApplication } from '../server.mjs';
import { generateQrMatrix } from '../server/qr-svg.mjs';
import { RuntimeDeltaBatcher } from '../server/vps-realtime.mjs';
import { PurchaseManager } from '../server/purchase-manager.mjs';
import { defaults } from '../server/availability.mjs';

test('generateQrMatrix builds valid square QR matrix with 3 finder patterns', () => {
  const payload = JSON.stringify({
    v: 1,
    vpsUrl: 'https://meu-notebook.tail12345.ts.net',
    token: 'abcdefghijklmnopqrstuvwxyz012345',
  });
  const qr = generateQrMatrix(payload);
  assert.ok(qr.version >= 1 && qr.version <= 10);
  assert.equal(qr.size, qr.version * 4 + 17);
  assert.equal(qr.modules.length, qr.size);
  assert.equal(qr.modules[0].length, qr.size);
  // Verifica módulo escuro central dos 3 finder patterns (3,3), (3, size-4), (size-4, 3)
  assert.equal(qr.modules[3][3], true);
  assert.equal(qr.modules[3][qr.size - 4], true);
  assert.equal(qr.modules[qr.size - 4][3], true);
});

test('RuntimeDeltaBatcher skips unchanged observations and batches real changes', async () => {
  const sentBatches = [];
  const fakeAuth = {
    authenticated: true,
    async sendRuntimeDeltas(payload) {
      sentBatches.push(payload);
      return { ok: true };
    },
  };
  const batcher = new RuntimeDeltaBatcher({ pcId: 'pc-test', authClient: fakeAuth, debounceMs: 20 });
  const p1 = { id: 'p1', price: 100, available: true, eligible: true, seller: 'Amazon', delivery: 'Amazon', freight: 0, error: null, observation: 'OFERTA_VISIVEL' };
  assert.equal(batcher.queue(p1), true);
  await batcher.flush();
  assert.equal(sentBatches.length, 1);
  assert.equal(sentBatches[0].deltas.length, 1);

  // Mesmo estado -> não enfileira nem envia nada
  assert.equal(batcher.queue({ ...p1 }), false);
  await batcher.flush();
  assert.equal(sentBatches.length, 1);

  // Preço mudou -> envia apenas o campo alterado
  assert.equal(batcher.queue({ ...p1, price: 89.9 }), true);
  await batcher.flush();
  assert.equal(sentBatches.length, 2);
  assert.equal(sentBatches[1].deltas[0].price, 89.9);
  assert.equal('seller' in sentBatches[1].deltas[0], false);
  batcher.reset();
});

test('PurchaseManager aborts silently when multi-PC claimPurchase is denied (409) and completes claim when granted', async () => {
  const product = {
    id: 'prod-ml-1', store: 'ml', code: 'MLB123', type: 'produto', url: 'https://produto.mercadolivre.com.br/MLB-123-_JM',
    name: 'Teclado', target: 200, quantity: 1, alert: true, auto: true, available: true, eligible: true, price: 150,
    sellerId: '123', lastCheckedAt: new Date().toISOString(),
    mlConfirmation: { confirmed: { available: true, withinTarget: true, seller: '123' }, pending: null, count: 2 },
  };
  const settings = defaults();
  settings.ml.purchase.enabled = true;
  settings.ml.purchase.paymentMethod = 'pix';

  let runnerCalled = 0;
  const completedClaims = [];

  // 1. Negado (outro PC já reivindicou) -> não executa runner nem cria pedido
  const registryDenied = { schemaVersion: 1, products: [structuredClone(product)], settings, purchaseOrders: [] };
  const pmDenied = new PurchaseManager({
    registry: registryDenied,
    save: async () => {},
    projectRoot: process.cwd(),
    dataDirectory: process.cwd(),
    getSettings: () => settings,
    getProducts: () => registryDenied.products,
    getExpectedStores: () => ['ml'],
    isPurchaseProfileOpen: () => false,
    notify: async () => {},
    claimPurchase: async () => ({ granted: false, reason: 'in_progress' }),
    runner: async () => { runnerCalled++; return {}; },
  });
  pmDenied.resetCycles();
  await pmDenied.cycle('ml', { ids: ['prod-ml-1'], ok: true, products: registryDenied.products });
  assert.equal(runnerCalled, 0);
  assert.equal(registryDenied.purchaseOrders.length, 0);

  // 2. Concedido -> executa runner e finaliza claim como pix_pending
  const registryOk = { schemaVersion: 1, products: [structuredClone(product)], settings, purchaseOrders: [] };
  const pmOk = new PurchaseManager({
    registry: registryOk,
    save: async () => {},
    projectRoot: process.cwd(),
    dataDirectory: process.cwd(),
    getSettings: () => settings,
    getProducts: () => registryOk.products,
    getExpectedStores: () => ['ml'],
    isPurchaseProfileOpen: () => false,
    notify: async () => {},
    claimPurchase: async () => ({ granted: true, claimId: 'claim-1' }),
    completePurchaseClaim: async (claimId, payload) => { completedClaims.push({ claimId, payload }); },
    runner: async () => {
      runnerCalled++;
      return { payment: 'pix', paid: false, code: '000201PIX', totalCents: 15000 };
    },
  });
  pmOk.resetCycles();
  await pmOk.cycle('ml', { ids: ['prod-ml-1'], ok: true, products: registryOk.products });
  await pmOk.task;
  assert.equal(runnerCalled, 1);
  assert.equal(completedClaims.length, 1);
  assert.equal(completedClaims[0].claimId, 'claim-1');
  assert.equal(completedClaims[0].payload.status, 'pix_pending');
  assert.equal(completedClaims[0].payload.details.pixCode, '000201PIX');
});

test('End-to-end PC (interface) <-> VPS: QR pairing, device revocation, interval control, and SSE remote start/stop', async () => {
  const tmpData = await mkdtemp(join(tmpdir(), 'vigia-etapa2-'));
  const vps = createVpsServer({
    dbPath: ':memory:',
    publicBaseUrl: 'http://127.0.0.1:4400',
    googleClientId: 'cid',
    googleClientSecret: 'csec',
    adminEmails: ['leo@gmail.com'],
    oauthExchange: async () => ({ googleSub: 'sub-leo', email: 'leo@gmail.com', name: 'Leo', picture: '' }),
    rateLimit: { enabled: false },
  });
  await new Promise(resolve => vps.server.listen(0, '127.0.0.1', resolve));
  const vpsUrl = `http://127.0.0.1:${vps.server.address().port}`;

  let adapterStartedWith = null;
  let adapterStopped = false;
  const mockAdapters = {
    amazon: async ({ signal, intervalSeconds, initialDelayMs, onStatus }) => {
      adapterStartedWith = { intervalSeconds, initialDelayMs };
      onStatus('running', 'Mock Amazon');
      await new Promise(resolve => {
        if (signal.aborted) return resolve();
        signal.addEventListener('abort', () => { adapterStopped = true; resolve(); }, { once: true });
      });
    },
    ml: async ({ signal }) => {
      await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
    },
  };

  const app = await createApplication({
    dataDirectory: tmpData,
    vpsUrl,
    adapters: mockAdapters,
    heartbeatIntervalMs: 0,
    deltaDebounceMs: 20,
  });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const localUrl = `http://127.0.0.1:${app.server.address().port}`;

  try {
    // 1. Autentica o PC via fluxo local -> VPS
    const state0 = await (await fetch(`${localUrl}/api/state`)).json();
    const token = state0.token;
    const localHeaders = { 'Content-Type': 'application/json', 'x-vigia-token': token };

    const startAuth = await fetch(`${localUrl}/api/auth/start`, { redirect: 'manual' });
    assert.equal(startAuth.status, 302);
    const vpsStart = await fetch(startAuth.headers.get('location'), { redirect: 'manual' });
    const oauthState = new URL(vpsStart.headers.get('location')).searchParams.get('state');
    const vpsCb = await fetch(`${vpsUrl}/auth/google/callback?code=g1&state=${encodeURIComponent(oauthState)}`, { redirect: 'manual' });
    const localCb = await fetch(vpsCb.headers.get('location'), { redirect: 'manual' });
    assert.equal(localCb.status, 302);

    // Aguarda SSE conectar
    const deadline = Date.now() + 3000;
    while (!app.sseClient.connected && Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 25));
    }
    assert.equal(app.sseClient.connected, true);

    // 2. Adiciona 1 produto Amazon no PC
    const addRes = await fetch(`${localUrl}/api/products`, {
      method: 'POST',
      headers: localHeaders,
      body: JSON.stringify({ url: 'https://www.amazon.com.br/dp/B09V3KXJPB', name: 'Kindle' }),
    });
    assert.equal(addRes.status, 200);

    // 3. PC gera QR Code e Android pareia
    const qrRes = await fetch(`${localUrl}/api/devices/pairing-token`, {
      method: 'POST',
      headers: localHeaders,
      body: JSON.stringify({}),
    });
    assert.equal(qrRes.status, 200);
    const qrData = await qrRes.json();
    assert.ok(qrData.qrMatrix?.size >= 21);

    // Simula login + pareamento do Android na VPS
    const mobStart = await fetch(`${vpsUrl}/auth/google/start?callback=${encodeURIComponent('vigia://auth/callback')}`, { redirect: 'manual' });
    const mobState = new URL(mobStart.headers.get('location')).searchParams.get('state');
    const mobCb = await fetch(`${vpsUrl}/auth/google/callback?code=g2&state=${encodeURIComponent(mobState)}`, { redirect: 'manual' });
    const mobCode = new URL(mobCb.headers.get('location')).searchParams.get('code');
    const mobSession = await (await fetch(`${vpsUrl}/api/auth/exchange`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: mobCode, deviceLabel: 'Galaxy S24', deviceType: 'android' }),
    })).json();
    const mobHeaders = { Authorization: `Bearer ${mobSession.sessionToken}`, 'Content-Type': 'application/json' };

    const pairRes = await fetch(`${vpsUrl}/api/devices/pair`, {
      method: 'POST',
      headers: mobHeaders,
      body: JSON.stringify({ token: qrData.token, deviceName: 'Galaxy S24', fcmToken: 'fcm-s24' }),
    });
    assert.equal(pairRes.status, 200);
    const paired = await pairRes.json();

    // PC enxerga o celular em GET /api/devices
    const devsRes = await (await fetch(`${localUrl}/api/devices`)).json();
    assert.equal(devsRes.devices.length, 1);
    assert.equal(devsRes.devices[0].deviceName, 'Galaxy S24');

    // 4. Android envia comando remoto Iniciar Monitoramento com intervalo de 45s -> PC recebe via SSE e inicia!
    const remoteStart = await fetch(`${vpsUrl}/api/monitoring/control`, {
      method: 'POST',
      headers: mobHeaders,
      body: JSON.stringify({ action: 'start', intervalSeconds: 45 }),
    });
    assert.equal(remoteStart.status, 200);

    const startDeadline = Date.now() + 3000;
    while (!adapterStartedWith && Date.now() < startDeadline) {
      await new Promise(r => setTimeout(r, 25));
    }
    assert.ok(adapterStartedWith, 'PC deveria iniciar o monitoramento após comando SSE do Android');
    assert.equal(adapterStartedWith.intervalSeconds, 45);

    // Android envia comando remoto Parar -> PC para via SSE!
    await fetch(`${vpsUrl}/api/monitoring/control`, {
      method: 'POST',
      headers: mobHeaders,
      body: JSON.stringify({ action: 'stop' }),
    });
    const stopDeadline = Date.now() + 3000;
    while (!adapterStopped && Date.now() < stopDeadline) {
      await new Promise(r => setTimeout(r, 25));
    }
    assert.equal(adapterStopped, true);

    // 5. PC revoga o celular
    const revRes = await fetch(`${localUrl}/api/devices/${paired.device.deviceId}`, {
      method: 'DELETE',
      headers: localHeaders,
      body: JSON.stringify({}),
    });
    assert.equal(revRes.status, 200);
    const mobAfter = await fetch(`${vpsUrl}/api/user/data`, { headers: mobHeaders });
    assert.equal(mobAfter.status, 401);
  } finally {
    await app.close();
    await vps.close();
    await rm(tmpData, { recursive: true, force: true });
  }
});

test('PC reconciles remote Android start/stop via heartbeat even when SSE is unavailable', async () => {
  const tmpData = await mkdtemp(join(tmpdir(), 'vigia-hb-fallback-'));
  const vpsDbPath = join(tmpData, 'vps.db');
  const pcDataDir = join(tmpData, 'pc-data');
  await mkdir(pcDataDir, { recursive: true });

  const vps = createVpsServer({ dbPath: ':memory:', adminEmails: ['fallback@example.com'], rateLimit: { enabled: false } });
  await new Promise(resolve => vps.server.listen(0, '127.0.0.1', resolve));
  const vpsUrl = `http://127.0.0.1:${vps.server.address().port}`;
  let app = null;

  try {
    const owner = vps.db.upsertUser({
      email: 'fallback@example.com',
      googleSub: 'sub-fallback',
      name: 'Fallback Owner',
      picture: '',
      role: 'user',
    });
    const pcSession = vps.db.createSession(owner.id, { deviceLabel: 'PC Fallback', deviceType: 'desktop' });
    await writeFile(join(pcDataDir, 'auth-session.json'), JSON.stringify({
      sessionToken: pcSession.token,
      user: { id: owner.id, email: owner.email, name: owner.name, role: owner.role },
      lastVerifiedAt: new Date().toISOString(),
    }));

    let started = false;
    let stopped = false;
    const adapters = {
      amazon: async ({ signal, onStatus }) => {
        started = true;
        onStatus('running', 'Mock Amazon running');
        await new Promise(resolve => {
          if (signal.aborted) return resolve();
          signal.addEventListener('abort', () => { stopped = true; resolve(); }, { once: true });
        });
      },
      ml: async ({ signal }) => {
        await new Promise(resolve => {
          if (signal.aborted) return resolve();
          signal.addEventListener('abort', resolve, { once: true });
        });
      },
    };

    app = await createApplication({
      dataDirectory: pcDataDir,
      vpsUrl,
      adapters,
      enableRealtimeSse: false,
      heartbeatIntervalMs: 80,
      notifier: async () => {},
    });

    app.server.listen(0, '127.0.0.1');
    await once(app.server, 'listening');
    const localUrl = `http://127.0.0.1:${app.server.address().port}`;
    const state = await (await fetch(`${localUrl}/api/state`)).json();
    const localHeaders = { 'Content-Type': 'application/json', 'X-Vigia-Token': state.token };

    await fetch(`${localUrl}/api/products`, {
      method: 'POST',
      headers: localHeaders,
      body: JSON.stringify({ store: 'amazon', name: 'Teste Fallback', url: 'https://www.amazon.com.br/dp/B000000088', target: 150 }),
    });

    const waitOnline = Date.now() + 2000;
    while (vps.db.listPcs(owner.id).length === 0 && Date.now() < waitOnline) {
      await new Promise(r => setTimeout(r, 20));
    }

    const pcHeaders = { Authorization: `Bearer ${pcSession.token}`, 'Content-Type': 'application/json' };
    const startRes = await fetch(`${vpsUrl}/api/monitoring/control`, {
      method: 'POST',
      headers: pcHeaders,
      body: JSON.stringify({ action: 'start' }),
    });
    assert.equal(startRes.status, 200);

    const startDeadline = Date.now() + 2500;
    while (!started && Date.now() < startDeadline) {
      await new Promise(r => setTimeout(r, 25));
    }
    assert.equal(started, true, 'PC deveria iniciar via reconciliação do heartbeat sem SSE');

    await fetch(`${vpsUrl}/api/monitoring/control`, {
      method: 'POST',
      headers: pcHeaders,
      body: JSON.stringify({ action: 'stop' }),
    });
    const stopDeadline = Date.now() + 2500;
    while (!stopped && Date.now() < stopDeadline) {
      await new Promise(r => setTimeout(r, 25));
    }
    assert.equal(stopped, true, 'PC deveria parar via reconciliação do heartbeat sem SSE');
  } finally {
    if (app) await app.close();
    await vps.close();
    await rm(tmpData, { recursive: true, force: true });
  }
});

test('Regression F-01 & F-02: PC applies remote config_updated while monitoring and resolves 409 conflict without losing mobile edits', async () => {
  const tmpData = await mkdtemp(join(tmpdir(), 'vigia-f01-f02-'));
  const pcDataDir = join(tmpData, 'pc-data');
  await mkdir(pcDataDir, { recursive: true });
  const vps = createVpsServer({ dbPath: ':memory:', adminEmails: ['sync@example.com'], rateLimit: { enabled: false } });
  await new Promise(resolve => vps.server.listen(0, '127.0.0.1', resolve));
  const vpsUrl = `http://127.0.0.1:${vps.server.address().port}`;
  let app = null;

  try {
    const owner = vps.db.upsertUser({
      email: 'sync@example.com',
      googleSub: 'sub-sync',
      name: 'Sync Owner',
      picture: '',
      role: 'admin',
    });
    const pcSession = vps.db.createSession(owner.id, { deviceLabel: 'PC Sync', deviceType: 'desktop' });
    await writeFile(join(pcDataDir, 'auth-session.json'), JSON.stringify({
      sessionToken: pcSession.token,
      user: { id: owner.id, email: owner.email, name: owner.name, role: owner.role },
      lastVerifiedAt: new Date().toISOString(),
    }));

    const adapters = {
      amazon: async ({ signal, onStatus }) => {
        onStatus('running', 'Mock Amazon running');
        await new Promise(resolve => {
          if (signal.aborted) return resolve();
          signal.addEventListener('abort', resolve, { once: true });
        });
      },
      ml: async ({ signal }) => {
        await new Promise(resolve => {
          if (signal.aborted) return resolve();
          signal.addEventListener('abort', resolve, { once: true });
        });
      },
    };

    app = await createApplication({
      dataDirectory: pcDataDir,
      vpsUrl,
      adapters,
      enableRealtimeSse: true,
      heartbeatIntervalMs: 0,
      notifier: async () => {},
    });
    app.server.listen(0, '127.0.0.1');
    await once(app.server, 'listening');
    const localUrl = `http://127.0.0.1:${app.server.address().port}`;
    const state = await (await fetch(`${localUrl}/api/state`)).json();
    const localHeaders = { 'Content-Type': 'application/json', 'X-Vigia-Token': state.token };

    // Adiciona produto inicial no PC e inicia monitoramento
    await fetch(`${localUrl}/api/products`, {
      method: 'POST',
      headers: localHeaders,
      body: JSON.stringify({ store: 'amazon', name: 'Prod PC', url: 'https://www.amazon.com.br/dp/B000000011', target: 100 }),
    });
    await fetch(`${localUrl}/api/monitor/start`, { method: 'POST', headers: localHeaders, body: '{}' });
    assert.equal((await (await fetch(`${localUrl}/api/state`)).json()).running, true);

    // Enquanto o PC está monitorando, outro dispositivo (celular) adiciona um 2º produto na VPS
    const pcAuthHeaders = { Authorization: `Bearer ${pcSession.token}`, 'Content-Type': 'application/json' };
    const currentRemote = await (await fetch(`${vpsUrl}/api/user/data`, { headers: pcAuthHeaders })).json();
    const mobileAdded = [
      ...currentRemote.products,
      { id: 'mobile-prod-2', store: 'amazon', name: 'Prod Celular', url: 'https://www.amazon.com.br/dp/B000000022', target: 200, quantity: 1, alert: true, auto: false },
    ];
    const putMobile = await fetch(`${vpsUrl}/api/user/data`, {
      method: 'PUT',
      headers: pcAuthHeaders,
      body: JSON.stringify({ products: mobileAdded, settings: currentRemote.settings, baseVersion: currentRemote.version }),
    });
    assert.equal(putMobile.status, 200);

    // F-02: PC deve aplicar o config_updated via SSE mesmo estando com running === true
    const deadline = Date.now() + 3000;
    let pcProducts = [];
    while (Date.now() < deadline) {
      pcProducts = (await (await fetch(`${localUrl}/api/state`)).json()).products;
      if (pcProducts.some(p => p.id === 'mobile-prod-2')) break;
      await new Promise(r => setTimeout(r, 30));
    }
    assert.ok(pcProducts.some(p => p.id === 'mobile-prod-2'), 'PC deveria aplicar produto adicionado pelo celular mesmo com monitoramento ativo');

    // F-01: se o celular atualizar novamente e o PC tentar push com baseVersion antigo, não pode sobrescrever
    const afterRemote = await (await fetch(`${vpsUrl}/api/user/data`, { headers: pcAuthHeaders })).json();
    const putMobile3 = await fetch(`${vpsUrl}/api/user/data`, {
      method: 'PUT',
      headers: pcAuthHeaders,
      body: JSON.stringify({
        products: [...afterRemote.products, { id: 'mobile-prod-3', store: 'amazon', name: 'Prod Celular 3', url: 'https://www.amazon.com.br/dp/B000000033', target: 300, quantity: 1, alert: false, auto: false }],
        settings: afterRemote.settings,
        baseVersion: afterRemote.version,
      }),
    });
    assert.equal(putMobile3.status, 200);

    await assert.rejects(
      app.authClient.pushUserData({ products: currentRemote.products, settings: currentRemote.settings, baseVersion: currentRemote.version }),
      err => err.status === 409 && Boolean(err.conflictData),
    );
  } finally {
    if (app) await app.close();
    await vps.close();
    await rm(tmpData, { recursive: true, force: true });
  }
});
