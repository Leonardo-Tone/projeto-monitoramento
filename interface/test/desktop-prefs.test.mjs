import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { createApplication } from '../server.mjs';
import { loadDesktopPrefs, normalizeDesktopPrefs, saveDesktopPrefs } from '../server/desktop-prefs.mjs';
import { productInput } from '../server/model.mjs';
import { registryWriter } from '../server/storage.mjs';

const defaults = { launchAtLogin: false, startMinimized: false, autoStartMonitoring: false };
const user = { id: 'test-user', email: 'test@example.com' };
const product = { ...productInput({ store: 'amazon', url: 'https://www.amazon.com.br/dp/B000000001' }), id: 'test-product' };

async function temporaryDirectory(t) {
  const dataDirectory = await mkdtemp(join(tmpdir(), 'vigia-desktop-prefs-'));
  let close;
  t.after(async () => {
    try { await close?.(); }
    finally { await rm(dataDirectory, { recursive: true, force: true }); }
  });
  return { dataDirectory, registerClose: callback => { close = callback; } };
}

async function openApplication({ dataDirectory, registerClose }, options = {}) {
  const app = await createApplication({
    dataDirectory,
    desktopMode: true,
    vpsUrl: '',
    adapters: { amazon: async () => ({ close: async () => {} }), ml: async () => ({ close: async () => {} }) },
    enableRealtimeSse: false,
    heartbeatIntervalMs: 0,
    ...options,
  });
  registerClose(() => app.close());
  app.server.address = () => ({ port: 43180 });
  const request = (method, url, headers = {}, body) => new Promise(resolve => {
    const incoming = Object.assign(Readable.from(body ? [JSON.stringify(body)] : []), {
      method, url, headers: { host: '127.0.0.1:43180', ...headers },
    });
    let status;
    app.server.emit('request', incoming, {
      setHeader() {},
      writeHead(code) { status = code; this.headersSent = true; },
      end(payload) { resolve({ status, body: JSON.parse(payload) }); },
    });
  });
  const getState = async () => (await request('GET', '/api/state')).body;
  const { token } = await getState();
  const patchPrefs = input => request('PATCH', '/api/desktop-prefs', {
    'content-type': 'application/json', 'x-vigia-token': token,
  }, input);
  return { app, getState, patchPrefs };
}

async function configuredDirectory(t, { authenticated = false, products = [] } = {}) {
  const fixture = await temporaryDirectory(t);
  const { dataDirectory } = fixture;
  await registryWriter(dataDirectory)({ schemaVersion: 1, ownerUserId: user.id, products });
  if (authenticated) {
    await writeFile(join(dataDirectory, 'auth-session.json'), JSON.stringify({ user, sessionToken: 'test-session' }));
  }
  return fixture;
}

function mockVps(requests, responses = {}) {
  return async (url, { method }) => {
    const path = new URL(url).pathname;
    requests.push(`${method} ${path}`);
    if (path === '/api/me') return Response.json({ user });
    return Response.json(await responses[path] ?? {});
  };
}

test('desktop preferences use strict defaults and preserve concurrent partial updates', async t => {
  const { dataDirectory: dir } = await temporaryDirectory(t);
  assert.deepEqual(await loadDesktopPrefs(dir), defaults);
  assert.deepEqual(normalizeDesktopPrefs({
    launchAtLogin: 'true', startMinimized: 1, autoStartMonitoring: true, extra: true,
  }), { ...defaults, autoStartMonitoring: true });
  await writeFile(join(dir, 'desktop-prefs.json'), '{invalid');
  assert.deepEqual(await loadDesktopPrefs(dir), defaults);
  await Promise.all([
    saveDesktopPrefs(dir, { launchAtLogin: true }),
    saveDesktopPrefs(dir, { startMinimized: true }),
  ]);
  assert.deepEqual(await loadDesktopPrefs(dir), { ...defaults, launchAtLogin: true, startMinimized: true });
  assert.deepEqual(await saveDesktopPrefs(dir, { startMinimized: 'false', extra: true }), {
    ...defaults, launchAtLogin: true,
  });
});

test('desktop preference PATCH persists locally while monitoring and rolls back on callback failure', async t => {
  const fixture = await configuredDirectory(t, { authenticated: true, products: [product] });
  const { dataDirectory: dir } = fixture;
  const requests = [];
  const changes = [];
  const { app, getState, patchPrefs } = await openApplication(fixture, {
    vpsUrl: 'https://vigia.test',
    authFetch: mockVps(requests),
    onDesktopPrefsChange: async prefs => {
      assert.deepEqual(await loadDesktopPrefs(dir), prefs);
      if (prefs.autoStartMonitoring) throw new Error('Falha simulada');
      changes.push(prefs);
    },
  });
  const initial = await getState();
  assert.equal(initial.desktopMode, true);
  assert.deepEqual(initial.desktopPrefs, defaults);
  assert.equal(initial.auth.authenticated, true);
  // Keep the monitor active without starting browsers or polling real shops.
  app.service.shops.amazon.status = 'running';
  const expected = { ...defaults, launchAtLogin: true };
  const response = await patchPrefs({ launchAtLogin: true });
  assert.equal(response.status, 200);
  assert.deepEqual(response.body, { ok: true, desktopPrefs: expected });
  assert.deepEqual(changes, [expected]);
  assert.deepEqual(await loadDesktopPrefs(dir), expected);
  assert.deepEqual((await getState()).desktopPrefs, expected);
  const rejected = await patchPrefs({ autoStartMonitoring: true });
  assert.equal(rejected.status, 500);
  assert.deepEqual(await loadDesktopPrefs(dir), expected);
  assert.deepEqual(app.desktopPrefs, expected);
  assert.equal((await getState()).running, true);
  assert.ok(!requests.some(request => /^(POST|PATCH|PUT) \/api\/(user\/data|monitoring\/control)/.test(request)));
  const registry = JSON.parse(await readFile(join(dir, 'registry.json'), 'utf8'));
  for (const key of ['desktopPrefs', ...Object.keys(defaults)]) assert.ok(!Object.hasOwn(registry, key));
});

test('desktop preferences cannot be changed in browser mode', async t => {
  const fixture = await temporaryDirectory(t);
  const { getState, patchPrefs } = await openApplication(fixture, { desktopMode: false });
  assert.equal((await getState()).desktopMode, false);
  assert.equal((await patchPrefs({ startMinimized: true })).status, 404);
  assert.deepEqual(await loadDesktopPrefs(fixture.dataDirectory), defaults);
});

test('startup starts monitoring after session restore and product sync', async t => {
  const fixture = await configuredDirectory(t, { authenticated: true });
  await saveDesktopPrefs(fixture.dataDirectory, { autoStartMonitoring: true });
  const requests = [];
  const { app, getState } = await openApplication(fixture, {
    vpsUrl: 'https://vigia.test',
    authFetch: mockVps(requests, {
      '/api/user/data': { exists: true, products: [product] },
    }),
  });
  const start = t.mock.method(app.service, 'start');
  assert.equal((await getState()).products.length, 1);
  assert.equal(app.maybeAutoStartMonitoring(), true);
  assert.deepEqual(start.mock.calls[0].arguments, [{ pcId: app.pcId }]);
  assert.equal(app.maybeAutoStartMonitoring(), false);
  app.sseClient.onEvent('monitoring_schedule', { running: false, intervalSeconds: 30 });
  assert.equal(app.service.monitoringSchedule?.running, false);
  assert.equal(app.service.state().running, true);
  const stop = t.mock.method(app.service, 'stop');
  app.sseClient.onEvent('monitoring_schedule', { running: false, intervalSeconds: 30, updatedAt: '2026-12-04T12:00:00Z' });
  assert.equal(stop.mock.callCount(), 1);
  await stop.mock.calls[0].result;
  assert.equal(app.service.state().running, false);
  assert.ok(!requests.includes('POST /api/monitoring/control'));
});

test('startup skips monitoring when disabled, without a session or without products', async t => {
  for (const scenario of [
    { enabled: false, products: [product], vpsUrl: '' },
    { enabled: true, products: [product], vpsUrl: 'https://vigia.test' },
    { enabled: true, products: [], vpsUrl: '' },
  ]) {
    const fixture = await configuredDirectory(t, scenario);
    await saveDesktopPrefs(fixture.dataDirectory, { autoStartMonitoring: scenario.enabled });
    const { app } = await openApplication(fixture, { vpsUrl: scenario.vpsUrl, authFetch: mockVps([]) });
    assert.equal(app.maybeAutoStartMonitoring(), false);
    assert.equal(app.service.state().running, false);
  }
});

test('startup catches a monitor start failure with authentication disabled', async t => {
  const fixture = await configuredDirectory(t, { products: [product] });
  await saveDesktopPrefs(fixture.dataDirectory, { autoStartMonitoring: true });
  const { app } = await openApplication(fixture);
  const start = t.mock.method(app.service, 'start', () => { throw new Error('Falha simulada'); });
  t.mock.method(console, 'error', () => {});
  assert.equal(app.maybeAutoStartMonitoring(), false);
  assert.equal(start.mock.callCount(), 1);
  start.mock.restore();
  assert.equal(app.maybeAutoStartMonitoring(), true);
});
