import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { productInput } from '../server/model.mjs';
import { loadRegistry, registryWriter } from '../server/storage.mjs';
import { createApplication } from '../server.mjs';

const empty = { schemaVersion: 1, products: [] };
const registry = {
  ...empty,
  products: [productInput({ url: 'https://www.amazon.com.br/dp/B000000001' })],
};

async function withDirectory(run) {
  const directory = await mkdtemp(join(tmpdir(), 'vigia-registry-'));
  try {
    await run(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

for (const [name, invalid] of [
  ['zeroed', Buffer.alloc(128)],
  ['truncated', '{"schemaVersion":1,"products":['],
  ['invalid schema', '{"schemaVersion":2,"products":[]}'],
  ['invalid product', '{"schemaVersion":1,"products":[{}]}'],
]) {
  test(`registry restores its backup and quarantines a ${name} primary`, () => withDirectory(async directory => {
    const primary = join(directory, 'registry.json');
    const backup = join(directory, 'registry.bak.json');
    await writeFile(primary, invalid);
    await writeFile(backup, JSON.stringify(registry));

    assert.deepEqual(await loadRegistry(directory), registry);
    assert.deepEqual(JSON.parse(await readFile(primary, 'utf8')), registry);
    const quarantined = (await readdir(directory)).find(file => file.startsWith('registry.json.corrupted-'));
    assert.ok(quarantined);
    assert.deepEqual(await readFile(join(directory, quarantined)), Buffer.from(invalid));
  }));
}

test('registry starts empty with no usable copy and can save again', () => withDirectory(async directory => {
  await writeFile(join(directory, 'registry.json'), Buffer.alloc(128));
  await writeFile(join(directory, 'registry.bak.json'), '{}');
  assert.deepEqual(await loadRegistry(directory), empty);
  await registryWriter(directory)(registry);
  assert.deepEqual(await loadRegistry(directory), registry);
  assert.deepEqual(JSON.parse(await readFile(join(directory, 'registry.bak.json'), 'utf8')), registry);
}));

test('a damaged registry starts the panel and pulls VPS data before pushing pending changes', () => withDirectory(async directory => {
  const user = { id: 'owner', email: 'owner@example.test' };
  await writeFile(join(directory, 'auth-session.json'), JSON.stringify({
    sessionToken: 'test-token', user, pendingSync: true, lastVerifiedAt: new Date().toISOString(),
  }));
  await writeFile(join(directory, 'registry.json'), Buffer.alloc(128));
  const requests = [];
  const app = await createApplication({
    dataDirectory: directory,
    vpsUrl: 'https://vigia.example.test',
    heartbeatIntervalMs: 0,
    authFetch: async (url, { method = 'GET' } = {}) => {
      const { pathname } = new URL(url);
      requests.push(`${method} ${pathname}`);
      if (pathname === '/api/me') return Response.json({ user });
      if (pathname === '/api/user/data') {
        return Response.json({ exists: true, products: registry.products });
      }
      return Response.json({}, { status: 404 });
    },
  });
  try {
    assert.deepEqual(requests.filter(request => request.endsWith('/api/user/data')), ['GET /api/user/data']);
    assert.deepEqual(app.service.registry.products.map(product => product.id), registry.products.map(product => product.id));
    assert.equal(app.service.registry.needsRemoteRecovery, undefined);
  } finally {
    await app.close();
  }
}));

test('queued saves preserve the prior valid registry and exclude cleared account data', () => withDirectory(async directory => {
  const save = registryWriter(directory);
  const initial = { ...registry, ownerUserId: 'owner' };
  const updated = { ...initial, products: [{ ...initial.products[0], target: 50 }] };
  await Promise.all([save(initial), save(updated)]);
  const backup = join(directory, 'registry.bak.json');
  const readBackup = async () => JSON.parse(await readFile(backup, 'utf8'));
  assert.deepEqual(await readBackup(), initial);
  assert.deepEqual(await loadRegistry(directory), updated);
  await assert.rejects(save({ ...updated, products: null }), /Formato do cadastro/);
  assert.deepEqual(await readBackup(), initial);
  assert.deepEqual(await loadRegistry(directory), updated);
  await save(empty, { resetBackup: true });
  assert.deepEqual(await readBackup(), empty);
  assert.deepEqual(await loadRegistry(directory), empty);
}));
