import { readFile, writeFile, mkdir, access } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { chromeProfile } from './profiles.mjs';

const DELTA_FIELDS = [
  'title', 'imageUrl', 'price', 'available', 'eligible', 'seller', 'sellerId',
  'delivery', 'freight', 'reputationLevel', 'powerSellerStatus', 'eligibilityReason',
  'error', 'observation',
];

export async function loadOrCreatePcId(dataDirectory) {
  await mkdir(dataDirectory, { recursive: true });
  const filePath = join(dataDirectory, 'pc-id.txt');
  try {
    const existing = (await readFile(filePath, 'utf8')).trim();
    if (existing && /^[a-zA-Z0-9._-]{4,100}$/.test(existing)) return existing;
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  const pcId = `pc-${randomUUID()}`;
  await writeFile(filePath, `${pcId}\n`, 'utf8');
  return pcId;
}

export async function collectProfilesStatus({ projectRoot, dataDirectory, service }) {
  const out = {};
  const entries = [
    ['amazonMonitor', 'amazon', 'monitor'],
    ['amazonPurchase', 'amazon', 'purchase'],
    ['mlMonitor', 'ml', 'monitor'],
    ['mlPurchase', 'ml', 'purchase'],
  ];
  const state = service.state();
  for (const [key, store, purpose] of entries) {
    const profile = chromeProfile(projectRoot, dataDirectory, store, purpose);
    const accStatus = state.accounts?.[profile.key]?.status;
    if (accStatus === 'open' || accStatus === 'opening') {
      out[key] = 'open';
      continue;
    }
    if (purpose === 'monitor' && state.shops?.[store]?.status === 'error') {
      out[key] = 'error';
      continue;
    }
    const profilePath = profile.userDataDir;
    const defaultDir = profilePath && profile.profileDirectory ? join(profilePath, profile.profileDirectory) : profilePath;
    try {
      await access(defaultDir);
      out[key] = 'configured';
    } catch {
      try {
        await access(profilePath);
        out[key] = 'configured';
      } catch {
        out[key] = 'unconfigured';
      }
    }
  }
  return out;
}

export class RuntimeDeltaBatcher {
  constructor({ pcId, authClient, debounceMs = 1500 } = {}) {
    this.pcId = pcId;
    this.authClient = authClient;
    this.debounceMs = debounceMs;
    this.lastSent = new Map();
    this.pending = new Map();
    this.timer = null;
    this.flushing = false;
  }

  queue(product) {
    if (!product?.id || !this.authClient?.authenticated) return false;
    const prev = this.lastSent.get(product.id);
    const diff = {};
    let changed = false;
    for (const field of DELTA_FIELDS) {
      const value = product[field] ?? null;
      if (!prev || prev[field] !== value) {
        diff[field] = value;
        changed = true;
      }
    }
    if (!changed) return false;

    const existingPending = this.pending.get(product.id) ?? { productId: product.id };
    Object.assign(existingPending, diff, {
      lastCheckedAt: product.lastCheckedAt ?? product.lastAttemptAt ?? new Date().toISOString(),
    });
    this.pending.set(product.id, existingPending);

    if (!this.timer) {
      this.timer = setTimeout(() => {
        this.timer = null;
        void this.flush();
      }, this.debounceMs);
      this.timer.unref?.();
    }
    return true;
  }

  async flush() {
    if (this.flushing || this.pending.size === 0 || !this.authClient?.authenticated) return null;
    this.flushing = true;
    const batch = [...this.pending.values()];
    this.pending.clear();
    try {
      const res = await this.authClient.sendRuntimeDeltas({ pcId: this.pcId, deltas: batch });
      if (res?.ok) {
        for (const item of batch) {
          const prev = this.lastSent.get(item.productId) ?? {};
          const next = { ...prev };
          for (const field of DELTA_FIELDS) {
            if (field in item) next[field] = item[field];
          }
          this.lastSent.set(item.productId, next);
        }
      }
      return res;
    } catch {
      // Em falha de rede, mantém último estado como não-confirmado para reenvio na próxima mudança
      return null;
    } finally {
      this.flushing = false;
    }
  }

  reset() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.pending.clear();
    this.lastSent.clear();
  }
}

export class VpsSseClient {
  constructor({ authClient, pcId, onEvent = () => {}, fetchImpl = null, initialReconnectMs = 1500, maxReconnectMs = 30_000, inactivityTimeoutMs = 70_000 } = {}) {
    this.authClient = authClient;
    this.pcId = pcId;
    this.onEvent = onEvent;
    this.fetchImpl = fetchImpl ?? authClient?.fetchImpl ?? fetch;
    this.initialReconnectMs = initialReconnectMs;
    this.maxReconnectMs = maxReconnectMs;
    this.inactivityTimeoutMs = inactivityTimeoutMs;
    this.running = false;
    this.controller = null;
    this.reconnectTimer = null;
    this.backoffMs = initialReconnectMs;
    this.connected = false;
  }

  start() {
    if (this.running || !this.authClient?.enabled || !this.authClient?.authenticated) return;
    this.running = true;
    this.backoffMs = this.initialReconnectMs;
    void this._connectLoop();
  }

  stop() {
    this.running = false;
    this.connected = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.controller) {
      this.controller.abort();
      this.controller = null;
    }
  }

  async _connectLoop() {
    while (this.running && this.authClient?.authenticated) {
      this.controller = new AbortController();
      try {
        const url = `${this.authClient.vpsUrl}/api/events/stream?pcId=${encodeURIComponent(this.pcId)}`;
        const res = await this.fetchImpl(url, {
          headers: {
            Authorization: `Bearer ${this.authClient.session.sessionToken}`,
            Accept: 'text/event-stream',
          },
          signal: this.controller.signal,
        });
        if (!res.ok || !res.body) {
          if (res.status === 401) {
            await this.authClient.handleRevoked().catch(() => {});
            this.stop();
            return;
          }
          throw new Error(`SSE HTTP ${res.status}`);
        }
        this.connected = true;
        this.backoffMs = this.initialReconnectMs;
        await this._readStream(res.body);
      } catch {
        this.connected = false;
      } finally {
        this.connected = false;
        this.controller = null;
      }

      if (!this.running || !this.authClient?.authenticated) break;
      const waitMs = this.backoffMs;
      this.backoffMs = Math.min(this.maxReconnectMs, this.backoffMs * 2);
      await new Promise(resolve => {
        this.reconnectTimer = setTimeout(() => {
          this.reconnectTimer = null;
          resolve();
        }, waitMs);
        this.reconnectTimer.unref?.();
      });
    }
  }

  async _readStream(body) {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let watchdog = null;
    const armWatchdog = () => {
      if (watchdog) clearTimeout(watchdog);
      if (!(this.inactivityTimeoutMs > 0)) return;
      watchdog = setTimeout(() => {
        watchdog = null;
        try { this.controller?.abort(); } catch {}
      }, this.inactivityTimeoutMs);
      watchdog.unref?.();
    };
    armWatchdog();
    try {
      while (this.running) {
        const { value, done } = await reader.read();
        if (done) break;
        armWatchdog();
        buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
        let idx;
        while ((idx = buffer.indexOf('\n\n')) !== -1) {
          const rawBlock = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          this._dispatchBlock(rawBlock);
        }
      }
    } finally {
      if (watchdog) clearTimeout(watchdog);
      try { reader.releaseLock(); } catch {}
    }
  }

  _dispatchBlock(rawBlock) {
    let eventName = 'message';
    const dataLines = [];
    for (const line of rawBlock.split(/\r?\n/)) {
      if (!line || line.startsWith(':')) continue;
      if (line.startsWith('event:')) eventName = line.slice(6).trim();
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
    }
    if (!dataLines.length) return;
    let payload;
    try {
      payload = JSON.parse(dataLines.join('\n'));
    } catch {
      payload = dataLines.join('\n');
    }
    try {
      this.onEvent(eventName, payload);
    } catch {}
  }
}

export function defaultPcName() {
  return hostname() || 'Computador Vigia';
}

export class HistorySyncTracker {
  constructor({ pcId, authClient } = {}) {
    this.pcId = pcId;
    this.authClient = authClient;
    this.syncedAvailabilityIds = new Set();
    this.syncedOrderUpdatedAt = new Map();
    this.syncing = false;
  }

  async syncFromRegistry(registry) {
    if (this.syncing || !this.authClient?.authenticated || this.authClient.offlineMode) return null;
    const allHistory = Array.isArray(registry?.availabilityHistory) ? registry.availabilityHistory : [];
    const allOrders = Array.isArray(registry?.purchaseOrders) ? registry.purchaseOrders : [];

    const unsyncedHistory = allHistory
      .filter(h => h?.id && !this.syncedAvailabilityIds.has(h.id))
      .slice(-200);

    const unsyncedOrders = allOrders
      .filter(o => o?.id && this.syncedOrderUpdatedAt.get(o.id) !== (o.updatedAt ?? o.createdAt ?? ''))
      .slice(-50);

    if (!unsyncedHistory.length && !unsyncedOrders.length) return null;

    this.syncing = true;
    try {
      const res = await this.authClient.syncHistoryAndOrders({
        pcId: this.pcId,
        availabilityEntries: unsyncedHistory,
        purchaseOrders: unsyncedOrders,
      });
      if (res?.ok) {
        for (const h of unsyncedHistory) this.syncedAvailabilityIds.add(h.id);
        for (const o of unsyncedOrders) this.syncedOrderUpdatedAt.set(o.id, o.updatedAt ?? o.createdAt ?? '');
      }
      return res;
    } catch {
      return null;
    } finally {
      this.syncing = false;
    }
  }

  markRemoteOrders(orders = []) {
    for (const o of orders) {
      if (o?.id) this.syncedOrderUpdatedAt.set(o.id, o.updatedAt ?? o.createdAt ?? '');
    }
  }

  reset() {
    this.syncedAvailabilityIds.clear();
    this.syncedOrderUpdatedAt.clear();
  }
}
