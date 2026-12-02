import { createSign } from 'node:crypto';
import { readFileSync } from 'node:fs';

export const NOTIFICATION_LEVELS = ['normal', 'persistent', 'strong', 'extreme'];

export const DEFAULT_EVENT_LEVELS = {
  ALVO_ATINGIDO: 'extreme',
  PIX_GERADO: 'extreme',
  COMPRA_REALIZADA: 'strong',
  DISPONIBILIDADE_CONFIRMADA: 'persistent',
  PRIMEIRA_OBSERVACAO_DISPONIVEL: 'persistent',
  PERFIL_SESSAO_EXPIRADA: 'normal',
  COMPRA_FALHOU: 'strong',
};

export function resolveNotificationLevel({ eventType, product = null, settings = null, explicitLevel = null } = {}) {
  if (explicitLevel && NOTIFICATION_LEVELS.includes(explicitLevel)) {
    return explicitLevel;
  }
  const productOverride = product?.notificationLevel;
  if (productOverride && productOverride !== 'inherit' && NOTIFICATION_LEVELS.includes(productOverride)) {
    return productOverride;
  }
  const globalByEvent = settings?.notifications?.levels?.[eventType] ?? settings?.notifications?.[eventType];
  if (globalByEvent && NOTIFICATION_LEVELS.includes(globalByEvent)) {
    return globalByEvent;
  }
  return DEFAULT_EVENT_LEVELS[eventType] ?? 'normal';
}

function base64UrlEncode(input) {
  return Buffer.from(input).toString('base64url');
}

function createServiceAccountJwt({ clientEmail, privateKey, scope = 'https://www.googleapis.com/auth/firebase.messaging', nowSec = Math.floor(Date.now() / 1000) }) {
  const header = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const payload = base64UrlEncode(JSON.stringify({
    iss: clientEmail,
    scope,
    aud: 'https://oauth2.googleapis.com/token',
    iat: nowSec,
    exp: nowSec + 3600,
  }));
  const unsigned = `${header}.${payload}`;
  const signer = createSign('RSA-SHA256');
  signer.update(unsigned);
  signer.end();
  const signature = signer.sign(privateKey, 'base64url');
  return `${unsigned}.${signature}`;
}

export function loadFcmServiceAccount(filePath) {
  if (!filePath) return null;
  const raw = JSON.parse(readFileSync(filePath, 'utf8'));
  if (!raw?.client_email || !raw?.private_key || !raw?.project_id) {
    throw new Error('Arquivo service-account.json do Firebase incompleto (client_email, private_key e project_id são obrigatórios).');
  }
  return {
    projectId: String(raw.project_id),
    clientEmail: String(raw.client_email),
    privateKey: String(raw.private_key),
  };
}

export function createFcmClient({ serviceAccount = null, fetchImpl = fetch, now = () => Date.now() } = {}) {
  let cachedToken = null;
  let cachedTokenExpiresAt = 0;

  async function getAccessToken() {
    if (!serviceAccount) return null;
    if (cachedToken && now() < cachedTokenExpiresAt - 5 * 60_000) {
      return cachedToken;
    }
    const assertion = createServiceAccountJwt({
      clientEmail: serviceAccount.clientEmail,
      privateKey: serviceAccount.privateKey,
      nowSec: Math.floor(now() / 1000),
    });
    const body = new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    });
    const res = await fetchImpl('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      signal: AbortSignal.timeout(10_000),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || !json.access_token) {
      throw new Error(`Falha ao obter token OAuth2 para FCM (HTTP ${res.status}): ${json.error_description || json.error || 'erro desconhecido'}`);
    }
    cachedToken = json.access_token;
    cachedTokenExpiresAt = now() + (Number(json.expires_in) || 3600) * 1000;
    return cachedToken;
  }

  function serializeDataPayload(data) {
    const out = {};
    for (const [k, v] of Object.entries(data ?? {})) {
      if (v === undefined || v === null) continue;
      out[String(k)] = typeof v === 'string' ? v : JSON.stringify(v);
    }
    return out;
  }

  return {
    enabled: Boolean(serviceAccount),

    async sendToTokens(tokens, dataPayload) {
      const list = Array.isArray(tokens) ? tokens.filter(Boolean) : [];
      if (!serviceAccount || list.length === 0) {
        return { skipped: !serviceAccount, sent: 0, failed: 0, invalidTokens: [] };
      }

      const accessToken = await getAccessToken();
      const endpoint = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(serviceAccount.projectId)}/messages:send`;
      const data = serializeDataPayload(dataPayload);

      let sent = 0;
      let failed = 0;
      const invalidTokens = [];

      await Promise.all(list.map(async token => {
        try {
          const res = await fetchImpl(endpoint, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${accessToken}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              message: {
                token,
                android: {
                  priority: 'HIGH',
                },
                data,
              },
            }),
            signal: AbortSignal.timeout(10_000),
          });
          if (res.ok) {
            sent += 1;
            return;
          }
          failed += 1;
          const errBody = await res.json().catch(() => ({}));
          const fcmErrorCode = errBody?.error?.details?.find(d => d?.errorCode)?.errorCode ?? errBody?.error?.status ?? '';
          if (fcmErrorCode === 'UNREGISTERED' || fcmErrorCode === 'INVALID_ARGUMENT' || res.status === 404) {
            invalidTokens.push(token);
          }
        } catch {
          failed += 1;
        }
      }));

      return { skipped: false, sent, failed, invalidTokens };
    },
  };
}
