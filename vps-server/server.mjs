import { serveRastreioRelease } from './rastreio.mjs';
import { createServer } from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { createReadStream, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadEnvFile } from './env.mjs';
import { openDatabase, normalizeEmail, hashToken } from './db.mjs';
import { generatePkce, buildGoogleAuthUrl, exchangeGoogleCode } from './oauth.mjs';
import { createFcmClient, loadFcmServiceAccount, resolveNotificationLevel } from './fcm.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));

function escapeHtml(text) {
  return String(text ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function renderHtmlPage({ title, heading, message, status = 'info' }) {
  const accent = status === 'error' ? '#c0392b' : '#1f7a4c';
  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${escapeHtml(title)}</title>
  <style>
    body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: #f4f3ef; color: #1d1c1a; display: grid; place-items: center; min-height: 100vh; padding: 24px; }
    .card { background: #fff; border: 1px solid #e2dfd7; border-radius: 14px; max-width: 440px; width: 100%; padding: 28px; box-shadow: 0 10px 30px rgba(0,0,0,0.06); }
    .badge { display: inline-block; padding: 4px 10px; border-radius: 999px; font-size: 12px; font-weight: 600; background: ${accent}18; color: ${accent}; margin-bottom: 12px; }
    h1 { margin: 0 0 10px; font-size: 20px; }
    p { margin: 0; line-height: 1.5; color: #52504a; font-size: 14px; }
  </style>
</head>
<body>
  <main class="card">
    <span class="badge">Vigia · Autenticação</span>
    <h1>${escapeHtml(heading)}</h1>
    <p>${escapeHtml(message)}</p>
  </main>
</body>
</html>`;
}

export function isValidLocalCallback(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.username || parsed.password || parsed.hash) return false;
    // Deep link oficial do app Android Vigia
    if (parsed.protocol === 'vigia:' && parsed.hostname === 'auth' && parsed.pathname === '/callback' && !parsed.port) {
      return true;
    }
    if (parsed.protocol !== 'http:' || parsed.hostname !== '127.0.0.1' || parsed.pathname !== '/api/auth/callback') {
      return false;
    }
    if (!parsed.port || !/^\d+$/.test(parsed.port)) return false;
    const port = Number(parsed.port);
    return Number.isInteger(port) && port >= 1024 && port <= 65535;
  } catch {
    return false;
  }
}

function safeDecodeParam(raw) {
  try {
    return decodeURIComponent(raw);
  } catch {
    const err = new Error('Parâmetro de URL inválido.');
    err.status = 400;
    throw err;
  }
}

async function readJsonBody(req, maxBytes = 1024 * 1024) {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (Buffer.byteLength(body) > maxBytes) {
      const err = new Error('Corpo da requisição muito grande.');
      err.status = 413;
      throw err;
    }
  }
  if (!body.trim()) return {};
  try {
    const parsed = JSON.parse(body);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      const err = new Error('JSON inválido.');
      err.status = 400;
      throw err;
    }
    return parsed;
  } catch (err) {
    if (err.status) throw err;
    const e = new Error('JSON inválido.');
    e.status = 400;
    throw e;
  }
}

function extractBearerToken(req) {
  const header = String(req.headers.authorization ?? '');
  if (!header.startsWith('Bearer ')) return null;
  const token = header.slice(7).trim();
  return token || null;
}

export function createVpsServer({
  dbPath = join(__dirname, 'data', 'vigia-vps.sqlite'),
  releasesDir = process.env.RELEASES_DIR ? resolve(__dirname, process.env.RELEASES_DIR) : join(__dirname, 'releases'),
  publicBaseUrl = process.env.PUBLIC_BASE_URL ?? 'http://127.0.0.1:4400',
  googleClientId = process.env.GOOGLE_CLIENT_ID ?? '',
  googleClientSecret = process.env.GOOGLE_CLIENT_SECRET ?? '',
  adminEmails = (process.env.ADMIN_EMAILS ?? '').split(',').map(s => s.trim()).filter(Boolean),
  sessionTtlDays = Number(process.env.SESSION_TTL_DAYS ?? 30) || 30,
  oauthExchange = exchangeGoogleCode,
  fcmClient = null,
  fcmServiceAccountPath = process.env.FCM_SERVICE_ACCOUNT_PATH ? resolve(__dirname, process.env.FCM_SERVICE_ACCOUNT_PATH) : '',
  sseKeepaliveMs = 25_000,
  rateLimit = {},
} = {}) {
  const normalizedBaseUrl = publicBaseUrl.replace(/\/+$/, '');
  const redirectUri = `${normalizedBaseUrl}/auth/google/callback`;
  const db = openDatabase(dbPath);
  db.seedAdmins(adminEmails);

  let resolvedFcmClient = fcmClient;
  if (!resolvedFcmClient) {
    let serviceAccount = null;
    if (fcmServiceAccountPath) {
      try {
        serviceAccount = loadFcmServiceAccount(fcmServiceAccountPath);
      } catch (err) {
        console.error('[vps] Falha ao carregar FCM_SERVICE_ACCOUNT_PATH:', err.message);
      }
    }
    resolvedFcmClient = createFcmClient({ serviceAccount });
  }

  // Hub SSE em memória: userId -> Set<{ res, pcId, deviceType, tokenHash, timer }>
  const MAX_SSE_PER_USER = 10;
  const sseClients = new Map();
  // Timers de teste de notificação atrasada: tokenHash -> Timeout
  const pendingTestTimers = new Map();

  const closeSseClient = (userId, client) => {
    clearInterval(client.timer);
    try { client.res.end(); } catch {}
    const bucket = sseClients.get(userId);
    if (bucket) {
      bucket.delete(client);
      if (bucket.size === 0) sseClients.delete(userId);
    }
  };

  const closeSseByTokenHash = (tokenHash) => {
    if (!tokenHash) return;
    for (const [uid, bucket] of sseClients) {
      for (const client of [...bucket]) {
        if (client.tokenHash === tokenHash) closeSseClient(uid, client);
      }
    }
  };

  const closeSseByUserId = (userId) => {
    if (!userId) return;
    const bucket = sseClients.get(userId);
    if (!bucket) return;
    for (const client of [...bucket]) closeSseClient(userId, client);
  };

  const emitUserEvent = (userId, eventName, payload) => {
    const clients = sseClients.get(userId);
    if (!clients || clients.size === 0) return;
    const frame = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const client of clients) {
      try {
        client.res.write(frame);
      } catch {
        // Cliente desconectado será limpo no evento 'close'
      }
    }
  };

  const dispatchFcmForUser = async (userId, { eventType, productId = null, title = '', body = '', level = null, extra = {} }) => {
    const tokens = db.listActiveFcmTokens(userId);
    if (!tokens.length || !resolvedFcmClient?.enabled) {
      return { skipped: !resolvedFcmClient?.enabled, sent: 0, failed: 0, level: level ?? resolveNotificationLevel({ eventType }) };
    }
    const userData = db.getUserData(userId);
    const product = productId ? (userData.products ?? []).find(p => p.id === productId) ?? null : null;
    const resolvedLevel = resolveNotificationLevel({
      eventType,
      product,
      settings: userData.settings,
      explicitLevel: level,
    });
    const result = await resolvedFcmClient.sendToTokens(tokens, {
      eventType,
      level: resolvedLevel,
      productId: productId ?? '',
      productName: product?.name ?? '',
      productUrl: product?.url ?? '',
      title,
      body,
      at: new Date().toISOString(),
      ...extra,
    });
    for (const badToken of result.invalidTokens ?? []) {
      db.clearFcmToken(badToken);
    }
    return { ...result, level: resolvedLevel };
  };

  const rateLimitEnabled = rateLimit.enabled ?? true;
  const rateLimitWindowMs = rateLimit.windowMs ?? 60_000;
  const rateLimitAuthMax = rateLimit.authMax ?? 30;
  const rateLimitApiMax = rateLimit.apiMax ?? 120;
  const MAX_RATE_BUCKETS = rateLimit.maxBuckets ?? 5000;
  const rateBuckets = new Map();
  const isLoopbackAddress = (addr) => addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';

  const checkRateLimit = (req, pathname) => {
    if (!rateLimitEnabled) return { allowed: true };
    const isAuthPath = pathname.startsWith('/auth/') || pathname === '/api/auth/exchange';
    const isApiPath = pathname.startsWith('/api/');
    if (!isAuthPath && !isApiPath) return { allowed: true };
    const bucketGroup = isAuthPath ? 'auth' : 'api';
    const max = isAuthPath ? rateLimitAuthMax : rateLimitApiMax;
    const remoteAddress = req.socket?.remoteAddress || 'unknown';
    const forwarded = isLoopbackAddress(remoteAddress)
      ? (String(req.headers['x-forwarded-for'] ?? '').split(',').map(s => s.trim()).filter(Boolean).at(-1) ?? '')
      : '';
    const ip = forwarded || remoteAddress;
    const key = `${bucketGroup}:${ip}`;
    const now = Date.now();
    if (rateBuckets.size >= 1000) {
      for (const [k, entry] of rateBuckets) {
        if (entry.resetAt <= now) rateBuckets.delete(k);
      }
      while (rateBuckets.size >= MAX_RATE_BUCKETS) {
        const oldestKey = rateBuckets.keys().next().value;
        if (!oldestKey) break;
        rateBuckets.delete(oldestKey);
      }
    }
    const existing = rateBuckets.get(key);
    if (!existing || existing.resetAt <= now) {
      rateBuckets.set(key, { count: 1, resetAt: now + rateLimitWindowMs });
      return { allowed: true };
    }
    existing.count += 1;
    if (existing.count > max) {
      const retryAfter = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
      return { allowed: false, retryAfter };
    }
    return { allowed: true };
  };

  const server = createServer(async (req, res) => {
    const sendJson = (status, data, extraHeaders = {}) => {
      res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        ...extraHeaders,
      });
      res.end(JSON.stringify(data));
    };

    const sendHtml = (status, html) => {
      res.writeHead(status, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
      });
      res.end(html);
    };

    try {
      const url = new URL(req.url, normalizedBaseUrl);
      const limitCheck = checkRateLimit(req, url.pathname);
      if (!limitCheck.allowed) {
        return sendJson(429, { error: 'Muitas requisições. Tente novamente em instantes.' }, { 'Retry-After': String(limitCheck.retryAfter) });
      }

      if (req.method === 'GET' && url.pathname === '/health') {
        return sendJson(200, { ok: true });
      }

      if (req.method === 'GET' && url.pathname === '/auth/google/start') {
        if (!googleClientId || !googleClientSecret) {
          return sendHtml(500, renderHtmlPage({
            title: 'Vigia · Configuração pendente',
            heading: 'Google OAuth não configurado',
            message: 'O login Google ainda não está configurado neste servidor.',
            status: 'error',
          }));
        }
        const callbackUrl = url.searchParams.get('callback') ?? '';
        if (!isValidLocalCallback(callbackUrl)) {
          return sendHtml(400, renderHtmlPage({
            title: 'Vigia · Callback inválido',
            heading: 'Endereço de retorno inválido',
            message: 'O login deve ser iniciado a partir do painel local do Vigia.',
            status: 'error',
          }));
        }
        const clientChallenge = String(url.searchParams.get('client_challenge') ?? '').trim();
        const clientChallengeMethod = String(url.searchParams.get('client_challenge_method') ?? '').trim();
        if (clientChallenge) {
          if (!/^[A-Za-z0-9_-]{43,128}$/.test(clientChallenge) || (clientChallengeMethod && clientChallengeMethod !== 'S256')) {
            return sendHtml(400, renderHtmlPage({
              title: 'Vigia · Parâmetro PKCE inválido',
              heading: 'Desafio PKCE inválido',
              message: 'Inicie o login novamente a partir do aplicativo Vigia.',
              status: 'error',
            }));
          }
        }
        const { codeVerifier, codeChallenge } = generatePkce();
        const state = db.createOAuthState({ codeVerifier, callbackUrl, clientChallenge });
        const googleUrl = buildGoogleAuthUrl({
          clientId: googleClientId,
          redirectUri,
          state,
          codeChallenge,
        });
        res.writeHead(302, { Location: googleUrl, 'Cache-Control': 'no-store' });
        res.end();
        return;
      }

      if (req.method === 'GET' && url.pathname === '/auth/google/callback') {
        const oauthError = url.searchParams.get('error');
        if (oauthError) {
          return sendHtml(400, renderHtmlPage({
            title: 'Vigia · Login cancelado',
            heading: 'Login não concluído',
            message: `O Google retornou: ${oauthError}. Você pode fechar esta aba e tentar novamente pelo Vigia.`,
            status: 'error',
          }));
        }
        const code = url.searchParams.get('code') ?? '';
        const state = url.searchParams.get('state') ?? '';
        if (!code || !state) {
          return sendHtml(400, renderHtmlPage({
            title: 'Vigia · Erro no login',
            heading: 'Parâmetros ausentes',
            message: 'A resposta do Google não contém os parâmetros esperados.',
            status: 'error',
          }));
        }

        const oauthState = db.consumeOAuthState(state);
        if (!oauthState) {
          return sendHtml(400, renderHtmlPage({
            title: 'Vigia · Sessão expirada',
            heading: 'Tentativa de login expirada',
            message: 'Inicie o login novamente a partir do painel do Vigia.',
            status: 'error',
          }));
        }

        let profile;
        try {
          profile = await oauthExchange({
            code,
            codeVerifier: oauthState.codeVerifier,
            clientId: googleClientId,
            clientSecret: googleClientSecret,
            redirectUri,
          });
        } catch (err) {
          console.error('[vps] Falha na troca OAuth com o Google:', err);
          return sendHtml(502, renderHtmlPage({
            title: 'Vigia · Erro ao validar conta',
            heading: 'Não foi possível validar sua conta Google',
            message: 'Ocorreu um erro temporário ao validar sua conta Google. Tente novamente em instantes.',
            status: 'error',
          }));
        }

        const allowed = db.getAllowedEmail(profile.email);
        if (!allowed) {
          return sendHtml(403, renderHtmlPage({
            title: 'Vigia · Acesso não autorizado',
            heading: 'Acesso não autorizado',
            message: `O e-mail ${profile.email} não está na lista de contas autorizadas deste servidor Vigia. Peça ao administrador para liberar o acesso.`,
            status: 'error',
          }));
        }

        const user = db.upsertUser({
          googleSub: profile.googleSub,
          email: profile.email,
          name: profile.name,
          picture: profile.picture,
          role: allowed.role,
        });

        const target = new URL(oauthState.callbackUrl);
        const boundDeviceType = target.protocol === 'vigia:' ? 'android' : 'desktop';
        const authCode = db.createAuthCode(user.id, {
          deviceType: boundDeviceType,
          clientChallenge: oauthState.clientChallenge || '',
        });
        target.searchParams.set('code', authCode);
        res.writeHead(302, { Location: target.toString(), 'Cache-Control': 'no-store' });
        res.end();
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/auth/exchange') {
        const body = await readJsonBody(req, 16384);
        const code = String(body.code ?? '').trim();
        if (!code) return sendJson(400, { error: 'Código de autenticação ausente.' });
        const authRecord = db.consumeAuthCode(code);
        if (!authRecord) return sendJson(401, { error: 'Código inválido ou expirado.' });
        if (authRecord.clientChallenge) {
          const verifier = String(body.clientVerifier ?? '').trim();
          if (!verifier || verifier.length < 43 || verifier.length > 128) {
            return sendJson(401, { error: 'Verificador PKCE ausente ou inválido.' });
          }
          const computed = createHash('sha256').update(verifier).digest('base64url');
          const expectedBuf = Buffer.from(authRecord.clientChallenge, 'utf8');
          const computedBuf = Buffer.from(computed, 'utf8');
          if (expectedBuf.length !== computedBuf.length || !timingSafeEqual(expectedBuf, computedBuf)) {
            return sendJson(401, { error: 'Verificador PKCE não corresponde ao desafio inicial.' });
          }
        }
        const user = db.getUserById(authRecord.userId);
        if (!user || !db.getAllowedEmail(user.email)) {
          return sendJson(403, { error: 'Conta não autorizada.' });
        }
        const session = db.createSession(user.id, {
          ttlDays: sessionTtlDays,
          deviceLabel: String(body.deviceLabel ?? ''),
          deviceType: authRecord.deviceType,
        });
        return sendJson(200, {
          sessionToken: session.token,
          expiresAt: session.expiresAt,
          deviceType: session.deviceType,
          paired: session.deviceType === 'desktop',
          user: {
            id: user.id,
            email: user.email,
            name: user.name,
            picture: user.picture,
            role: user.role,
          },
        });
      }

      if (req.method === 'POST' && url.pathname === '/api/auth/logout') {
        const token = extractBearerToken(req);
        if (token) {
          db.revokeSession(token);
          closeSseByTokenHash(hashToken(token));
        }
        return sendJson(200, { ok: true });
      }

      // Rotas autenticadas
      if (url.pathname.startsWith('/api/')) {
        const token = extractBearerToken(req);
        const session = db.validateSession(token);
        if (!session) {
          return sendJson(401, { error: 'Sessão inválida ou expirada. Faça login novamente.' });
        }

        if (req.method === 'GET' && url.pathname === '/api/me') {
          return sendJson(200, {
            user: session.user,
            deviceType: session.deviceType,
            paired: session.paired,
            pairedDevice: session.pairedDevice,
          });
        }

        // Pareamento de dispositivo Android (permitido antes de estar pareado)
        if (req.method === 'POST' && url.pathname === '/api/devices/pair') {
          const body = await readJsonBody(req, 16384);
          const result = db.redeemPairingToken({
            token: body.token,
            userId: session.user.id,
            sessionTokenHash: session.tokenHash,
            deviceName: body.deviceName ?? session.deviceLabel,
            platform: body.platform ?? 'android',
            fcmToken: body.fcmToken ?? '',
          });
          if (!result.ok) {
            const status = result.code === 'USER_MISMATCH' ? 403 : 400;
            return sendJson(status, { error: result.error, code: result.code });
          }
          emitUserEvent(session.user.id, 'devices_updated', {
            action: 'paired',
            device: result.device,
          });
          return sendJson(200, { ok: true, paired: true, device: result.device });
        }

        if (url.pathname.startsWith('/api/rastreio/')) {
          if (session.deviceType !== 'desktop') return sendJson(403, { error: 'Apenas desktop.' });
          if (req.method === 'POST' && url.pathname === '/api/rastreio/sync') {
            const result = db.syncRastreio(session.user.id, await readJsonBody(req, 4096));
            return result ? sendJson(200, result) : sendJson(400, { error: 'Preferências inválidas.' });
          }
          if (req.method === 'GET' && url.pathname.startsWith('/api/rastreio/updates/')) {
            return serveRastreioRelease({ req, res, url, sendJson, releasesDir, session });
          }
          return sendJson(404, { error: 'Rota não encontrada.' });
        }

        const readReleaseManifest = (filename) => {
          try {
            const parsed = JSON.parse(readFileSync(join(releasesDir, filename), 'utf8'));
            if (!parsed?.version || !parsed?.filename || !parsed?.sha256) return null;
            return parsed;
          } catch (err) {
            if (err.code === 'ENOENT') return null;
            throw err;
          }
        };

        if (req.method === 'GET' && url.pathname === '/api/updates/latest') {
          const platform = url.searchParams.get('platform') === 'android' ? 'android' : 'desktop';
          const publicFile = platform === 'android' ? 'latest-android.json' : 'latest.json';
          const adminFile = platform === 'android' ? 'latest-android-admin.json' : 'latest-admin.json';
          if (session.user.role === 'admin') {
            const adminManifest = readReleaseManifest(adminFile);
            if (adminManifest) {
              return sendJson(200, { available: true, platform, channel: 'admin', ...adminManifest });
            }
          }
          const publicManifest = readReleaseManifest(publicFile);
          if (!publicManifest) {
            return sendJson(200, { available: false, platform });
          }
          return sendJson(200, { available: true, platform, channel: 'stable', ...publicManifest });
        }

        if (req.method === 'GET' && url.pathname.startsWith('/api/updates/download/')) {
          const requested = safeDecodeParam(url.pathname.slice('/api/updates/download/'.length));
          const safeName = basename(requested);
          if (!safeName || safeName !== requested || !/^[a-zA-Z0-9._-]+\.(?:tar\.gz|exe|apk)$/.test(safeName)) {
            return sendJson(400, { error: 'Nome de arquivo de atualização inválido.' });
          }
          if (session.user.role !== 'admin') {
            const adminOnlyFiles = new Set(
              [readReleaseManifest('latest-admin.json')?.filename, readReleaseManifest('latest-android-admin.json')?.filename]
                .filter(Boolean)
            );
            const publicFiles = new Set(
              [readReleaseManifest('latest.json')?.filename, readReleaseManifest('latest-android.json')?.filename]
                .filter(Boolean)
            );
            if (adminOnlyFiles.has(safeName) && !publicFiles.has(safeName)) {
              return sendJson(403, { error: 'Versão de teste restrita a administradores.' });
            }
          }
          const filePath = join(releasesDir, safeName);
          let fileStat;
          try {
            fileStat = statSync(filePath);
          } catch (err) {
            if (err.code === 'ENOENT') return sendJson(404, { error: 'Pacote de atualização não encontrado.' });
            throw err;
          }
          req.setTimeout(300_000);
          res.setTimeout(300_000);
          const contentType = safeName.endsWith('.apk')
            ? 'application/vnd.android.package-archive'
            : safeName.endsWith('.exe')
              ? 'application/octet-stream'
              : 'application/gzip';
          res.writeHead(200, {
            'Content-Type': contentType,
            'Content-Length': String(fileStat.size),
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
          });
          const stream = createReadStream(filePath);
          stream.on('error', err => {
            console.error('[vps] Erro ao ler pacote de atualização:', err);
            if (!res.headersSent) {
              sendJson(500, { error: 'Erro interno do servidor.' });
            } else {
              res.destroy();
            }
          });
          stream.pipe(res);
          return;
        }

        // Guard de pareamento: sessões Android só acessam dados/controles após ler QR Code do PC
        if (session.deviceType === 'android' && !session.paired) {
          return sendJson(403, {
            error: 'Dispositivo Android ainda não pareado. Leia o QR Code gerado no computador.',
            code: 'PAIRING_REQUIRED',
          });
        }

        // Stream SSE para atualizações em tempo real (< 1s) sem polling pesado
        if (req.method === 'GET' && url.pathname === '/api/events/stream') {
          let bucket = sseClients.get(session.user.id);
          if (bucket && bucket.size >= MAX_SSE_PER_USER) {
            return sendJson(429, { error: 'Limite de conexões em tempo real simultâneas atingido.' });
          }
          req.setTimeout(0);
          res.setTimeout(0);
          res.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache, no-store, no-transform',
            Connection: 'keep-alive',
            'X-Accel-Buffering': 'no',
          });
          const pcId = String(url.searchParams.get('pcId') ?? '').trim().slice(0, 100) || null;
          if (!bucket) {
            bucket = new Set();
            sseClients.set(session.user.id, bucket);
          }
          const client = { res, pcId, deviceType: session.deviceType, tokenHash: session.tokenHash, timer: null };
          bucket.add(client);
          res.write(`event: connected\ndata: ${JSON.stringify({ ok: true, deviceType: session.deviceType, pcId, at: new Date().toISOString() })}\n\n`);
          client.timer = setInterval(() => {
            try { res.write(': keepalive\n\n'); } catch {}
          }, sseKeepaliveMs);
          client.timer.unref?.();
          req.on('close', () => {
            clearInterval(client.timer);
            bucket.delete(client);
            if (bucket.size === 0) sseClients.delete(session.user.id);
          });
          return;
        }

        if (req.method === 'GET' && url.pathname === '/api/user/data') {
          const data = db.getUserData(session.user.id);
          return sendJson(200, data);
        }

        if (req.method === 'PUT' && url.pathname === '/api/user/data') {
          const body = await readJsonBody(req, 2 * 1024 * 1024);
          if (!Array.isArray(body.products)) {
            return sendJson(400, { error: 'O campo products deve ser uma lista.' });
          }
          if (body.products.length > 100) {
            return sendJson(400, { error: 'O limite máximo é de 100 produtos por conta.' });
          }
          const storeCounts = { amazon: 0, ml: 0 };
          const seenProductKeys = new Set();
          for (const item of body.products) {
            const st = item?.store;
            if (st === 'amazon' || st === 'ml') {
              storeCounts[st] += 1;
              if (storeCounts[st] > 10) {
                const label = st === 'amazon' ? 'Amazon' : 'Mercado Livre';
                return sendJson(400, { error: `O limite desta plataforma (${label}) é de 10 produtos.` });
              }
              const rawUrl = String(item?.url ?? '').trim();
              if (rawUrl) {
                let code = null;
                if (st === 'amazon') {
                  code = /\/(?:dp|gp\/product|gp\/aw\/d)\/([A-Z0-9]{10})(?:[/?#]|$)/i.exec(rawUrl)?.[1]?.toUpperCase() ?? null;
                } else {
                  const fromItem = /item_id(?:=|%3A|:)(MLB\d+)/i.exec(rawUrl)?.[1];
                  const fromPath = /\/(MLB)-?(\d+)/i.exec(rawUrl)?.[2];
                  code = fromItem ? fromItem.toUpperCase() : (fromPath ? `MLB${fromPath}` : null);
                }
                if (code) {
                  const key = `${st}:${code}`;
                  if (seenProductKeys.has(key)) {
                    return sendJson(400, { error: `Anúncio duplicado na mesma plataforma (${code}).` });
                  }
                  seenProductKeys.add(key);
                }
              }
            }
          }
          if (body.settings !== null && body.settings !== undefined && (typeof body.settings !== 'object' || Array.isArray(body.settings))) {
            return sendJson(400, { error: 'O campo settings deve ser um objeto.' });
          }
          const saved = db.saveUserData(session.user.id, {
            products: body.products,
            settings: body.settings ?? {},
            baseVersion: body.baseVersion ?? null,
          });
          if (saved.conflict) {
            return sendJson(409, {
              error: 'Conflito de versão: os dados foram atualizados por outro dispositivo.',
              code: 'VERSION_CONFLICT',
              currentVersion: saved.currentVersion,
              data: saved.data,
            });
          }
          emitUserEvent(session.user.id, 'config_updated', {
            version: saved.version,
            updatedAt: saved.updatedAt,
            source: session.deviceType,
          });
          return sendJson(200, { ok: true, version: saved.version, updatedAt: saved.updatedAt });
        }

        // --- PCs & Heartbeat ---

        if (req.method === 'POST' && url.pathname === '/api/pcs/heartbeat') {
          if (session.deviceType === 'android') {
            return sendJson(403, { error: 'Apenas instâncias de computador podem enviar heartbeat de PC.' });
          }
          const body = await readJsonBody(req, 65536);
          let hb;
          try {
            hb = db.upsertPcHeartbeat(session.user.id, {
              pcId: body.pcId,
              name: body.name ?? session.deviceLabel,
              appVersion: body.appVersion ?? '',
              profilesStatus: body.profilesStatus ?? {},
              lastCycleAt: body.lastCycleAt ?? null,
              monitoringRunning: typeof body.monitoringRunning === 'boolean' ? body.monitoringRunning : null,
              shopsStatus: body.shopsStatus ?? null,
            });
          } catch (err) {
            return sendJson(400, { error: err.message });
          }
          if (hb.becameOnline || hb.profilesChanged) {
            emitUserEvent(session.user.id, 'pcs_updated', { pcs: hb.pcs });
          }
          if (hb.becameOnline || hb.reconciledRunning) {
            emitUserEvent(session.user.id, 'monitoring_schedule', hb.schedule);
          }
          return sendJson(200, { ok: true, pcId: hb.pcId, pcs: hb.pcs, schedule: hb.schedule });
        }

        if (req.method === 'GET' && url.pathname === '/api/pcs') {
          return sendJson(200, {
            pcs: db.listPcs(session.user.id),
            schedule: db.computeMonitoringSchedule(session.user.id),
          });
        }

        // --- Gestão de Dispositivos Pareados (QR Code) ---

        if (req.method === 'POST' && url.pathname === '/api/devices/pairing-token') {
          if (session.deviceType === 'android') {
            return sendJson(403, { error: 'Gere o QR Code a partir do computador.' });
          }
          const body = await readJsonBody(req, 16384);
          let created;
          try {
            created = db.createPairingToken(session.user.id, body.pcId, { ttlSeconds: 120 });
          } catch (err) {
            return sendJson(400, { error: err.message });
          }
          return sendJson(200, {
            ok: true,
            token: created.token,
            expiresAt: created.expiresAt,
            qrPayload: JSON.stringify({
              v: 1,
              vpsUrl: normalizedBaseUrl,
              token: created.token,
            }),
          });
        }

        if (req.method === 'GET' && url.pathname === '/api/devices') {
          return sendJson(200, { devices: db.listPairedDevices(session.user.id) });
        }

        if (req.method === 'PUT' && url.pathname === '/api/devices/fcm-token') {
          const body = await readJsonBody(req, 8192);
          const fcmToken = String(body.fcmToken ?? '').trim();
          if (!fcmToken) return sendJson(400, { error: 'fcmToken é obrigatório.' });
          const ok = db.updatePairedDeviceFcmToken(session.tokenHash, fcmToken);
          if (!ok) return sendJson(404, { error: 'Dispositivo pareado não encontrado para esta sessão.' });
          return sendJson(200, { ok: true });
        }

        if (req.method === 'DELETE' && url.pathname.startsWith('/api/devices/')) {
          const deviceId = safeDecodeParam(url.pathname.slice('/api/devices/'.length));
          if (!deviceId) return sendJson(400, { error: 'deviceId inválido.' });
          if (session.deviceType === 'android' && session.pairedDevice?.deviceId !== deviceId) {
            return sendJson(403, { error: 'Apenas o computador pode desconectar outros dispositivos.' });
          }
          const revoked = db.revokePairedDevice(session.user.id, deviceId);
          if (!revoked) return sendJson(404, { error: 'Dispositivo não encontrado.' });
          closeSseByTokenHash(revoked.sessionTokenHash);
          emitUserEvent(session.user.id, 'devices_updated', { action: 'revoked', deviceId });
          return sendJson(200, { ok: true, devices: db.listPairedDevices(session.user.id) });
        }

        // --- Controle Remoto de Monitoramento & Defasagem Multi-PC ---

        if (req.method === 'GET' && url.pathname === '/api/monitoring/state') {
          return sendJson(200, db.computeMonitoringSchedule(session.user.id));
        }

        if (req.method === 'POST' && url.pathname === '/api/monitoring/control') {
          const body = await readJsonBody(req, 16384);
          let running;
          if (body.action === 'start') running = true;
          else if (body.action === 'stop') running = false;
          else if (typeof body.running === 'boolean') running = body.running;

          if (running === true) {
            const currentSchedule = db.computeMonitoringSchedule(session.user.id);
            if (currentSchedule.activePcCount === 0) {
              return sendJson(409, {
                error: 'Nenhum computador online. Abra o Vigia no PC para iniciar o monitoramento.',
                code: 'NO_ONLINE_PC',
              });
            }
          }

          let schedule;
          try {
            schedule = db.setMonitoringState(session.user.id, {
              running,
              intervalSeconds: body.intervalSeconds,
              updatedBy: session.deviceType === 'android'
                ? (session.pairedDevice?.deviceName || 'Android')
                : (body.pcId || session.deviceLabel || 'PC'),
            });
          } catch (err) {
            return sendJson(400, { error: err.message });
          }
          const { settingsSynced, ...publicSchedule } = schedule;
          emitUserEvent(session.user.id, 'monitoring_schedule', publicSchedule);
          if (settingsSynced) {
            const ud = db.getUserData(session.user.id);
            emitUserEvent(session.user.id, 'config_updated', {
              version: ud.version,
              updatedAt: ud.updatedAt,
              source: session.deviceType,
            });
          }
          return sendJson(200, { ok: true, ...publicSchedule });
        }

        // --- Telemetria ao Vivo (Deltas) ---

        if (req.method === 'GET' && url.pathname === '/api/runtime/state') {
          return sendJson(200, {
            runtime: db.getRuntimeState(session.user.id),
            pcs: db.listPcs(session.user.id),
            monitoring: db.computeMonitoringSchedule(session.user.id),
            recentEvents: db.listNotificationEvents(session.user.id, { limit: 30 }),
            recentPurchases: db.listPurchaseClaims(session.user.id, { limit: 30 }),
            purchaseOrders: db.listPurchaseOrders(session.user.id, { limit: 50 }),
          });
        }

        if (req.method === 'GET' && url.pathname === '/api/availability-history') {
          const productId = url.searchParams.get('productId')?.trim() || null;
          const limit = Number(url.searchParams.get('limit') ?? 200);
          return sendJson(200, {
            entries: db.listAvailabilityHistory(session.user.id, { productId, limit }),
          });
        }

        if (req.method === 'POST' && url.pathname === '/api/history/sync') {
          if (session.deviceType === 'android') {
            return sendJson(403, { error: 'Apenas computadores podem sincronizar histórico de monitoramento.' });
          }
          const body = await readJsonBody(req, 1024 * 1024);
          const pcId = String(body.pcId ?? session.deviceLabel ?? '').trim();
          const resSync = db.syncHistoryAndOrders(session.user.id, pcId, {
            availabilityEntries: Array.isArray(body.availabilityEntries) ? body.availabilityEntries : [],
            purchaseOrders: Array.isArray(body.purchaseOrders) ? body.purchaseOrders : [],
          });
          if (resSync.syncedAvailability > 0 || resSync.syncedOrders > 0) {
            emitUserEvent(session.user.id, 'history_updated', {
              pcId,
              syncedAvailability: resSync.syncedAvailability,
              syncedOrders: resSync.syncedOrders,
            });
          }
          return sendJson(200, { ok: true, ...resSync });
        }

        if (req.method === 'PATCH' && url.pathname === '/api/runtime/deltas') {
          if (session.deviceType === 'android') {
            return sendJson(403, { error: 'Apenas computadores podem enviar deltas de monitoramento.' });
          }
          const body = await readJsonBody(req, 512 * 1024);
          if (!Array.isArray(body.deltas)) {
            return sendJson(400, { error: 'O campo deltas deve ser uma lista.' });
          }
          const pcId = String(body.pcId ?? session.deviceLabel ?? '').trim();
          const updated = db.applyRuntimeDeltas(session.user.id, pcId, body.deltas);
          if (updated.length > 0) {
            emitUserEvent(session.user.id, 'runtime_updated', { pcId, deltas: updated });
          }
          return sendJson(200, { ok: true, updatedCount: updated.length, deltas: updated });
        }

        // --- Lock Atômico de Compra Multi-PC (Purchase Claim) ---

        if (req.method === 'POST' && url.pathname === '/api/purchases/claim') {
          if (session.deviceType === 'android') {
            return sendJson(403, { error: 'Compras são executadas apenas pelo computador.' });
          }
          const body = await readJsonBody(req, 32768);
          let result;
          try {
            result = db.claimPurchase(session.user.id, {
              productId: body.productId,
              pcId: body.pcId ?? session.deviceLabel,
              leaseSeconds: body.leaseSeconds ?? 180,
              cooldownSeconds: body.cooldownSeconds ?? 300,
              details: body.details ?? {},
            });
          } catch (err) {
            return sendJson(400, { error: err.message });
          }
          if (!result.granted) {
            return sendJson(409, result);
          }
          emitUserEvent(session.user.id, 'purchase_updated', {
            action: 'claimed',
            claimId: result.claimId,
            productId: result.productId,
            pcId: result.pcId,
          });
          return sendJson(200, result);
        }

        if (req.method === 'POST' && url.pathname.startsWith('/api/purchases/claim/') && url.pathname.endsWith('/complete')) {
          if (session.deviceType === 'android') {
            return sendJson(403, { error: 'Compras são finalizadas apenas pelo computador.' });
          }
          const claimId = safeDecodeParam(url.pathname.slice('/api/purchases/claim/'.length, -'/complete'.length));
          const body = await readJsonBody(req, 65536);
          let result;
          try {
            result = db.completePurchaseClaim(session.user.id, claimId, body.pcId ?? '', {
              status: body.status,
              details: body.details ?? {},
            });
          } catch (err) {
            return sendJson(400, { error: err.message });
          }
          if (!result.ok) {
            const status = result.code === 'FORBIDDEN' ? 403 : 404;
            return sendJson(status, { error: result.error, code: result.code });
          }
          emitUserEvent(session.user.id, 'purchase_updated', {
            action: 'completed',
            claim: result.claim,
          });

          const eventType = result.claim.status === 'pix_pending'
            ? 'PIX_GERADO'
            : result.claim.status === 'completed'
              ? 'COMPRA_REALIZADA'
              : 'COMPRA_FALHOU';

          const recorded = db.recordNotificationEvent(session.user.id, {
            productId: result.claim.productId,
            eventType,
            dedupeKey: `purchase:${result.claim.claimId}:${eventType}`,
            payload: result.claim.details,
            dedupeWindowSeconds: 300,
          });

          let fcmResult = null;
          if (!recorded.deduplicated) {
            fcmResult = await dispatchFcmForUser(session.user.id, {
              eventType,
              productId: result.claim.productId,
              title: body.title ?? (eventType === 'PIX_GERADO' ? 'PIX gerado — aguardando pagamento' : eventType === 'COMPRA_REALIZADA' ? 'Compra realizada!' : 'Falha na compra automática'),
              body: body.message ?? '',
              extra: {
                claimId: result.claim.claimId,
                pixCode: result.claim.details?.pixCode ?? '',
                total: result.claim.details?.total ?? '',
              },
            });
          }
          return sendJson(200, { ok: true, claim: result.claim, fcm: fcmResult });
        }

        // --- Notificações (Alertas com Deduplicação + FCM) ---

        if (req.method === 'POST' && url.pathname === '/api/notifications/emit') {
          if (session.deviceType === 'android') {
            return sendJson(403, { error: 'Apenas computadores podem emitir alertas de monitoramento.' });
          }
          const body = await readJsonBody(req, 65536);
          let recorded;
          try {
            recorded = db.recordNotificationEvent(session.user.id, {
              productId: body.productId ?? null,
              eventType: body.eventType,
              dedupeKey: body.dedupeKey,
              payload: body.payload ?? {},
              dedupeWindowSeconds: body.dedupeWindowSeconds ?? 60,
            });
          } catch (err) {
            return sendJson(400, { error: err.message });
          }
          if (recorded.deduplicated) {
            return sendJson(200, { ok: true, deduplicated: true, eventId: recorded.eventId });
          }
          emitUserEvent(session.user.id, 'notification_event', recorded.event);
          const fcmResult = await dispatchFcmForUser(session.user.id, {
            eventType: recorded.event.eventType,
            productId: recorded.event.productId,
            title: String(body.title ?? recorded.event.eventType),
            body: String(body.body ?? ''),
            level: body.level ?? null,
            extra: {
              eventId: recorded.event.eventId,
              ...(body.extra && typeof body.extra === 'object' ? body.extra : {}),
            },
          });
          return sendJson(200, { ok: true, deduplicated: false, event: recorded.event, fcm: fcmResult });
        }

        if (req.method === 'POST' && url.pathname === '/api/notifications/test') {
          const body = await readJsonBody(req, 8192);
          const validLevels = {
            normal: { label: 'Normal', body: 'Notificação simples — sai ao deslizar.' },
            persistent: { label: 'Persistente', body: 'Notificação fixa — toque em Dispensar na barra para fechar.' },
            strong: { label: 'Forte', body: 'Alerta forte — vibração reforçada e destaque no topo.' },
            extreme: { label: 'Extremo', body: 'Alarme extremo nível chamada (para automaticamente em 35s ou ao tocar em Silenciar).' },
          };
          const level = String(body.level ?? 'normal').trim().toLowerCase();
          if (!Object.hasOwn(validLevels, level)) {
            return sendJson(400, { error: 'Nível de notificação inválido (use normal, persistent, strong ou extreme).' });
          }
          const delaySeconds = body.delaySeconds === undefined ? 5 : Number(body.delaySeconds);
          if (!Number.isInteger(delaySeconds) || delaySeconds < 0 || delaySeconds > 30) {
            return sendJson(400, { error: 'O atraso deve ser um inteiro entre 0 e 30 segundos.' });
          }

          const existingTimer = pendingTestTimers.get(session.tokenHash);
          if (existingTimer) {
            clearTimeout(existingTimer);
            pendingTestTimers.delete(session.tokenHash);
          }

          if (!resolvedFcmClient?.enabled) {
            return sendJson(200, {
              ok: true,
              scheduled: false,
              mode: 'local_fallback',
              delaySeconds,
              reason: 'FCM não está habilitado neste servidor VPS.',
            });
          }

          const deviceFcmToken = session.pairedDevice?.fcmToken?.trim() || '';
          const targetTokens = deviceFcmToken ? [deviceFcmToken] : db.listActiveFcmTokens(session.user.id);
          if (targetTokens.length === 0) {
            return sendJson(200, {
              ok: true,
              scheduled: false,
              mode: 'local_fallback',
              delaySeconds,
              reason: 'Token FCM do aparelho ainda não registrado na VPS.',
            });
          }

          const meta = validLevels[level];
          const sendNow = async () => {
            try {
              const result = await resolvedFcmClient.sendToTokens(targetTokens, {
                eventType: 'TESTE',
                level,
                productId: '',
                productName: 'Produto de Exemplo',
                productUrl: '',
                title: `Vigia · Teste (${meta.label})`,
                body: meta.body,
                at: new Date().toISOString(),
              });
              for (const badToken of result.invalidTokens ?? []) {
                db.clearFcmToken(badToken);
              }
              return result;
            } catch (err) {
              console.error('[vps] Falha ao enviar notificação de teste FCM:', err?.message ?? err);
              return null;
            }
          };

          if (delaySeconds === 0) {
            const fcmResult = await sendNow();
            return sendJson(200, {
              ok: true,
              scheduled: false,
              mode: 'fcm',
              level,
              delaySeconds: 0,
              sent: fcmResult?.sent ?? 0,
            });
          }

          const fireAt = new Date(Date.now() + delaySeconds * 1000).toISOString();
          const timer = setTimeout(() => {
            pendingTestTimers.delete(session.tokenHash);
            void sendNow();
          }, delaySeconds * 1000);
          timer.unref?.();
          pendingTestTimers.set(session.tokenHash, timer);

          return sendJson(200, {
            ok: true,
            scheduled: true,
            mode: 'fcm',
            level,
            delaySeconds,
            fireAt,
          });
        }

        if (req.method === 'DELETE' && url.pathname === '/api/notifications/test') {
          const existingTimer = pendingTestTimers.get(session.tokenHash);
          if (existingTimer) {
            clearTimeout(existingTimer);
            pendingTestTimers.delete(session.tokenHash);
            return sendJson(200, { ok: true, cancelled: true });
          }
          return sendJson(200, { ok: true, cancelled: false });
        }

        if (req.method === 'GET' && url.pathname === '/api/notifications/history') {
          const limit = Number(url.searchParams.get('limit') ?? 50);
          return sendJson(200, {
            events: db.listNotificationEvents(session.user.id, { limit }),
            purchases: db.listPurchaseClaims(session.user.id, { limit }),
          });
        }

        // Rotas de administrador
        if (url.pathname.startsWith('/api/admin/')) {
          if (session.user.role !== 'admin') {
            return sendJson(403, { error: 'Acesso restrito a administradores.' });
          }

          if (req.method === 'GET' && url.pathname === '/api/admin/allowlist') {
            return sendJson(200, { entries: db.listAllowedEmails() });
          }

          if (req.method === 'POST' && url.pathname === '/api/admin/allowlist') {
            const body = await readJsonBody(req, 16384);
            let entry;
            try {
              entry = db.addAllowedEmail(body.email, {
                role: body.role === 'admin' ? 'admin' : 'user',
                note: body.note ?? '',
                addedBy: session.user.email,
              });
            } catch (err) {
              return sendJson(400, { error: err.message });
            }
            return sendJson(200, { ok: true, entry, entries: db.listAllowedEmails() });
          }

          if (req.method === 'DELETE' && url.pathname.startsWith('/api/admin/allowlist/')) {
            const targetEmail = normalizeEmail(safeDecodeParam(url.pathname.slice('/api/admin/allowlist/'.length)));
            if (targetEmail === session.user.email) {
              return sendJson(400, { error: 'Você não pode remover o próprio acesso de administrador.' });
            }
            const targetUser = db.getUserByEmail(targetEmail);
            const removed = db.removeAllowedEmail(targetEmail);
            if (!removed) return sendJson(404, { error: 'E-mail não encontrado na lista.' });
            if (targetUser) closeSseByUserId(targetUser.id);
            return sendJson(200, { ok: true, entries: db.listAllowedEmails() });
          }
        }
      }

      return sendJson(404, { error: 'Rota não encontrada.' });
    } catch (err) {
      const status = err.status ?? 500;
      if (status >= 500) {
        console.error('[vps] Erro interno na requisição:', err);
      }
      if (!res.headersSent) {
        sendJson(status, { error: status >= 500 ? 'Erro interno do servidor.' : (err.message || 'Requisição inválida.') });
      } else {
        res.end();
      }
    }
  });

  server.requestTimeout = 120_000;

  return {
    server,
    db,
    async close() {
      for (const timer of pendingTestTimers.values()) {
        clearTimeout(timer);
      }
      pendingTestTimers.clear();
      for (const bucket of sseClients.values()) {
        for (const client of bucket) {
          clearInterval(client.timer);
          try { client.res.end(); } catch {}
        }
      }
      sseClients.clear();
      server.closeAllConnections();
      if (server.listening) {
        await new Promise(resolveClose => server.close(resolveClose));
      }
      db.close();
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  loadEnvFile(join(__dirname, '.env'));
  const port = Number(process.env.PORT ?? 4400);
  const host = process.env.HOST ?? '127.0.0.1';
  const dbPath = process.env.DB_PATH ? resolve(__dirname, process.env.DB_PATH) : join(__dirname, 'data', 'vigia-vps.sqlite');
  const app = createVpsServer({ dbPath });
  app.server.listen(port, host, () => {
    console.log(`Vigia VPS rodando em http://${host}:${port}`);
    console.log(`URL pública configurada: ${process.env.PUBLIC_BASE_URL ?? '(não definida)'}`);
    console.log(`Banco SQLite: ${dbPath}`);
  });
  let closing = false;
  const shutdown = () => {
    if (closing) return;
    closing = true;
    void app.close().finally(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
