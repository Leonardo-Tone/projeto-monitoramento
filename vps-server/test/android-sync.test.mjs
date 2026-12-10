import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createVpsServer, isValidLocalCallback } from '../server.mjs';
import { resolveNotificationLevel } from '../fcm.mjs';

async function startTestVps(options = {}) {
  const app = createVpsServer({
    dbPath: ':memory:',
    publicBaseUrl: 'https://vigia-test.ts.net',
    googleClientId: 'test-client-id',
    googleClientSecret: 'test-client-secret',
    adminEmails: ['admin@gmail.com'],
    rateLimit: { enabled: false },
    ...options,
  });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${app.server.address().port}`;
  return { app, baseUrl };
}

async function loginAs(baseUrl, { callback = 'http://127.0.0.1:4318/api/auth/callback', deviceLabel = 'PC-1', deviceType = 'desktop' } = {}) {
  const s = await fetch(`${baseUrl}/auth/google/start?callback=${encodeURIComponent(callback)}`, { redirect: 'manual' });
  assert.equal(s.status, 302);
  const state = new URL(s.headers.get('location')).searchParams.get('state');
  const cb = await fetch(`${baseUrl}/auth/google/callback?code=ok&state=${encodeURIComponent(state)}`, { redirect: 'manual' });
  assert.equal(cb.status, 302);
  const location = cb.headers.get('location');
  const authCode = new URL(location).searchParams.get('code');
  const ex = await fetch(`${baseUrl}/api/auth/exchange`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: authCode, deviceLabel, deviceType }),
  });
  assert.equal(ex.status, 200);
  return ex.json();
}

test('isValidLocalCallback accepts vigia://auth/callback deep link and rejects invalid schemes', () => {
  assert.equal(isValidLocalCallback('vigia://auth/callback'), true);
  assert.equal(isValidLocalCallback('vigia://auth/callback?local_state=xyz'), true);
  assert.equal(isValidLocalCallback('vigia://other/callback'), false);
  assert.equal(isValidLocalCallback('vigia://auth/other'), false);
  assert.equal(isValidLocalCallback('vigia://user:pass@auth/callback'), false);
  assert.equal(isValidLocalCallback('vigia://auth/callback#frag'), false);
  assert.equal(isValidLocalCallback('javascript:alert(1)'), false);
});

test('Android QR pairing flow: guard before pairing, user mismatch rejection, reuse rejection, and revocation', async () => {
  let profile = { googleSub: 'sub-1', email: 'admin@gmail.com', name: 'Admin', picture: '' };
  const { app, baseUrl } = await startTestVps({ oauthExchange: async () => profile });

  try {
    const pcSession = await loginAs(baseUrl, { deviceLabel: 'PC-Casa', deviceType: 'desktop' });
    const pcHeaders = { Authorization: `Bearer ${pcSession.sessionToken}`, 'Content-Type': 'application/json' };

    // Adiciona outro usuário autorizado para testar mismatch
    await fetch(`${baseUrl}/api/admin/allowlist`, {
      method: 'POST',
      headers: pcHeaders,
      body: JSON.stringify({ email: 'amigo@gmail.com', role: 'user' }),
    });

    // Android loga com deep link vigia://auth/callback
    const androidSession = await loginAs(baseUrl, {
      callback: 'vigia://auth/callback',
      deviceLabel: 'Pixel 9',
      deviceType: 'android',
    });
    assert.equal(androidSession.deviceType, 'android');
    assert.equal(androidSession.paired, false);
    const androidHeaders = { Authorization: `Bearer ${androidSession.sessionToken}`, 'Content-Type': 'application/json' };

    // Antes de parear, Android é bloqueado em rotas de dados/controle
    const blockedRes = await fetch(`${baseUrl}/api/user/data`, { headers: androidHeaders });
    assert.equal(blockedRes.status, 403);
    assert.equal((await blockedRes.json()).code, 'PAIRING_REQUIRED');

    // PC gera token QR
    const qrRes = await fetch(`${baseUrl}/api/devices/pairing-token`, {
      method: 'POST',
      headers: pcHeaders,
      body: JSON.stringify({ pcId: 'pc-casa-1' }),
    });
    assert.equal(qrRes.status, 200);
    const qrData = await qrRes.json();
    const parsedQr = JSON.parse(qrData.qrPayload);
    assert.equal(parsedQr.vpsUrl, 'https://vigia-test.ts.net');
    assert.equal(parsedQr.token, qrData.token);

    // Outro usuário tenta usar o QR do admin -> 403 USER_MISMATCH
    profile = { googleSub: 'sub-2', email: 'amigo@gmail.com', name: 'Amigo', picture: '' };
    const otherAndroid = await loginAs(baseUrl, { callback: 'vigia://auth/callback', deviceType: 'android' });
    const mismatchRes = await fetch(`${baseUrl}/api/devices/pair`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${otherAndroid.sessionToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: qrData.token, deviceName: 'Celular Amigo' }),
    });
    assert.equal(mismatchRes.status, 403);
    assert.equal((await mismatchRes.json()).code, 'USER_MISMATCH');

    // Admin pareia no Android com sucesso
    const pairRes = await fetch(`${baseUrl}/api/devices/pair`, {
      method: 'POST',
      headers: androidHeaders,
      body: JSON.stringify({ token: qrData.token, deviceName: 'Pixel 9', fcmToken: 'fcm-tok-1' }),
    });
    assert.equal(pairRes.status, 200);
    const paired = await pairRes.json();
    assert.equal(paired.paired, true);
    assert.ok(paired.device.deviceId);

    // Reuso do mesmo token QR falha
    const reuseRes = await fetch(`${baseUrl}/api/devices/pair`, {
      method: 'POST',
      headers: androidHeaders,
      body: JSON.stringify({ token: qrData.token }),
    });
    assert.equal(reuseRes.status, 400);
    assert.equal((await reuseRes.json()).code, 'TOKEN_USED');

    // Agora Android acessa /api/user/data normalmente
    const dataRes = await fetch(`${baseUrl}/api/user/data`, { headers: androidHeaders });
    assert.equal(dataRes.status, 200);

    // PC lista dispositivos pareados e revoga o celular
    const listRes = await fetch(`${baseUrl}/api/devices`, { headers: pcHeaders });
    const listData = await listRes.json();
    assert.equal(listData.devices.length, 1);
    assert.equal(listData.devices[0].deviceName, 'Pixel 9');
    assert.equal(listData.devices[0].hasFcmToken, true);

    const revokeRes = await fetch(`${baseUrl}/api/devices/${paired.device.deviceId}`, {
      method: 'DELETE',
      headers: pcHeaders,
    });
    assert.equal(revokeRes.status, 200);

    // Sessão do celular revogado é invalidada imediatamente (401)
    const afterRevoke = await fetch(`${baseUrl}/api/user/data`, { headers: androidHeaders });
    assert.equal(afterRevoke.status, 401);
  } finally {
    await app.close();
  }
});

test('Multi-PC monitoring control, interval bounds (admin unrestricted >=1s, user 15-120s), stagger offsets, optimistic concurrency, and SSE events', async () => {
  let profile = { googleSub: 'sub-multi', email: 'admin@gmail.com', name: 'Admin', picture: '' };
  const { app, baseUrl } = await startTestVps({
    oauthExchange: async () => profile,
  });

  try {
    const pc1 = await loginAs(baseUrl, { deviceLabel: 'PC-1', deviceType: 'desktop' });
    const pcHeaders = { Authorization: `Bearer ${pc1.sessionToken}`, 'Content-Type': 'application/json' };

    // Sem nenhum PC online, iniciar monitoramento deve ser bloqueado com 409 NO_ONLINE_PC
    const startWithoutPc = await fetch(`${baseUrl}/api/monitoring/control`, {
      method: 'POST',
      headers: pcHeaders,
      body: JSON.stringify({ action: 'start' }),
    });
    assert.equal(startWithoutPc.status, 409);
    assert.equal((await startWithoutPc.json()).code, 'NO_ONLINE_PC');

    // Conecta 3 PCs via heartbeat (com status somente-leitura de perfis)
    for (const [id, name] of [['pc-a', 'Desktop Sala'], ['pc-b', 'Notebook'], ['pc-c', 'Mini PC']]) {
      const hb = await fetch(`${baseUrl}/api/pcs/heartbeat`, {
        method: 'POST',
        headers: pcHeaders,
        body: JSON.stringify({
          pcId: id,
          name,
          appVersion: '0.12.0',
          profilesStatus: { amazonMonitor: 'ok', amazonPurchase: 'ok', mlMonitor: 'expired' },
        }),
      });
      assert.equal(hb.status, 200);
    }

    // Admin pode configurar 1 segundo, mas <1s é rejeitado
    const zeroSec = await fetch(`${baseUrl}/api/monitoring/control`, {
      method: 'POST',
      headers: pcHeaders,
      body: JSON.stringify({ action: 'start', intervalSeconds: 0 }),
    });
    assert.equal(zeroSec.status, 400);

    const adminOneSec = await fetch(`${baseUrl}/api/monitoring/control`, {
      method: 'POST',
      headers: pcHeaders,
      body: JSON.stringify({ action: 'start', intervalSeconds: 1 }),
    });
    assert.equal(adminOneSec.status, 200);
    assert.equal((await adminOneSec.json()).intervalSeconds, 1);

    // Usuário comum (role='user') continua restrito a 15-120s
    await fetch(`${baseUrl}/api/admin/allowlist`, {
      method: 'POST',
      headers: pcHeaders,
      body: JSON.stringify({ email: 'comum@gmail.com', role: 'user' }),
    });
    profile = { googleSub: 'sub-user', email: 'comum@gmail.com', name: 'Comum', picture: '' };
    const userPc = await loginAs(baseUrl, { deviceLabel: 'PC-Comum', deviceType: 'desktop' });
    const userHeaders = { Authorization: `Bearer ${userPc.sessionToken}`, 'Content-Type': 'application/json' };
    await fetch(`${baseUrl}/api/pcs/heartbeat`, {
      method: 'POST',
      headers: userHeaders,
      body: JSON.stringify({ pcId: 'pc-user', name: 'PC Comum', appVersion: '0.12.0' }),
    });

    const tooFast = await fetch(`${baseUrl}/api/monitoring/control`, {
      method: 'POST',
      headers: userHeaders,
      body: JSON.stringify({ action: 'start', intervalSeconds: 1 }),
    });
    assert.equal(tooFast.status, 400);

    const tooSlow = await fetch(`${baseUrl}/api/monitoring/control`, {
      method: 'POST',
      headers: userHeaders,
      body: JSON.stringify({ action: 'start', intervalSeconds: 180 }),
    });
    assert.equal(tooSlow.status, 400);

    // Abre stream SSE para verificar eventos em tempo real
    const sseController = new AbortController();
    const sseRes = await fetch(`${baseUrl}/api/events/stream?pcId=pc-a`, {
      headers: { Authorization: `Bearer ${pc1.sessionToken}` },
      signal: sseController.signal,
    });
    assert.equal(sseRes.status, 200);
    const reader = sseRes.body.getReader();
    const decoder = new TextDecoder();
    let sseBuffer = '';

    const readUntil = async (needle) => {
      const deadline = Date.now() + 3000;
      while (!sseBuffer.includes(needle) && Date.now() < deadline) {
        const { value, done } = await reader.read();
        if (done) break;
        sseBuffer += decoder.decode(value, { stream: true });
      }
      assert.ok(sseBuffer.includes(needle), `Esperava encontrar "${needle}" no stream SSE`);
    };

    await readUntil('event: connected');

    // Inicia monitoramento com 30s -> 3 PCs recebem offsets 0ms, 10000ms, 20000ms (efetivo 10s)
    const startMon = await fetch(`${baseUrl}/api/monitoring/control`, {
      method: 'POST',
      headers: pcHeaders,
      body: JSON.stringify({ action: 'start', intervalSeconds: 30 }),
    });
    assert.equal(startMon.status, 200);
    const schedule = await startMon.json();
    assert.equal(schedule.running, true);
    assert.equal(schedule.intervalSeconds, 30);
    assert.equal(schedule.activePcCount, 3);
    assert.equal(schedule.effectiveIntervalMs, 10_000);
    assert.deepEqual(schedule.slots.map(s => s.offsetMs), [0, 10_000, 20_000]);

    await readUntil('event: monitoring_schedule');

    // Concorrência otimista em PUT /api/user/data
    const put1 = await fetch(`${baseUrl}/api/user/data`, {
      method: 'PUT',
      headers: pcHeaders,
      body: JSON.stringify({ products: [{ id: 'p1', name: 'SSD 1TB' }], settings: {}, baseVersion: 0 }),
    });
    assert.equal(put1.status, 200);
    assert.equal((await put1.json()).version, 1);
    await readUntil('event: config_updated');

    const stalePut = await fetch(`${baseUrl}/api/user/data`, {
      method: 'PUT',
      headers: pcHeaders,
      body: JSON.stringify({ products: [], settings: {}, baseVersion: 0 }),
    });
    assert.equal(stalePut.status, 409);
    assert.equal((await stalePut.json()).code, 'VERSION_CONFLICT');

    // Delta de telemetria
    const deltaRes = await fetch(`${baseUrl}/api/runtime/deltas`, {
      method: 'PATCH',
      headers: pcHeaders,
      body: JSON.stringify({
        pcId: 'pc-a',
        deltas: [{ productId: 'p1', price: 299.9, available: true, eligible: true, seller: 'Amazon' }],
      }),
    });
    assert.equal(deltaRes.status, 200);
    await readUntil('event: runtime_updated');

    // Runtime state consolidado
    const runtimeRes = await fetch(`${baseUrl}/api/runtime/state`, { headers: pcHeaders });
    const runtime = await runtimeRes.json();
    assert.equal(runtime.runtime.length, 1);
    assert.equal(runtime.runtime[0].price, 299.9);
    assert.equal(runtime.pcs.length, 3);

    sseController.abort();
  } finally {
    await app.close();
  }
});

test('Atomic multi-PC purchase claim prevents duplicate purchase and dispatches FCM push with resolved level & deduplication', async () => {
  const sentPushes = [];
  const mockFcm = {
    enabled: true,
    async sendToTokens(tokens, data) {
      sentPushes.push({ tokens, data });
      return { skipped: false, sent: tokens.length, failed: 0, invalidTokens: tokens.filter(t => t === 'stale-token') };
    },
  };

  const { app, baseUrl } = await startTestVps({
    oauthExchange: async () => ({ googleSub: 'sub-buy', email: 'admin@gmail.com', name: 'Admin', picture: '' }),
    fcmClient: mockFcm,
  });

  try {
    const pc = await loginAs(baseUrl, { deviceLabel: 'PC-1', deviceType: 'desktop' });
    const pcHeaders = { Authorization: `Bearer ${pc.sessionToken}`, 'Content-Type': 'application/json' };

    // Salva produto com override de notificação e configuração global
    await fetch(`${baseUrl}/api/user/data`, {
      method: 'PUT',
      headers: pcHeaders,
      body: JSON.stringify({
        products: [
          { id: 'prod-1', name: 'Placa de Vídeo', url: 'https://www.amazon.com.br/dp/B000000001', notificationLevel: 'strong' },
          { id: 'prod-2', name: 'Mouse', url: 'https://www.amazon.com.br/dp/B000000002', notificationLevel: 'inherit' },
        ],
        settings: { notifications: { levels: { DISPONIBILIDADE_CONFIRMADA: 'persistent', PIX_GERADO: 'extreme' } } },
      }),
    });

    // Pareia 2 celulares (1 com token inválido para testar limpeza automática)
    for (const [name, fcmToken] of [['Phone 1', 'valid-token'], ['Phone 2', 'stale-token']]) {
      const qr = await (await fetch(`${baseUrl}/api/devices/pairing-token`, {
        method: 'POST', headers: pcHeaders, body: JSON.stringify({ pcId: 'pc-1' }),
      })).json();
      const mob = await loginAs(baseUrl, { callback: 'vigia://auth/callback', deviceType: 'android' });
      await fetch(`${baseUrl}/api/devices/pair`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${mob.sessionToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: qr.token, deviceName: name, fcmToken }),
      });
    }

    // PC-1 e PC-2 disputam claim do mesmo produto
    const claim1Res = await fetch(`${baseUrl}/api/purchases/claim`, {
      method: 'POST',
      headers: pcHeaders,
      body: JSON.stringify({ productId: 'prod-1', pcId: 'pc-1' }),
    });
    assert.equal(claim1Res.status, 200);
    const claim1 = await claim1Res.json();
    assert.equal(claim1.granted, true);

    const claim2Res = await fetch(`${baseUrl}/api/purchases/claim`, {
      method: 'POST',
      headers: pcHeaders,
      body: JSON.stringify({ productId: 'prod-1', pcId: 'pc-2' }),
    });
    assert.equal(claim2Res.status, 409);
    const claim2 = await claim2Res.json();
    assert.equal(claim2.granted, false);
    assert.equal(claim2.reason, 'in_progress');
    assert.equal(claim2.ownerPcId, 'pc-1');

    // PC-1 finaliza com PIX gerado -> dispara push FCM e coloca em cooldown
    const completeRes = await fetch(`${baseUrl}/api/purchases/claim/${claim1.claimId}/complete`, {
      method: 'POST',
      headers: pcHeaders,
      body: JSON.stringify({
        pcId: 'pc-1',
        status: 'pix_pending',
        details: { pixCode: '000201PIXTESTE', total: 1999.9 },
      }),
    });
    assert.equal(completeRes.status, 200);
    assert.equal(sentPushes.length, 1);
    assert.equal(sentPushes[0].data.eventType, 'PIX_GERADO');
    // Override do produto ('strong') prevalece sobre global ('extreme')
    assert.equal(sentPushes[0].data.level, 'strong');
    assert.equal(sentPushes[0].data.pixCode, '000201PIXTESTE');

    // Token inválido 'stale-token' foi limpo automaticamente após o primeiro envio
    assert.deepEqual(app.db.listActiveFcmTokens(pc.user.id), ['valid-token']);

    // PC-2 tenta comprar novamente durante cooldown -> 409 cooldown
    const claimCooldown = await fetch(`${baseUrl}/api/purchases/claim`, {
      method: 'POST',
      headers: pcHeaders,
      body: JSON.stringify({ productId: 'prod-1', pcId: 'pc-2' }),
    });
    assert.equal(claimCooldown.status, 409);
    assert.equal((await claimCooldown.json()).reason, 'cooldown');

    // Emissão de alerta com deduplicação (PC-1 e PC-2 reportam o mesmo evento -> só 1 push!)
    const emit1 = await fetch(`${baseUrl}/api/notifications/emit`, {
      method: 'POST',
      headers: pcHeaders,
      body: JSON.stringify({
        productId: 'prod-2',
        eventType: 'DISPONIBILIDADE_CONFIRMADA',
        dedupeKey: 'avail:prod-2:120',
        title: 'Mouse disponível',
      }),
    });
    assert.equal((await emit1.json()).deduplicated, false);
    assert.equal(sentPushes.length, 2);
    assert.equal(sentPushes[1].data.level, 'persistent');

    const emit2 = await fetch(`${baseUrl}/api/notifications/emit`, {
      method: 'POST',
      headers: pcHeaders,
      body: JSON.stringify({
        productId: 'prod-2',
        eventType: 'DISPONIBILIDADE_CONFIRMADA',
        dedupeKey: 'avail:prod-2:120',
        title: 'Mouse disponível',
      }),
    });
    assert.equal((await emit2.json()).deduplicated, true);
    assert.equal(sentPushes.length, 2);
  } finally {
    await app.close();
  }
});

test('resolveNotificationLevel respects explicit > product override > global setting > default', () => {
  assert.equal(resolveNotificationLevel({ eventType: 'ALVO_ATINGIDO' }), 'extreme');
  assert.equal(resolveNotificationLevel({
    eventType: 'ALVO_ATINGIDO',
    settings: { notifications: { levels: { ALVO_ATINGIDO: 'normal' } } },
  }), 'normal');
  assert.equal(resolveNotificationLevel({
    eventType: 'ALVO_ATINGIDO',
    settings: { notifications: { levels: { ALVO_ATINGIDO: 'normal' } } },
    product: { notificationLevel: 'strong' },
  }), 'strong');
  assert.equal(resolveNotificationLevel({
    eventType: 'ALVO_ATINGIDO',
    product: { notificationLevel: 'strong' },
    explicitLevel: 'persistent',
  }), 'persistent');
});

test('serves Android APK update manifest (latest-android.json) and .apk binary', async () => {
  const relDir = await mkdtemp(join(tmpdir(), 'vigia-vps-apk-'));
  const apkName = 'vigia-android-0.1.0.apk';
  const apkBytes = Buffer.from('PK-TEST-APK-PAYLOAD');
  await writeFile(join(relDir, apkName), apkBytes);
  await writeFile(join(relDir, 'latest-android.json'), JSON.stringify({
    version: '0.1.0',
    filename: apkName,
    sha256: 'abc123',
    notes: 'Primeira versão Android',
  }));

  const { app, baseUrl } = await startTestVps({
    releasesDir: relDir,
    oauthExchange: async () => ({ googleSub: 'sub-apk', email: 'admin@gmail.com', name: 'Admin', picture: '' }),
  });

  try {
    const mob = await loginAs(baseUrl, { callback: 'vigia://auth/callback', deviceType: 'android' });
    const headers = { Authorization: `Bearer ${mob.sessionToken}` };

    const latestRes = await fetch(`${baseUrl}/api/updates/latest?platform=android`, { headers });
    assert.equal(latestRes.status, 200);
    const manifest = await latestRes.json();
    assert.equal(manifest.available, true);
    assert.equal(manifest.platform, 'android');
    assert.equal(manifest.filename, apkName);

    const dlRes = await fetch(`${baseUrl}/api/updates/download/${apkName}`, { headers });
    assert.equal(dlRes.status, 200);
    assert.equal(dlRes.headers.get('content-type'), 'application/vnd.android.package-archive');
    assert.deepEqual(Buffer.from(await dlRes.arrayBuffer()), apkBytes);
  } finally {
    await app.close();
    await rm(relDir, { recursive: true, force: true });
  }
});

test('Security hardening: blocks deviceType spoofing, closes SSE on device revoke, blocks cross-device revoke and missing pcId on claim complete', async () => {
  const { app, baseUrl } = await startTestVps({
    oauthExchange: async () => ({ googleSub: 'sub-sec', email: 'admin@gmail.com', name: 'Admin', picture: '' }),
  });

  try {
    // 1. Tenta burlar deviceType enviando "desktop" para um authCode emitido via vigia://auth/callback
    const spoofed = await loginAs(baseUrl, {
      callback: 'vigia://auth/callback',
      deviceLabel: 'Spoofed Android',
      deviceType: 'desktop',
    });
    assert.equal(spoofed.deviceType, 'android');
    assert.equal(spoofed.paired, false);
    const blocked = await fetch(`${baseUrl}/api/user/data`, {
      headers: { Authorization: `Bearer ${spoofed.sessionToken}` },
    });
    assert.equal(blocked.status, 403);
    assert.equal((await blocked.json()).code, 'PAIRING_REQUIRED');

    // 2. Pareia 2 celulares e abre SSE no celular 1
    const pc = await loginAs(baseUrl, { deviceLabel: 'PC-Sec', deviceType: 'desktop' });
    const pcHeaders = { Authorization: `Bearer ${pc.sessionToken}`, 'Content-Type': 'application/json' };

    const pairPhone = async (label) => {
      const qr = await (await fetch(`${baseUrl}/api/devices/pairing-token`, {
        method: 'POST', headers: pcHeaders, body: JSON.stringify({ pcId: 'pc-sec' }),
      })).json();
      const mob = await loginAs(baseUrl, { callback: 'vigia://auth/callback', deviceLabel: label, deviceType: 'android' });
      const paired = await (await fetch(`${baseUrl}/api/devices/pair`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${mob.sessionToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: qr.token, deviceName: label }),
      })).json();
      return { token: mob.sessionToken, deviceId: paired.device.deviceId };
    };

    const phone1 = await pairPhone('Phone 1');
    const phone2 = await pairPhone('Phone 2');

    // Celular 1 tenta revogar Celular 2 -> 403
    const crossRevoke = await fetch(`${baseUrl}/api/devices/${phone2.deviceId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${phone1.token}` },
    });
    assert.equal(crossRevoke.status, 403);

    // Abre SSE no celular 1 e revoga celular 1 pelo PC -> stream SSE deve encerrar imediatamente
    const sseRes = await fetch(`${baseUrl}/api/events/stream`, {
      headers: { Authorization: `Bearer ${phone1.token}` },
    });
    assert.equal(sseRes.status, 200);
    const reader = sseRes.body.getReader();
    const firstChunk = await reader.read();
    assert.equal(firstChunk.done, false);

    const revRes = await fetch(`${baseUrl}/api/devices/${phone1.deviceId}`, {
      method: 'DELETE',
      headers: pcHeaders,
    });
    assert.equal(revRes.status, 200);

    const nextChunk = await Promise.race([
      reader.read(),
      new Promise((_, reject) => setTimeout(() => reject(new Error('SSE não foi encerrado após revogação')), 2000)),
    ]);
    assert.equal(nextChunk.done, true);

    // 3. completePurchaseClaim sem pcId é rejeitado com 403
    const claim = await (await fetch(`${baseUrl}/api/purchases/claim`, {
      method: 'POST',
      headers: pcHeaders,
      body: JSON.stringify({ productId: 'p-sec', pcId: 'pc-owner' }),
    })).json();
    assert.equal(claim.granted, true);

    const noPcId = await fetch(`${baseUrl}/api/purchases/claim/${claim.claimId}/complete`, {
      method: 'POST',
      headers: pcHeaders,
      body: JSON.stringify({ status: 'failed' }),
    });
    assert.equal(noPcId.status, 403);
  } finally {
    await app.close();
  }
});

test('Global availability history (with 3-min multi-PC dedupe) and purchase orders sync strictly on event', async () => {
  const { app, baseUrl } = await startTestVps({
    oauthExchange: async () => ({ googleSub: 'sub-hist', email: 'admin@gmail.com', name: 'Admin', picture: '' }),
  });

  try {
    const pc = await loginAs(baseUrl, { deviceLabel: 'PC-Hist', deviceType: 'desktop' });
    const pcHeaders = { Authorization: `Bearer ${pc.sessionToken}`, 'Content-Type': 'application/json' };

    const qr = await (await fetch(`${baseUrl}/api/devices/pairing-token`, {
      method: 'POST', headers: pcHeaders, body: JSON.stringify({ pcId: 'pc-1' }),
    })).json();
    const mob = await loginAs(baseUrl, { callback: 'vigia://auth/callback', deviceLabel: 'Pixel', deviceType: 'android' });
    await fetch(`${baseUrl}/api/devices/pair`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${mob.sessionToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: qr.token, deviceName: 'Pixel' }),
    });
    const androidHeaders = { Authorization: `Bearer ${mob.sessionToken}` };

    // PC-1 sincroniza entrada de disponibilidade + ordem de compra
    const sync1 = await (await fetch(`${baseUrl}/api/history/sync`, {
      method: 'POST',
      headers: pcHeaders,
      body: JSON.stringify({
        pcId: 'pc-1',
        availabilityEntries: [{
          id: 'ah-1',
          at: '2026-12-02T12:00:00.000Z',
          productId: 'prod-1',
          productName: 'Placa de Vídeo RTX',
          store: 'amazon',
          url: 'https://www.amazon.com.br/dp/B0000001',
          price: 2499.9,
          freight: 0,
          seller: 'Amazon.com.br',
          delivery: 'Amazon',
          product: { maxPrice: 2600, maxFreight: 0 },
        }],
        purchaseOrders: [{
          id: 'po-1',
          store: 'amazon',
          status: 'awaiting_pix_payment',
          paymentMethod: 'pix',
          pixCode: '00020126580014br.gov.bcb.pix',
          totalPriceCents: 249990,
          totalQuantity: 1,
          items: [{ id: 'prod-1', name: 'Placa de Vídeo RTX', quantity: 1, unitPriceCents: 249990 }],
          createdAt: '2026-12-02T12:00:05.000Z',
          updatedAt: '2026-12-02T12:00:05.000Z',
        }],
      }),
    })).json();
    assert.equal(sync1.ok, true);
    assert.equal(sync1.syncedAvailability, 1);
    assert.equal(sync1.syncedOrders, 1);

    // PC-2 detecta a mesma disponibilidade 45s depois com outro ID -> deduplicado pela janela de 3 min!
    const sync2 = await (await fetch(`${baseUrl}/api/history/sync`, {
      method: 'POST',
      headers: pcHeaders,
      body: JSON.stringify({
        pcId: 'pc-2',
        availabilityEntries: [{
          id: 'ah-2-dup',
          at: '2026-12-02T12:00:45.000Z',
          productId: 'prod-1',
          productName: 'Placa de Vídeo RTX',
          store: 'amazon',
          price: 2499.9,
        }],
      }),
    })).json();
    assert.equal(sync2.syncedAvailability, 0);

    // Android lê histórico global e filtrado por produto + ordens em /api/runtime/state
    const histRes = await (await fetch(`${baseUrl}/api/availability-history?productId=prod-1`, { headers: androidHeaders })).json();
    assert.equal(histRes.entries.length, 1);
    assert.equal(histRes.entries[0].id, 'ah-1');
    assert.equal(histRes.entries[0].seller, 'Amazon.com.br');

    const rtRes = await (await fetch(`${baseUrl}/api/runtime/state`, { headers: androidHeaders })).json();
    assert.equal(rtRes.purchaseOrders.length, 1);
    assert.equal(rtRes.purchaseOrders[0].id, 'po-1');
    assert.equal(rtRes.purchaseOrders[0].pixCode, '00020126580014br.gov.bcb.pix');
  } finally {
    await app.close();
  }
});

test('Admin-only release channel (latest-admin.json / latest-android-admin.json) hides and blocks beta downloads from non-admin users', async () => {
  const releasesDir = await mkdtemp(join(tmpdir(), 'vigia-admin-rel-'));
  let profile = { googleSub: 'sub-admin-rel', email: 'admin@gmail.com', name: 'Admin', picture: '' };
  const { app, baseUrl } = await startTestVps({
    releasesDir,
    oauthExchange: async () => profile,
  });

  try {
    await writeFile(join(releasesDir, 'Vigia-Setup-0.15.0.exe'), Buffer.from('stable-exe'));
    await writeFile(join(releasesDir, 'Vigia-Setup-0.16.0.exe'), Buffer.from('admin-beta-exe'));
    await writeFile(join(releasesDir, 'Vigia-Android-0.2.0.apk'), Buffer.from('admin-beta-apk'));

    await writeFile(join(releasesDir, 'latest.json'), JSON.stringify({
      version: '0.15.0',
      filename: 'Vigia-Setup-0.15.0.exe',
      format: 'exe',
      sha256: 'stable-sha',
    }));
    await writeFile(join(releasesDir, 'latest-admin.json'), JSON.stringify({
      version: '0.16.0',
      filename: 'Vigia-Setup-0.16.0.exe',
      format: 'exe',
      sha256: 'beta-sha',
    }));
    await writeFile(join(releasesDir, 'latest-android-admin.json'), JSON.stringify({
      version: '0.2.0',
      filename: 'Vigia-Android-0.2.0.apk',
      format: 'apk',
      sha256: 'apk-sha',
    }));

    const admin = await loginAs(baseUrl, { deviceLabel: 'Admin-PC', deviceType: 'desktop' });
    const adminHeaders = { Authorization: `Bearer ${admin.sessionToken}`, 'Content-Type': 'application/json' };

    // Adiciona usuário comum na allowlist
    await fetch(`${baseUrl}/api/admin/allowlist`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ email: 'regular@gmail.com', role: 'user' }),
    });
    profile = { googleSub: 'sub-regular', email: 'regular@gmail.com', name: 'Regular', picture: '' };
    const regular = await loginAs(baseUrl, { deviceLabel: 'User-PC', deviceType: 'desktop' });
    const regularHeaders = { Authorization: `Bearer ${regular.sessionToken}` };

    // Admin enxerga 0.16.0 desktop e 0.2.0 android (channel: admin) e baixa ambos
    const adminDesk = await (await fetch(`${baseUrl}/api/updates/latest`, { headers: adminHeaders })).json();
    assert.equal(adminDesk.version, '0.16.0');
    assert.equal(adminDesk.channel, 'admin');
    const adminAnd = await (await fetch(`${baseUrl}/api/updates/latest?platform=android`, { headers: adminHeaders })).json();
    assert.equal(adminAnd.available, true);
    assert.equal(adminAnd.version, '0.2.0');
    assert.equal(adminAnd.channel, 'admin');
    const adminDl = await fetch(`${baseUrl}/api/updates/download/Vigia-Setup-0.16.0.exe`, { headers: adminHeaders });
    assert.equal(adminDl.status, 200);

    // Usuário comum só enxerga 0.15.0 desktop, não enxerga Android e leva 403 ao tentar baixar o pacote admin
    const userDesk = await (await fetch(`${baseUrl}/api/updates/latest`, { headers: regularHeaders })).json();
    assert.equal(userDesk.version, '0.15.0');
    assert.equal(userDesk.channel, 'stable');
    const userAnd = await (await fetch(`${baseUrl}/api/updates/latest?platform=android`, { headers: regularHeaders })).json();
    assert.equal(userAnd.available, false);
    const blockedExe = await fetch(`${baseUrl}/api/updates/download/Vigia-Setup-0.16.0.exe`, { headers: regularHeaders });
    assert.equal(blockedExe.status, 403);
    const blockedApk = await fetch(`${baseUrl}/api/updates/download/Vigia-Android-0.2.0.apk`, { headers: regularHeaders });
    assert.equal(blockedApk.status, 403);
    const allowedStable = await fetch(`${baseUrl}/api/updates/download/Vigia-Setup-0.15.0.exe`, { headers: regularHeaders });
    assert.equal(allowedStable.status, 200);
  } finally {
    await app.close();
    await rm(releasesDir, { recursive: true, force: true });
  }
});

test('Regression F-03: Client<->VPS PKCE S256 blocks stolen auth codes without matching verifier', async () => {
  const { createHash, randomBytes } = await import('node:crypto');
  const { app, baseUrl } = await startTestVps({
    oauthExchange: async () => ({ googleSub: 'sub-pkce', email: 'admin@gmail.com', name: 'Admin', picture: '' }),
  });
  try {
    // Desafio malformado retorna 400
    const badStart = await fetch(
      `${baseUrl}/auth/google/start?callback=${encodeURIComponent('vigia://auth/callback?local_state=s1')}&client_challenge=short&client_challenge_method=S256`,
      { redirect: 'manual' },
    );
    assert.equal(badStart.status, 400);

    // Fluxo com PKCE válido -> troca com verifier errado falha (401)
    const verifier1 = randomBytes(32).toString('base64url');
    const challenge1 = createHash('sha256').update(verifier1).digest('base64url');
    const start1 = await fetch(
      `${baseUrl}/auth/google/start?callback=${encodeURIComponent('vigia://auth/callback?local_state=s2')}&client_challenge=${encodeURIComponent(challenge1)}&client_challenge_method=S256`,
      { redirect: 'manual' },
    );
    assert.equal(start1.status, 302);
    const state1 = new URL(start1.headers.get('location')).searchParams.get('state');
    const cb1 = await fetch(`${baseUrl}/auth/google/callback?code=g1&state=${encodeURIComponent(state1)}`, { redirect: 'manual' });
    assert.equal(cb1.status, 302);
    const stolenCode = new URL(cb1.headers.get('location')).searchParams.get('code');

    const badExchange = await fetch(`${baseUrl}/api/auth/exchange`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: stolenCode, clientVerifier: randomBytes(32).toString('base64url') }),
    });
    assert.equal(badExchange.status, 401);

    // Fluxo com PKCE válido -> troca com verifier correto funciona (200)
    const verifier2 = randomBytes(32).toString('base64url');
    const challenge2 = createHash('sha256').update(verifier2).digest('base64url');
    const start2 = await fetch(
      `${baseUrl}/auth/google/start?callback=${encodeURIComponent('vigia://auth/callback?local_state=s3')}&client_challenge=${encodeURIComponent(challenge2)}&client_challenge_method=S256`,
      { redirect: 'manual' },
    );
    const state2 = new URL(start2.headers.get('location')).searchParams.get('state');
    const cb2 = await fetch(`${baseUrl}/auth/google/callback?code=g2&state=${encodeURIComponent(state2)}`, { redirect: 'manual' });
    const validCode = new URL(cb2.headers.get('location')).searchParams.get('code');

    const okExchange = await fetch(`${baseUrl}/api/auth/exchange`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: validCode, clientVerifier: verifier2 }),
    });
    assert.equal(okExchange.status, 200);
    const okData = await okExchange.json();
    assert.equal(okData.deviceType, 'android');
    assert.ok(okData.sessionToken);
  } finally {
    await app.close();
  }
});

test('Regression F-05/F-06/F-09/F-12: store product limits, interval settings sync, stale running reconcile, and 7-day PC retention', async () => {
  const { app, baseUrl } = await startTestVps({
    oauthExchange: async () => ({ googleSub: 'sub-reg', email: 'admin@gmail.com', name: 'Admin', picture: '' }),
  });
  try {
    const pcAuth = await loginAs(baseUrl, { callback: 'http://127.0.0.1:45123/api/auth/callback', deviceLabel: 'PC-Principal' });
    const pcHeaders = { Authorization: `Bearer ${pcAuth.sessionToken}`, 'Content-Type': 'application/json' };
    const me = await (await fetch(`${baseUrl}/api/me`, { headers: pcHeaders })).json();

    // F-05: 11 produtos na mesma loja -> 400
    const elevenAmazon = Array.from({ length: 11 }, (_, i) => ({
      id: `amz-${i}`,
      store: 'amazon',
      url: `https://www.amazon.com.br/dp/B0000000${String(i).padStart(2, '0')}`,
    }));
    const overLimit = await fetch(`${baseUrl}/api/user/data`, {
      method: 'PUT',
      headers: pcHeaders,
      body: JSON.stringify({ products: elevenAmazon, settings: {} }),
    });
    assert.equal(overLimit.status, 400);

    // F-05: ASIN duplicado na mesma loja -> 400
    const dupAmazon = [
      { id: 'amz-a', store: 'amazon', url: 'https://www.amazon.com.br/dp/B0H77XCW4M' },
      { id: 'amz-b', store: 'amazon', url: 'https://www.amazon.com.br/dp/B0H77XCW4M?ref=test' },
    ];
    const dupRes = await fetch(`${baseUrl}/api/user/data`, {
      method: 'PUT',
      headers: pcHeaders,
      body: JSON.stringify({ products: dupAmazon, settings: {} }),
    });
    assert.equal(dupRes.status, 400);

    // Salva 1 produto válido para testar F-09
    const okSave = await fetch(`${baseUrl}/api/user/data`, {
      method: 'PUT',
      headers: pcHeaders,
      body: JSON.stringify({ products: [dupAmazon[0]], settings: { monitoring: { intervalSeconds: 30 } } }),
    });
    assert.equal(okSave.status, 200);

    // Heartbeat de dois PCs com mesmo nome; PC-2 fica offline 5 minutos -> F-12 garante que não é apagado (< 7 dias)
    await fetch(`${baseUrl}/api/pcs/heartbeat`, {
      method: 'POST',
      headers: pcHeaders,
      body: JSON.stringify({ pcId: 'pc-same-1', name: 'DESKTOP-IGUAL', monitoringRunning: false }),
    });
    await fetch(`${baseUrl}/api/pcs/heartbeat`, {
      method: 'POST',
      headers: pcHeaders,
      body: JSON.stringify({ pcId: 'pc-same-2', name: 'DESKTOP-IGUAL', monitoringRunning: false }),
    });
    const fiveMinAgo = new Date(Date.now() - 5 * 60 * 1000).toISOString();
    app.db.raw.prepare('UPDATE pc_devices SET last_seen_at = ? WHERE pc_id = ?').run(fiveMinAgo, 'pc-same-2');
    await fetch(`${baseUrl}/api/pcs/heartbeat`, {
      method: 'POST',
      headers: pcHeaders,
      body: JSON.stringify({ pcId: 'pc-same-1', name: 'DESKTOP-IGUAL', monitoringRunning: false }),
    });
    const pcsList = app.db.listPcs(me.user.id);
    assert.equal(pcsList.length, 2, 'PC offline há 5 minutos não deve ser apagado');

    // F-09: alterar intervalo em /api/monitoring/control sincroniza settings.monitoring.intervalSeconds em user_data
    const ctrlRes = await fetch(`${baseUrl}/api/monitoring/control`, {
      method: 'POST',
      headers: pcHeaders,
      body: JSON.stringify({ action: 'start', intervalSeconds: 45 }),
    });
    assert.equal(ctrlRes.status, 200);
    const userDataAfter = await (await fetch(`${baseUrl}/api/user/data`, { headers: pcHeaders })).json();
    assert.equal(userDataAfter.settings.monitoring.intervalSeconds, 45);

    // F-06: simula epochMs antigo (> 20s) e PC online reportando monitoringRunning: false com erro nas lojas -> reconcilia running=false
    app.db.raw.prepare('UPDATE monitoring_state SET epoch_ms = ? WHERE user_id = ?').run(Date.now() - 30_000, me.user.id);
    const hbCrash = await fetch(`${baseUrl}/api/pcs/heartbeat`, {
      method: 'POST',
      headers: pcHeaders,
      body: JSON.stringify({
        pcId: 'pc-same-1',
        name: 'DESKTOP-IGUAL',
        monitoringRunning: false,
        shopsStatus: { amazon: { status: 'error', message: 'Login expirado' }, ml: { status: 'stopped', message: 'Parado' } },
      }),
    });
    assert.equal(hbCrash.status, 200);
    const hbData = await hbCrash.json();
    assert.equal(hbData.schedule.running, false);
    const pc1 = hbData.pcs.find(p => p.pcId === 'pc-same-1');
    assert.equal(pc1.shopsStatus.amazon.status, 'error');
  } finally {
    await app.close();
  }
});

test('POST/DELETE /api/notifications/test schedules targeted FCM push, supports cancellation, and falls back when FCM disabled', async () => {
  const sentPushes = [];
  const fakeFcm = {
    enabled: true,
    async sendToTokens(tokens, payload) {
      sentPushes.push({ tokens, payload });
      return { sent: tokens.length, failed: 0, invalidTokens: [] };
    },
  };
  const { app, baseUrl } = await startTestVps({
    fcmClient: fakeFcm,
    oauthExchange: async () => ({ googleSub: 'sub-ntest', email: 'admin@gmail.com', name: 'Admin', picture: '' }),
  });
  try {
    const pcAuth = await loginAs(baseUrl, { callback: 'http://127.0.0.1:45124/api/auth/callback', deviceLabel: 'PC-1' });
    const pcHeaders = { Authorization: `Bearer ${pcAuth.sessionToken}`, 'Content-Type': 'application/json' };

    // Pareia 2 celulares na mesma conta para garantir envio apenas ao aparelho solicitante
    const pairPhone = async (label, fcmToken) => {
      const qr = await (await fetch(`${baseUrl}/api/devices/pairing-token`, {
        method: 'POST',
        headers: pcHeaders,
        body: JSON.stringify({ pcId: 'pc-ntest' }),
      })).json();
      const mob = await loginAs(baseUrl, { callback: 'vigia://auth/callback?local_state=x', deviceLabel: label, deviceType: 'android' });
      const mobHeaders = { Authorization: `Bearer ${mob.sessionToken}`, 'Content-Type': 'application/json' };
      const pair = await fetch(`${baseUrl}/api/devices/pair`, {
        method: 'POST',
        headers: mobHeaders,
        body: JSON.stringify({ token: qr.token, deviceName: label, fcmToken }),
      });
      assert.equal(pair.status, 200);
      return mobHeaders;
    };

    const phone1Headers = await pairPhone('Phone-1', 'fcm-token-phone-1');
    await pairPhone('Phone-2', 'fcm-token-phone-2');

    // Valida nível e atraso inválidos
    const badLevel = await fetch(`${baseUrl}/api/notifications/test`, {
      method: 'POST',
      headers: phone1Headers,
      body: JSON.stringify({ level: 'invalid', delaySeconds: 5 }),
    });
    assert.equal(badLevel.status, 400);

    const badDelay = await fetch(`${baseUrl}/api/notifications/test`, {
      method: 'POST',
      headers: phone1Headers,
      body: JSON.stringify({ level: 'strong', delaySeconds: 60 }),
    });
    assert.equal(badDelay.status, 400);

    // Agenda e cancela antes de disparar
    const schedCancel = await fetch(`${baseUrl}/api/notifications/test`, {
      method: 'POST',
      headers: phone1Headers,
      body: JSON.stringify({ level: 'extreme', delaySeconds: 5 }),
    });
    assert.equal(schedCancel.status, 200);
    const schedCancelData = await schedCancel.json();
    assert.equal(schedCancelData.scheduled, true);
    assert.equal(schedCancelData.mode, 'fcm');

    const delRes = await fetch(`${baseUrl}/api/notifications/test`, { method: 'DELETE', headers: phone1Headers });
    assert.equal(delRes.status, 200);
    assert.equal((await delRes.json()).cancelled, true);

    // Agenda com 1 segundo e confirma entrega somente para fcm-token-phone-1
    const schedOk = await fetch(`${baseUrl}/api/notifications/test`, {
      method: 'POST',
      headers: phone1Headers,
      body: JSON.stringify({ level: 'strong', delaySeconds: 1 }),
    });
    assert.equal(schedOk.status, 200);

    const deadline = Date.now() + 2500;
    while (sentPushes.length === 0 && Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 30));
    }
    assert.equal(sentPushes.length, 1);
    assert.deepEqual(sentPushes[0].tokens, ['fcm-token-phone-1']);
    assert.equal(sentPushes[0].payload.level, 'strong');
    assert.equal(sentPushes[0].payload.eventType, 'TESTE');
  } finally {
    await app.close();
  }

  // Fallback local quando FCM não está configurado
  const { app: appNoFcm, baseUrl: urlNoFcm } = await startTestVps({
    fcmClient: { enabled: false, async sendToTokens() { return { skipped: true, sent: 0, failed: 0 }; } },
    oauthExchange: async () => ({ googleSub: 'sub-nofcm', email: 'admin@gmail.com', name: 'Admin', picture: '' }),
  });
  try {
    const pcAuth = await loginAs(urlNoFcm, { callback: 'http://127.0.0.1:45125/api/auth/callback', deviceLabel: 'PC-NoFcm' });
    const res = await fetch(`${urlNoFcm}/api/notifications/test`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${pcAuth.sessionToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ level: 'normal', delaySeconds: 5 }),
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.scheduled, false);
    assert.equal(data.mode, 'local_fallback');
  } finally {
    await appNoFcm.close();
  }
});
