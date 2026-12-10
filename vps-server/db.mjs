import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { createHash, randomBytes, randomUUID } from 'node:crypto';

export function normalizeEmail(email) {
  return String(email ?? '').trim().toLowerCase();
}

export function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

export function hashToken(token) {
  return createHash('sha256').update(String(token)).digest('hex');
}

export function openDatabase(dbPath) {
  if (dbPath !== ':memory:') {
    mkdirSync(dirname(dbPath), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS allowed_emails (
      email TEXT PRIMARY KEY,
      role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin', 'user')),
      note TEXT NOT NULL DEFAULT '',
      added_at TEXT NOT NULL,
      added_by TEXT NOT NULL DEFAULT 'system'
    );

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      google_sub TEXT UNIQUE NOT NULL,
      email TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL DEFAULT '',
      picture TEXT NOT NULL DEFAULT '',
      role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin', 'user')),
      created_at TEXT NOT NULL,
      last_login_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      device_label TEXT NOT NULL DEFAULT '',
      device_type TEXT NOT NULL DEFAULT 'desktop',
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS user_data (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      products_json TEXT NOT NULL DEFAULT '[]',
      settings_json TEXT NOT NULL DEFAULT '{}',
      version INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS oauth_states (
      state TEXT PRIMARY KEY,
      code_verifier TEXT NOT NULL,
      callback_url TEXT NOT NULL,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS auth_codes (
      code TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS pc_devices (
      pc_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL DEFAULT '',
      app_version TEXT NOT NULL DEFAULT '',
      profiles_status_json TEXT NOT NULL DEFAULT '{}',
      last_seen_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS pairing_tokens (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      pc_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      used_at TEXT
    );

    CREATE TABLE IF NOT EXISTS paired_devices (
      device_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      pc_id TEXT NOT NULL,
      session_token_hash TEXT NOT NULL,
      device_name TEXT NOT NULL DEFAULT '',
      platform TEXT NOT NULL DEFAULT 'android',
      fcm_token TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL,
      revoked_at TEXT
    );

    CREATE TABLE IF NOT EXISTS monitoring_state (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      running INTEGER NOT NULL DEFAULT 0,
      interval_seconds INTEGER NOT NULL DEFAULT 30 CHECK (interval_seconds >= 1),
      epoch_ms INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      updated_by TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS product_runtime_state (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      product_id TEXT NOT NULL,
      price REAL,
      available INTEGER,
      eligible INTEGER,
      seller TEXT,
      delivery TEXT,
      freight REAL,
      error TEXT,
      observation TEXT,
      last_checked_at TEXT,
      reported_by_pc_id TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL,
      PRIMARY KEY (user_id, product_id)
    );

    CREATE TABLE IF NOT EXISTS purchase_claims (
      claim_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      product_id TEXT NOT NULL,
      pc_id TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('in_progress', 'completed', 'pix_pending', 'failed')),
      details_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      lease_expires_at TEXT NOT NULL,
      finished_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_purchase_claims_lookup
      ON purchase_claims (user_id, product_id, status, created_at DESC);

    CREATE TABLE IF NOT EXISTS notification_events (
      event_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      product_id TEXT,
      event_type TEXT NOT NULL,
      dedupe_key TEXT NOT NULL,
      payload_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_notification_events_dedupe
      ON notification_events (user_id, dedupe_key, created_at DESC);

    CREATE TABLE IF NOT EXISTS availability_history (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      entry_id TEXT NOT NULL,
      product_id TEXT NOT NULL,
      event_type TEXT NOT NULL DEFAULT '',
      at TEXT NOT NULL,
      entry_json TEXT NOT NULL,
      PRIMARY KEY (user_id, entry_id)
    );

    CREATE INDEX IF NOT EXISTS idx_availability_history_lookup
      ON availability_history (user_id, product_id, at DESC);

    CREATE TABLE IF NOT EXISTS purchase_orders (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      order_id TEXT NOT NULL,
      pc_id TEXT NOT NULL DEFAULT '',
      store TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      order_json TEXT NOT NULL,
      PRIMARY KEY (user_id, order_id)
    );

    CREATE INDEX IF NOT EXISTS idx_purchase_orders_lookup
      ON purchase_orders (user_id, updated_at DESC);
  `);

  // Migração segura para bancos SQLite já existentes antes da Fase 1 Android
  try {
    db.exec("ALTER TABLE sessions ADD COLUMN device_type TEXT NOT NULL DEFAULT 'desktop'");
  } catch {}
  try {
    db.exec("ALTER TABLE auth_codes ADD COLUMN device_type TEXT NOT NULL DEFAULT 'desktop'");
  } catch {}
  for (const col of ['title TEXT', 'image_url TEXT', 'seller_id TEXT', 'reputation_level TEXT', 'power_seller_status TEXT', 'eligibility_reason TEXT']) {
    try { db.exec(`ALTER TABLE product_runtime_state ADD COLUMN ${col}`); } catch {}
  }
  try {
    db.exec("ALTER TABLE pc_devices ADD COLUMN last_cycle_at_json TEXT NOT NULL DEFAULT '{}'");
  } catch {}
  try {
    db.exec("ALTER TABLE oauth_states ADD COLUMN client_challenge TEXT NOT NULL DEFAULT ''");
  } catch {}
  try {
    db.exec("ALTER TABLE auth_codes ADD COLUMN client_challenge TEXT NOT NULL DEFAULT ''");
  } catch {}
  try {
    db.exec("ALTER TABLE pc_devices ADD COLUMN monitoring_running INTEGER NOT NULL DEFAULT 0");
  } catch {}
  try {
    db.exec("ALTER TABLE pc_devices ADD COLUMN shops_status_json TEXT NOT NULL DEFAULT '{}'");
  } catch {}
  const msTableSql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'monitoring_state'").get()?.sql ?? '';
  if (msTableSql.includes('interval_seconds >= 15')) {
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(`
        CREATE TABLE monitoring_state_new (
          user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
          running INTEGER NOT NULL DEFAULT 0,
          interval_seconds INTEGER NOT NULL DEFAULT 30 CHECK (interval_seconds >= 1),
          epoch_ms INTEGER NOT NULL DEFAULT 0,
          updated_at TEXT NOT NULL,
          updated_by TEXT NOT NULL DEFAULT ''
        );
        INSERT INTO monitoring_state_new (user_id, running, interval_seconds, epoch_ms, updated_at, updated_by)
        SELECT user_id, running, interval_seconds, epoch_ms, updated_at, updated_by FROM monitoring_state;
        DROP TABLE monitoring_state;
        ALTER TABLE monitoring_state_new RENAME TO monitoring_state;
        COMMIT;
      `);
    } catch (err) {
      try { db.exec('ROLLBACK'); } catch {}
      throw err;
    }
  }

  const nowIso = () => new Date().toISOString();

  return {
    raw: db,
    close() {
      db.close();
    },

    seedAdmins(emails) {
      const stmt = db.prepare(`
        INSERT INTO allowed_emails (email, role, note, added_at, added_by)
        VALUES (?, 'admin', 'Admin inicial (.env)', ?, 'env')
        ON CONFLICT(email) DO UPDATE SET role = 'admin'
      `);
      const now = nowIso();
      for (const raw of emails) {
        const email = normalizeEmail(raw);
        if (isValidEmail(email)) {
          stmt.run(email, now);
        }
      }
    },

    getAllowedEmail(email) {
      const normalized = normalizeEmail(email);
      return db.prepare('SELECT email, role, note, added_at, added_by FROM allowed_emails WHERE email = ?').get(normalized) ?? null;
    },

    listAllowedEmails() {
      return db.prepare(`
        SELECT
          a.email,
          a.role,
          a.note,
          a.added_at AS addedAt,
          a.added_by AS addedBy,
          u.id AS userId,
          u.name,
          u.picture,
          u.last_login_at AS lastLoginAt
        FROM allowed_emails a
        LEFT JOIN users u ON u.email = a.email
        ORDER BY a.role ASC, a.email ASC
      `).all();
    },

    addAllowedEmail(email, { role = 'user', note = '', addedBy = 'admin' } = {}) {
      const normalized = normalizeEmail(email);
      if (!isValidEmail(normalized)) throw new Error('E-mail inválido.');
      if (role !== 'admin' && role !== 'user') throw new Error('Papel inválido (use admin ou user).');
      const now = nowIso();
      db.prepare(`
        INSERT INTO allowed_emails (email, role, note, added_at, added_by)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(email) DO UPDATE SET role = excluded.role, note = excluded.note
      `).run(normalized, role, String(note ?? '').trim().slice(0, 200), now, addedBy);
      db.prepare('UPDATE users SET role = ? WHERE email = ?').run(role, normalized);
      return this.getAllowedEmail(normalized);
    },

    removeAllowedEmail(email) {
      const normalized = normalizeEmail(email);
      const user = db.prepare('SELECT id FROM users WHERE email = ?').get(normalized);
      if (user) {
        db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id);
        db.prepare('DELETE FROM auth_codes WHERE user_id = ?').run(user.id);
      }
      const result = db.prepare('DELETE FROM allowed_emails WHERE email = ?').run(normalized);
      return result.changes > 0;
    },

    upsertUser({ googleSub, email, name, picture, role }) {
      const normalized = normalizeEmail(email);
      const now = nowIso();
      const existing = db.prepare('SELECT id FROM users WHERE google_sub = ? OR email = ?').get(googleSub, normalized);
      if (existing) {
        db.prepare(`
          UPDATE users
          SET google_sub = ?, email = ?, name = ?, picture = ?, role = ?, last_login_at = ?
          WHERE id = ?
        `).run(googleSub, normalized, name ?? '', picture ?? '', role, now, existing.id);
        return this.getUserById(existing.id);
      }
      const id = randomUUID();
      db.prepare(`
        INSERT INTO users (id, google_sub, email, name, picture, role, created_at, last_login_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(id, googleSub, normalized, name ?? '', picture ?? '', role, now, now);
      return this.getUserById(id);
    },

    getUserByEmail(email) {
      const normalized = normalizeEmail(email);
      return db.prepare(`
        SELECT id, google_sub AS googleSub, email, name, picture, role, created_at AS createdAt, last_login_at AS lastLoginAt
        FROM users WHERE email = ?
      `).get(normalized) ?? null;
    },

    getUserById(id) {
      const row = db.prepare(`
        SELECT id, google_sub AS googleSub, email, name, picture, role, created_at AS createdAt, last_login_at AS lastLoginAt
        FROM users WHERE id = ?
      `).get(id);
      return row ?? null;
    },

    createOAuthState({ codeVerifier, callbackUrl, clientChallenge = '', ttlSeconds = 600 }) {
      const state = randomBytes(24).toString('base64url');
      const now = Date.now();
      const safeChallenge = String(clientChallenge ?? '').trim().slice(0, 128);
      db.prepare('DELETE FROM oauth_states WHERE expires_at < ?').run(new Date(now).toISOString());
      db.prepare(`
        DELETE FROM oauth_states
        WHERE state IN (
          SELECT state FROM oauth_states
          ORDER BY created_at DESC
          LIMIT -1 OFFSET 499
        )
      `).run();
      db.prepare(`
        INSERT INTO oauth_states (state, code_verifier, callback_url, client_challenge, created_at, expires_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(state, codeVerifier, callbackUrl, safeChallenge, new Date(now).toISOString(), new Date(now + ttlSeconds * 1000).toISOString());
      return state;
    },

    consumeOAuthState(state) {
      const row = db.prepare('SELECT state, code_verifier AS codeVerifier, callback_url AS callbackUrl, client_challenge AS clientChallenge, expires_at AS expiresAt FROM oauth_states WHERE state = ?').get(state);
      if (!row) return null;
      db.prepare('DELETE FROM oauth_states WHERE state = ?').run(state);
      if (Date.parse(row.expiresAt) < Date.now()) return null;
      return row;
    },

    createAuthCode(userId, options = {}) {
      const ttlSeconds = typeof options === 'number' ? options : (options?.ttlSeconds ?? 60);
      const safeType = options?.deviceType === 'android' ? 'android' : 'desktop';
      const safeChallenge = String(options?.clientChallenge ?? '').trim().slice(0, 128);
      const code = randomBytes(32).toString('base64url');
      const now = Date.now();
      db.prepare('DELETE FROM auth_codes WHERE expires_at < ?').run(new Date(now).toISOString());
      db.prepare(`
        INSERT INTO auth_codes (code, user_id, device_type, client_challenge, created_at, expires_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(code, userId, safeType, safeChallenge, new Date(now).toISOString(), new Date(now + ttlSeconds * 1000).toISOString());
      return code;
    },

    consumeAuthCode(code) {
      const row = db.prepare('SELECT code, user_id AS userId, device_type AS deviceType, client_challenge AS clientChallenge, expires_at AS expiresAt FROM auth_codes WHERE code = ?').get(code);
      if (!row) return null;
      db.prepare('DELETE FROM auth_codes WHERE code = ?').run(code);
      if (Date.parse(row.expiresAt) < Date.now()) return null;
      return {
        userId: row.userId,
        deviceType: row.deviceType === 'android' ? 'android' : 'desktop',
        clientChallenge: row.clientChallenge || '',
      };
    },

    createSession(userId, { ttlDays = 30, deviceLabel = '', deviceType = 'desktop' } = {}) {
      const token = randomBytes(32).toString('base64url');
      const tokenHash = hashToken(token);
      const safeType = deviceType === 'android' ? 'android' : 'desktop';
      const now = Date.now();
      const expiresAt = new Date(now + ttlDays * 24 * 60 * 60 * 1000).toISOString();
      const nowStr = new Date(now).toISOString();
      db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(nowStr);
      db.prepare(`
        INSERT INTO sessions (token_hash, user_id, device_label, device_type, created_at, expires_at, last_seen_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(tokenHash, userId, String(deviceLabel).slice(0, 100), safeType, nowStr, expiresAt, nowStr);
      return { token, tokenHash, deviceType: safeType, expiresAt };
    },

    validateSession(token) {
      if (!token) return null;
      const tokenHash = hashToken(token);
      const row = db.prepare(`
        SELECT s.token_hash AS tokenHash, s.user_id AS userId, s.device_label AS deviceLabel,
               s.device_type AS deviceType, s.expires_at AS expiresAt,
               u.id, u.email, u.name, u.picture, u.role, u.last_login_at AS lastLoginAt
        FROM sessions s
        JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = ?
      `).get(tokenHash);
      if (!row) return null;
      if (Date.parse(row.expiresAt) < Date.now()) {
        db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
        return null;
      }
      const allowed = this.getAllowedEmail(row.email);
      if (!allowed) {
        db.prepare('DELETE FROM sessions WHERE user_id = ?').run(row.userId);
        return null;
      }
      const now = nowIso();
      db.prepare('UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?').run(now, tokenHash);
      const deviceType = row.deviceType === 'android' ? 'android' : 'desktop';
      let pairedDevice = null;
      if (deviceType === 'android') {
        pairedDevice = db.prepare(`
          SELECT device_id AS deviceId, pc_id AS pcId, device_name AS deviceName, platform, fcm_token AS fcmToken, created_at AS createdAt
          FROM paired_devices
          WHERE session_token_hash = ? AND revoked_at IS NULL
        `).get(tokenHash) ?? null;
        if (pairedDevice) {
          db.prepare('UPDATE paired_devices SET last_seen_at = ? WHERE device_id = ?').run(now, pairedDevice.deviceId);
        }
      }
      return {
        tokenHash,
        deviceLabel: row.deviceLabel,
        deviceType,
        paired: deviceType === 'desktop' ? true : Boolean(pairedDevice),
        pairedDevice,
        user: {
          id: row.id,
          email: row.email,
          name: row.name,
          picture: row.picture,
          role: allowed.role,
          lastLoginAt: row.lastLoginAt,
        },
      };
    },

    revokeSession(token) {
      if (!token) return false;
      const tokenHash = hashToken(token);
      db.prepare("UPDATE paired_devices SET revoked_at = ?, fcm_token = '' WHERE session_token_hash = ? AND revoked_at IS NULL").run(nowIso(), tokenHash);
      const res = db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
      return res.changes > 0;
    },

    getUserData(userId) {
      const row = db.prepare('SELECT products_json AS productsJson, settings_json AS settingsJson, version, updated_at AS updatedAt FROM user_data WHERE user_id = ?').get(userId);
      if (!row) {
        return { exists: false, products: [], settings: null, version: 0, updatedAt: null };
      }
      return {
        exists: true,
        products: JSON.parse(row.productsJson),
        settings: JSON.parse(row.settingsJson),
        version: row.version,
        updatedAt: row.updatedAt,
      };
    },

    saveUserData(userId, { products, settings, baseVersion = null }) {
      const now = nowIso();
      const productsJson = JSON.stringify(Array.isArray(products) ? products : []);
      const settingsJson = JSON.stringify(settings && typeof settings === 'object' ? settings : {});
      const existing = db.prepare('SELECT version FROM user_data WHERE user_id = ?').get(userId);
      const currentVersion = existing ? existing.version : 0;
      if (baseVersion !== null && baseVersion !== undefined && Number(baseVersion) !== currentVersion) {
        return {
          conflict: true,
          currentVersion,
          data: this.getUserData(userId),
        };
      }
      if (existing) {
        const nextVersion = existing.version + 1;
        db.prepare(`
          UPDATE user_data
          SET products_json = ?, settings_json = ?, version = ?, updated_at = ?
          WHERE user_id = ?
        `).run(productsJson, settingsJson, nextVersion, now, userId);
        return { conflict: false, version: nextVersion, updatedAt: now };
      }
      db.prepare(`
        INSERT INTO user_data (user_id, products_json, settings_json, version, updated_at)
        VALUES (?, ?, ?, 1, ?)
      `).run(userId, productsJson, settingsJson, now);
      return { conflict: false, version: 1, updatedAt: now };
    },

    // --- PCs & Heartbeat ---

    upsertPcHeartbeat(userId, { pcId, name = '', appVersion = '', profilesStatus = {}, lastCycleAt = null, monitoringRunning = null, shopsStatus = null }) {
      const safePcId = String(pcId ?? '').trim().slice(0, 100);
      if (!safePcId) throw new Error('pcId é obrigatório.');
      const now = nowIso();
      const safeName = String(name ?? '').trim().slice(0, 100);
      const safeVersion = String(appVersion ?? '').trim().slice(0, 40);
      const profilesJson = JSON.stringify(profilesStatus && typeof profilesStatus === 'object' ? profilesStatus : {});
      const sanitizeLastCycle = (obj) => {
        if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
        const clean = {};
        for (const k of ['amazon', 'ml']) {
          if (typeof obj[k] === 'string' && obj[k].trim()) clean[k] = obj[k].trim().slice(0, 60);
        }
        return JSON.stringify(clean);
      };
      const sanitizeShopsStatus = (obj) => {
        if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
        const clean = {};
        for (const k of ['amazon', 'ml']) {
          if (obj[k] && typeof obj[k] === 'object') {
            clean[k] = {
              status: String(obj[k].status ?? 'stopped').slice(0, 30),
              message: String(obj[k].message ?? '').slice(0, 200),
            };
          }
        }
        return JSON.stringify(clean);
      };
      const existing = db.prepare('SELECT pc_id, user_id AS userId, profiles_status_json AS profilesStatusJson, last_cycle_at_json AS lastCycleAtJson, monitoring_running AS monitoringRunning, shops_status_json AS shopsStatusJson, last_seen_at AS lastSeenAt FROM pc_devices WHERE pc_id = ?').get(safePcId);
      if (existing && existing.userId !== userId) {
        throw new Error('Este pcId pertence a outro usuário.');
      }
      const lastCycleJson = sanitizeLastCycle(lastCycleAt) ?? existing?.lastCycleAtJson ?? '{}';
      const shopsStatusJson = sanitizeShopsStatus(shopsStatus) ?? existing?.shopsStatusJson ?? '{}';
      const nextRunningFlag = typeof monitoringRunning === 'boolean' ? (monitoringRunning ? 1 : 0) : (existing?.monitoringRunning ?? 0);
      const wasOnline = existing ? (Date.now() - Date.parse(existing.lastSeenAt)) <= 90_000 : false;
      const profilesChanged = !existing || existing.profilesStatusJson !== profilesJson || existing.shopsStatusJson !== shopsStatusJson || existing.monitoringRunning !== nextRunningFlag;
      if (existing) {
        db.prepare(`
          UPDATE pc_devices
          SET name = ?, app_version = ?, profiles_status_json = ?, last_cycle_at_json = ?, monitoring_running = ?, shops_status_json = ?, last_seen_at = ?
          WHERE pc_id = ?
        `).run(safeName || safePcId, safeVersion, profilesJson, lastCycleJson, nextRunningFlag, shopsStatusJson, now, safePcId);
      } else {
        const countRow = db.prepare('SELECT COUNT(*) AS count FROM pc_devices WHERE user_id = ?').get(userId);
        if ((countRow?.count ?? 0) >= 20) {
          throw new Error('Limite máximo de 20 computadores por conta atingido.');
        }
        db.prepare(`
          INSERT INTO pc_devices (pc_id, user_id, name, app_version, profiles_status_json, last_cycle_at_json, monitoring_running, shops_status_json, last_seen_at, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(safePcId, userId, safeName || safePcId, safeVersion, profilesJson, lastCycleJson, nextRunningFlag, shopsStatusJson, now, now);
      }
      // Remove registros antigos OFFLINE há mais de 7 dias com o mesmo nome (evita apagar outro PC em oscilações rápidas)
      if (safeName) {
        const staleCutoff = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
        db.prepare(`
          DELETE FROM pc_devices
          WHERE user_id = ? AND pc_id != ? AND LOWER(name) = LOWER(?) AND last_seen_at < ?
        `).run(userId, safePcId, safeName, staleCutoff);
      }
      const reconciled = typeof monitoringRunning === 'boolean' ? this.reconcileStaleRunningState(userId) : { reconciled: false };
      return {
        pcId: safePcId,
        becameOnline: !wasOnline,
        profilesChanged,
        reconciledRunning: reconciled.reconciled,
        pcs: this.listPcs(userId),
        schedule: reconciled.schedule ?? this.computeMonitoringSchedule(userId),
      };
    },

    listPcs(userId, { onlineWindowMs = 90_000, nowMs = Date.now() } = {}) {
      const rows = db.prepare(`
        SELECT pc_id AS pcId, name, app_version AS appVersion, profiles_status_json AS profilesStatusJson,
               last_cycle_at_json AS lastCycleAtJson, monitoring_running AS monitoringRunning,
               shops_status_json AS shopsStatusJson, last_seen_at AS lastSeenAt, created_at AS createdAt
        FROM pc_devices
        WHERE user_id = ?
        ORDER BY created_at ASC, pc_id ASC
      `).all(userId);
      return rows.map(row => {
        const lastSeenMs = Date.parse(row.lastSeenAt);
        const online = Number.isFinite(lastSeenMs) && (nowMs - lastSeenMs) <= onlineWindowMs;
        let profilesStatus = {};
        try { profilesStatus = JSON.parse(row.profilesStatusJson); } catch {}
        let lastCycleAt = {};
        try { lastCycleAt = JSON.parse(row.lastCycleAtJson || '{}'); } catch {}
        let shopsStatus = {};
        try { shopsStatus = JSON.parse(row.shopsStatusJson || '{}'); } catch {}
        return {
          pcId: row.pcId,
          name: row.name,
          appVersion: row.appVersion,
          profilesStatus,
          lastCycleAt,
          monitoringRunning: Boolean(row.monitoringRunning),
          shopsStatus,
          online,
          lastSeenAt: row.lastSeenAt,
          createdAt: row.createdAt,
        };
      });
    },

    reconcileStaleRunningState(userId, { graceMs = 20_000, nowMs = Date.now() } = {}) {
      const state = this.getMonitoringStateRow(userId);
      if (!state.running) return { reconciled: false };
      if (state.epochMs && (nowMs - state.epochMs) < graceMs) return { reconciled: false };
      const onlinePcs = this.listPcs(userId, { nowMs }).filter(pc => pc.online);
      if (onlinePcs.length === 0) return { reconciled: false };
      if (onlinePcs.some(pc => pc.monitoringRunning)) return { reconciled: false };
      const schedule = this.setMonitoringState(userId, { running: false, updatedBy: 'system-reconcile' });
      return { reconciled: true, schedule };
    },

    // --- Controle de Monitoramento e Defasagem Multi-PC ---

    getMonitoringStateRow(userId) {
      const row = db.prepare(`
        SELECT running, interval_seconds AS intervalSeconds, epoch_ms AS epochMs, updated_at AS updatedAt, updated_by AS updatedBy
        FROM monitoring_state
        WHERE user_id = ?
      `).get(userId);
      if (!row) {
        return { running: false, intervalSeconds: 30, epochMs: 0, updatedAt: null, updatedBy: '' };
      }
      return {
        running: Boolean(row.running),
        intervalSeconds: row.intervalSeconds,
        epochMs: row.epochMs,
        updatedAt: row.updatedAt,
        updatedBy: row.updatedBy,
      };
    },

    computeMonitoringSchedule(userId, { onlineWindowMs = 90_000, nowMs = Date.now() } = {}) {
      const state = this.getMonitoringStateRow(userId);
      const onlinePcs = this.listPcs(userId, { onlineWindowMs, nowMs }).filter(pc => pc.online);
      const activePcCount = onlinePcs.length;
      const intervalMs = state.intervalSeconds * 1000;
      const effectiveIntervalMs = activePcCount > 0 ? Math.floor(intervalMs / activePcCount) : intervalMs;
      const slots = onlinePcs.map((pc, slotIndex) => ({
        pcId: pc.pcId,
        name: pc.name,
        slotIndex,
        offsetMs: Math.floor((slotIndex / activePcCount) * intervalMs),
      }));
      return {
        running: state.running,
        intervalSeconds: state.intervalSeconds,
        intervalMs,
        epochMs: state.epochMs,
        updatedAt: state.updatedAt,
        updatedBy: state.updatedBy,
        activePcCount,
        effectiveIntervalMs,
        slots,
      };
    },

    setMonitoringState(userId, { running, intervalSeconds, updatedBy = '', role = null } = {}) {
      const current = this.getMonitoringStateRow(userId);
      const nextRunning = typeof running === 'boolean' ? running : current.running;
      let nextInterval = current.intervalSeconds;
      if (intervalSeconds !== undefined && intervalSeconds !== null) {
        const parsed = Number(intervalSeconds);
        const effectiveRole = role ?? this.getUserById(userId)?.role ?? 'user';
        const isAdmin = effectiveRole === 'admin';
        if (isAdmin) {
          if (!Number.isInteger(parsed) || parsed < 1 || parsed > 86400) {
            throw new Error('O intervalo de monitoramento deve ser um número inteiro a partir de 1 segundo.');
          }
        } else if (!Number.isInteger(parsed) || parsed < 15 || parsed > 120) {
          throw new Error('O intervalo de monitoramento deve ser um número inteiro entre 15 e 120 segundos.');
        }
        nextInterval = parsed;
      }
      const nowMs = Date.now();
      const nowStr = new Date(nowMs).toISOString();
      const shouldResetEpoch = (nextRunning && !current.running) || nextInterval !== current.intervalSeconds || !current.epochMs;
      const nextEpochMs = shouldResetEpoch ? nowMs : current.epochMs;
      db.prepare(`
        INSERT INTO monitoring_state (user_id, running, interval_seconds, epoch_ms, updated_at, updated_by)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(user_id) DO UPDATE SET
          running = excluded.running,
          interval_seconds = excluded.interval_seconds,
          epoch_ms = excluded.epoch_ms,
          updated_at = excluded.updated_at,
          updated_by = excluded.updated_by
      `).run(userId, nextRunning ? 1 : 0, nextInterval, nextEpochMs, nowStr, String(updatedBy).slice(0, 100));
      let settingsSynced = false;
      if (nextInterval !== current.intervalSeconds) {
        const ud = this.getUserData(userId);
        if (ud.exists) {
          const nextSettings = {
            ...(ud.settings && typeof ud.settings === 'object' ? ud.settings : {}),
            monitoring: {
              ...(ud.settings?.monitoring && typeof ud.settings.monitoring === 'object' ? ud.settings.monitoring : {}),
              intervalSeconds: nextInterval,
            },
          };
          this.saveUserData(userId, { products: ud.products, settings: nextSettings });
          settingsSynced = true;
        }
      }
      return { ...this.computeMonitoringSchedule(userId, { nowMs }), settingsSynced };
    },

    // --- Pareamento QR Code e Dispositivos Móveis ---

    createPairingToken(userId, pcId, { ttlSeconds = 120 } = {}) {
      const safePcId = String(pcId ?? '').trim().slice(0, 100);
      if (!safePcId) throw new Error('pcId é obrigatório para gerar QR Code.');
      const token = randomBytes(24).toString('base64url');
      const tokenHash = hashToken(token);
      const now = Date.now();
      const nowStr = new Date(now).toISOString();
      const expiresAt = new Date(now + ttlSeconds * 1000).toISOString();
      db.prepare('DELETE FROM pairing_tokens WHERE expires_at < ? OR used_at IS NOT NULL').run(nowStr);
      db.prepare(`
        INSERT INTO pairing_tokens (token_hash, user_id, pc_id, created_at, expires_at, used_at)
        VALUES (?, ?, ?, ?, ?, NULL)
      `).run(tokenHash, userId, safePcId, nowStr, expiresAt);
      return { token, expiresAt };
    },

    redeemPairingToken({ token, userId, sessionTokenHash, deviceName = '', platform = 'android', fcmToken = '' }) {
      const rawToken = String(token ?? '').trim();
      if (!rawToken) return { ok: false, code: 'INVALID_TOKEN', error: 'Token de pareamento ausente.' };
      const tokenHash = hashToken(rawToken);
      const now = nowIso();
      db.exec('BEGIN IMMEDIATE');
      try {
        const row = db.prepare(`
          SELECT token_hash AS tokenHash, user_id AS userId, pc_id AS pcId, expires_at AS expiresAt, used_at AS usedAt
          FROM pairing_tokens
          WHERE token_hash = ?
        `).get(tokenHash);
        if (!row) {
          db.exec('ROLLBACK');
          return { ok: false, code: 'INVALID_TOKEN', error: 'QR Code inválido ou não encontrado.' };
        }
        if (row.usedAt) {
          db.exec('ROLLBACK');
          return { ok: false, code: 'TOKEN_USED', error: 'Este QR Code já foi utilizado. Gere um novo no computador.' };
        }
        if (Date.parse(row.expiresAt) < Date.now()) {
          db.exec('ROLLBACK');
          return { ok: false, code: 'TOKEN_EXPIRED', error: 'QR Code expirado. Gere um novo no computador.' };
        }
        if (row.userId !== userId) {
          db.exec('ROLLBACK');
          return { ok: false, code: 'USER_MISMATCH', error: 'A conta Google no celular precisa ser a mesma logada no computador.' };
        }
        db.prepare('UPDATE pairing_tokens SET used_at = ? WHERE token_hash = ?').run(now, tokenHash);

        const existingDevice = db.prepare(`
          SELECT device_id AS deviceId FROM paired_devices
          WHERE session_token_hash = ? AND revoked_at IS NULL
        `).get(sessionTokenHash);

        const safeName = String(deviceName ?? '').trim().slice(0, 100) || 'Dispositivo Android';
        const safePlatform = String(platform ?? 'android').trim().slice(0, 30) || 'android';
        const safeFcm = String(fcmToken ?? '').trim().slice(0, 512);
        let deviceId;
        if (existingDevice) {
          deviceId = existingDevice.deviceId;
          db.prepare(`
            UPDATE paired_devices
            SET pc_id = ?, device_name = ?, platform = ?, fcm_token = COALESCE(NULLIF(?, ''), fcm_token), last_seen_at = ?
            WHERE device_id = ?
          `).run(row.pcId, safeName, safePlatform, safeFcm, now, deviceId);
        } else {
          deviceId = randomUUID();
          db.prepare(`
            INSERT INTO paired_devices (device_id, user_id, pc_id, session_token_hash, device_name, platform, fcm_token, created_at, last_seen_at, revoked_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
          `).run(deviceId, userId, row.pcId, sessionTokenHash, safeName, safePlatform, safeFcm, now, now);
        }
        db.exec('COMMIT');
        return {
          ok: true,
          device: {
            deviceId,
            pcId: row.pcId,
            deviceName: safeName,
            platform: safePlatform,
            createdAt: now,
          },
        };
      } catch (err) {
        try { db.exec('ROLLBACK'); } catch {}
        throw err;
      }
    },

    listPairedDevices(userId) {
      return db.prepare(`
        SELECT device_id AS deviceId, pc_id AS pcId, device_name AS deviceName, platform,
               CASE WHEN fcm_token != '' THEN 1 ELSE 0 END AS hasFcmToken,
               created_at AS createdAt, last_seen_at AS lastSeenAt
        FROM paired_devices
        WHERE user_id = ? AND revoked_at IS NULL
        ORDER BY created_at DESC
      `).all(userId).map(row => ({
        ...row,
        hasFcmToken: Boolean(row.hasFcmToken),
      }));
    },

    updatePairedDeviceFcmToken(sessionTokenHash, fcmToken) {
      const safeFcm = String(fcmToken ?? '').trim().slice(0, 512);
      const res = db.prepare(`
        UPDATE paired_devices
        SET fcm_token = ?, last_seen_at = ?
        WHERE session_token_hash = ? AND revoked_at IS NULL
      `).run(safeFcm, nowIso(), sessionTokenHash);
      return res.changes > 0;
    },

    clearFcmToken(fcmToken) {
      if (!fcmToken) return;
      db.prepare("UPDATE paired_devices SET fcm_token = '' WHERE fcm_token = ?").run(String(fcmToken));
    },

    listActiveFcmTokens(userId) {
      return db.prepare(`
        SELECT DISTINCT fcm_token AS fcmToken
        FROM paired_devices
        WHERE user_id = ? AND revoked_at IS NULL AND fcm_token != ''
      `).all(userId).map(r => r.fcmToken);
    },

    revokePairedDevice(userId, deviceId) {
      const row = db.prepare(`
        SELECT device_id AS deviceId, session_token_hash AS sessionTokenHash
        FROM paired_devices
        WHERE user_id = ? AND device_id = ? AND revoked_at IS NULL
      `).get(userId, String(deviceId ?? ''));
      if (!row) return null;
      const now = nowIso();
      db.prepare("UPDATE paired_devices SET revoked_at = ?, fcm_token = '' WHERE device_id = ?").run(now, row.deviceId);
      db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(row.sessionTokenHash);
      return { deviceId: row.deviceId, sessionTokenHash: row.sessionTokenHash };
    },

    // --- Telemetria por Delta ---

    applyRuntimeDeltas(userId, pcId, deltas) {
      if (!Array.isArray(deltas) || deltas.length === 0) return [];
      const safePcId = String(pcId ?? '').trim().slice(0, 100);
      const now = nowIso();
      const updated = [];
      db.exec('BEGIN IMMEDIATE');
      try {
        const selectStmt = db.prepare(`
          SELECT product_id AS productId, title, image_url AS imageUrl, price, available, eligible,
                 seller, seller_id AS sellerId, delivery, freight, reputation_level AS reputationLevel,
                 power_seller_status AS powerSellerStatus, eligibility_reason AS eligibilityReason,
                 error, observation, last_checked_at AS lastCheckedAt
          FROM product_runtime_state
          WHERE user_id = ? AND product_id = ?
        `);
        const upsertStmt = db.prepare(`
          INSERT INTO product_runtime_state (
            user_id, product_id, title, image_url, price, available, eligible,
            seller, seller_id, delivery, freight, reputation_level, power_seller_status, eligibility_reason,
            error, observation, last_checked_at, reported_by_pc_id, updated_at
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(user_id, product_id) DO UPDATE SET
            title = excluded.title,
            image_url = excluded.image_url,
            price = excluded.price,
            available = excluded.available,
            eligible = excluded.eligible,
            seller = excluded.seller,
            seller_id = excluded.seller_id,
            delivery = excluded.delivery,
            freight = excluded.freight,
            reputation_level = excluded.reputation_level,
            power_seller_status = excluded.power_seller_status,
            eligibility_reason = excluded.eligibility_reason,
            error = excluded.error,
            observation = excluded.observation,
            last_checked_at = excluded.last_checked_at,
            reported_by_pc_id = excluded.reported_by_pc_id,
            updated_at = excluded.updated_at
        `);

        for (const item of deltas.slice(0, 100)) {
          const productId = String(item?.productId ?? '').trim().slice(0, 100);
          if (!productId) continue;
          const prev = selectStmt.get(userId, productId) ?? {};
          const sanitizeImage = (raw) => {
            if (typeof raw !== 'string' || !raw.startsWith('https://')) return null;
            return raw.slice(0, 1000);
          };
          const optStr = (key, maxLen) => (key in item ? (item[key] === null ? null : String(item[key]).slice(0, maxLen)) : (prev[key] ?? null));
          const next = {
            productId,
            title: optStr('title', 300),
            imageUrl: 'imageUrl' in item ? sanitizeImage(item.imageUrl) : (prev.imageUrl ?? null),
            price: 'price' in item ? (item.price === null ? null : Number(item.price)) : (prev.price ?? null),
            available: 'available' in item ? (item.available === null ? null : (item.available ? 1 : 0)) : (prev.available ?? null),
            eligible: 'eligible' in item ? (item.eligible === null ? null : (item.eligible ? 1 : 0)) : (prev.eligible ?? null),
            seller: optStr('seller', 200),
            sellerId: optStr('sellerId', 60),
            delivery: optStr('delivery', 200),
            freight: 'freight' in item ? (item.freight === null ? null : Number(item.freight)) : (prev.freight ?? null),
            reputationLevel: optStr('reputationLevel', 40),
            powerSellerStatus: optStr('powerSellerStatus', 40),
            eligibilityReason: optStr('eligibilityReason', 300),
            error: optStr('error', 300),
            observation: optStr('observation', 100),
            lastCheckedAt: optStr('lastCheckedAt', 60) ?? now,
          };
          if (next.price !== null && !Number.isFinite(next.price)) next.price = null;
          if (next.freight !== null && !Number.isFinite(next.freight)) next.freight = null;

          upsertStmt.run(
            userId, productId, next.title, next.imageUrl, next.price, next.available, next.eligible,
            next.seller, next.sellerId, next.delivery, next.freight, next.reputationLevel, next.powerSellerStatus, next.eligibilityReason,
            next.error, next.observation, next.lastCheckedAt, safePcId, now
          );
          updated.push({
            ...next,
            available: next.available === null ? null : Boolean(next.available),
            eligible: next.eligible === null ? null : Boolean(next.eligible),
            reportedByPcId: safePcId,
            updatedAt: now,
          });
        }
        db.exec('COMMIT');
        return updated;
      } catch (err) {
        try { db.exec('ROLLBACK'); } catch {}
        throw err;
      }
    },

    getRuntimeState(userId) {
      return db.prepare(`
        SELECT product_id AS productId, title, image_url AS imageUrl, price, available, eligible,
               seller, seller_id AS sellerId, delivery, freight, reputation_level AS reputationLevel,
               power_seller_status AS powerSellerStatus, eligibility_reason AS eligibilityReason,
               error, observation, last_checked_at AS lastCheckedAt, reported_by_pc_id AS reportedByPcId, updated_at AS updatedAt
        FROM product_runtime_state
        WHERE user_id = ?
      `).all(userId).map(row => ({
        ...row,
        available: row.available === null ? null : Boolean(row.available),
        eligible: row.eligible === null ? null : Boolean(row.eligible),
      }));
    },

    // --- Histórico de Disponibilidade e Pedidos de Compra ---

    syncHistoryAndOrders(userId, pcId, { availabilityEntries = [], purchaseOrders = [] } = {}) {
      const safePcId = String(pcId ?? '').trim().slice(0, 100);
      const now = nowIso();
      let syncedAvailability = 0;
      let syncedOrders = 0;

      db.exec('BEGIN IMMEDIATE');
      try {
        if (Array.isArray(availabilityEntries) && availabilityEntries.length > 0) {
          const stmt = db.prepare(`
            INSERT INTO availability_history (user_id, entry_id, product_id, event_type, at, entry_json)
            VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(user_id, entry_id) DO UPDATE SET
              entry_json = excluded.entry_json,
              at = excluded.at
          `);
          const recentDupStmt = db.prepare(`
            SELECT entry_id FROM availability_history
            WHERE user_id = ? AND product_id = ? AND event_type = ? AND at >= ? AND at <= ?
            LIMIT 1
          `);
          for (const raw of availabilityEntries.slice(0, 300)) {
            const entryId = String(raw?.id ?? '').trim().slice(0, 100);
            const productId = String(raw?.productId ?? raw?.product?.id ?? '').trim().slice(0, 100);
            if (!entryId || !productId || typeof raw !== 'object') continue;
            const at = String(raw.at ?? now).slice(0, 60);
            const type = String(raw.type ?? 'DISPONIBILIDADE_CONFIRMADA').slice(0, 80);
            // Evita duplicar registro global quando múltiplos PCs confirmam a mesma disponibilidade em janela de 3 min
            const atMs = Date.parse(at);
            if (Number.isFinite(atMs)) {
              const dupWindowStart = new Date(atMs - 180_000).toISOString();
              const dupWindowEnd = new Date(atMs + 180_000).toISOString();
              const existingRecent = recentDupStmt.get(userId, productId, type, dupWindowStart, dupWindowEnd);
              if (existingRecent && existingRecent.entry_id !== entryId) continue;
            }
            stmt.run(userId, entryId, productId, type, at, JSON.stringify(raw));
            syncedAvailability++;
          }
          db.prepare(`
            DELETE FROM availability_history
            WHERE user_id = ? AND entry_id NOT IN (
              SELECT entry_id FROM availability_history
              WHERE user_id = ?
              ORDER BY at DESC
              LIMIT 500
            )
          `).run(userId, userId);
        }

        if (Array.isArray(purchaseOrders) && purchaseOrders.length > 0) {
          const stmt = db.prepare(`
            INSERT INTO purchase_orders (user_id, order_id, pc_id, store, status, created_at, updated_at, order_json)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(user_id, order_id) DO UPDATE SET
              pc_id = excluded.pc_id,
              status = excluded.status,
              updated_at = excluded.updated_at,
              order_json = excluded.order_json
          `);
          for (const raw of purchaseOrders.slice(0, 100)) {
            const orderId = String(raw?.id ?? '').trim().slice(0, 100);
            if (!orderId || typeof raw !== 'object') continue;
            const store = String(raw.store ?? '').slice(0, 30);
            const status = String(raw.status ?? '').slice(0, 40);
            const createdAt = String(raw.createdAt ?? now).slice(0, 60);
            const updatedAt = String(raw.updatedAt ?? createdAt).slice(0, 60);
            stmt.run(userId, orderId, safePcId, store, status, createdAt, updatedAt, JSON.stringify({ ...raw, pcId: raw.pcId || safePcId }));
            syncedOrders++;
          }
          db.prepare(`
            DELETE FROM purchase_orders
            WHERE user_id = ? AND order_id NOT IN (
              SELECT order_id FROM purchase_orders
              WHERE user_id = ?
              ORDER BY updated_at DESC
              LIMIT 100
            )
          `).run(userId, userId);
        }

        db.exec('COMMIT');
        return { syncedAvailability, syncedOrders };
      } catch (err) {
        try { db.exec('ROLLBACK'); } catch {}
        throw err;
      }
    },

    listAvailabilityHistory(userId, { productId = null, limit = 200 } = {}) {
      const safeLimit = Math.max(1, Math.min(500, Number(limit) || 200));
      const rows = productId
        ? db.prepare(`
            SELECT entry_json AS entryJson
            FROM availability_history
            WHERE user_id = ? AND product_id = ?
            ORDER BY at DESC
            LIMIT ?
          `).all(userId, String(productId), safeLimit)
        : db.prepare(`
            SELECT entry_json AS entryJson
            FROM availability_history
            WHERE user_id = ?
            ORDER BY at DESC
            LIMIT ?
          `).all(userId, safeLimit);
      const out = [];
      for (const r of rows) {
        try { out.push(JSON.parse(r.entryJson)); } catch {}
      }
      return out;
    },

    listPurchaseOrders(userId, { limit = 50 } = {}) {
      const safeLimit = Math.max(1, Math.min(100, Number(limit) || 50));
      const rows = db.prepare(`
        SELECT order_json AS orderJson
        FROM purchase_orders
        WHERE user_id = ?
        ORDER BY updated_at DESC
        LIMIT ?
      `).all(userId, safeLimit);
      const out = [];
      for (const r of rows) {
        try { out.push(JSON.parse(r.orderJson)); } catch {}
      }
      return out;
    },

    // --- Lock Atômico de Compra Multi-PC (Purchase Claim) ---

    claimPurchase(userId, { productId, pcId, leaseSeconds = 180, cooldownSeconds = 300, details = {} }) {
      const safeProductId = String(productId ?? '').trim().slice(0, 100);
      const safePcId = String(pcId ?? '').trim().slice(0, 100);
      if (!safeProductId || !safePcId) throw new Error('productId e pcId são obrigatórios.');
      const nowMs = Date.now();
      const nowStr = new Date(nowMs).toISOString();
      const leaseExpiresAt = new Date(nowMs + Math.max(10, Math.min(600, leaseSeconds)) * 1000).toISOString();
      const cooldownCutoff = new Date(nowMs - Math.max(0, cooldownSeconds) * 1000).toISOString();

      db.exec('BEGIN IMMEDIATE');
      try {
        // Expira leases antigos que não foram finalizados
        db.prepare(`
          UPDATE purchase_claims
          SET status = 'failed', finished_at = ?
          WHERE user_id = ? AND product_id = ? AND status = 'in_progress' AND lease_expires_at < ?
        `).run(nowStr, userId, safeProductId, nowStr);

        const active = db.prepare(`
          SELECT claim_id AS claimId, pc_id AS pcId, lease_expires_at AS leaseExpiresAt
          FROM purchase_claims
          WHERE user_id = ? AND product_id = ? AND status = 'in_progress'
          ORDER BY created_at DESC LIMIT 1
        `).get(userId, safeProductId);

        if (active) {
          db.exec('ROLLBACK');
          return {
            granted: false,
            reason: 'in_progress',
            claimId: active.claimId,
            ownerPcId: active.pcId,
            leaseExpiresAt: active.leaseExpiresAt,
          };
        }

        if (cooldownSeconds > 0) {
          const recent = db.prepare(`
            SELECT claim_id AS claimId, pc_id AS pcId, status, finished_at AS finishedAt
            FROM purchase_claims
            WHERE user_id = ? AND product_id = ? AND status IN ('completed', 'pix_pending')
              AND COALESCE(finished_at, created_at) >= ?
            ORDER BY created_at DESC LIMIT 1
          `).get(userId, safeProductId, cooldownCutoff);

          if (recent) {
            db.exec('ROLLBACK');
            return {
              granted: false,
              reason: 'cooldown',
              claimId: recent.claimId,
              ownerPcId: recent.pcId,
              status: recent.status,
              finishedAt: recent.finishedAt,
            };
          }
        }

        const claimId = randomUUID();
        const detailsJson = JSON.stringify(details && typeof details === 'object' ? details : {});
        db.prepare(`
          INSERT INTO purchase_claims (claim_id, user_id, product_id, pc_id, status, details_json, created_at, lease_expires_at, finished_at)
          VALUES (?, ?, ?, ?, 'in_progress', ?, ?, ?, NULL)
        `).run(claimId, userId, safeProductId, safePcId, detailsJson, nowStr, leaseExpiresAt);
        db.exec('COMMIT');
        return {
          granted: true,
          claimId,
          productId: safeProductId,
          pcId: safePcId,
          leaseExpiresAt,
          createdAt: nowStr,
        };
      } catch (err) {
        try { db.exec('ROLLBACK'); } catch {}
        throw err;
      }
    },

    completePurchaseClaim(userId, claimId, pcId, { status, details = {} }) {
      if (!['completed', 'pix_pending', 'failed'].includes(status)) {
        throw new Error('Status inválido (use completed, pix_pending ou failed).');
      }
      const safePcId = String(pcId ?? '').trim();
      if (!safePcId) {
        return { ok: false, code: 'FORBIDDEN', error: 'pcId é obrigatório para finalizar um claim de compra.' };
      }
      const row = db.prepare(`
        SELECT claim_id AS claimId, product_id AS productId, pc_id AS pcId, details_json AS detailsJson
        FROM purchase_claims
        WHERE user_id = ? AND claim_id = ?
      `).get(userId, String(claimId ?? ''));
      if (!row) return { ok: false, code: 'NOT_FOUND', error: 'Claim de compra não encontrado.' };
      if (row.pcId !== safePcId) {
        return { ok: false, code: 'FORBIDDEN', error: 'Apenas o PC dono do claim pode finalizá-lo.' };
      }
      let prevDetails = {};
      try { prevDetails = JSON.parse(row.detailsJson); } catch {}
      const mergedDetails = { ...prevDetails, ...(details && typeof details === 'object' ? details : {}) };
      const now = nowIso();
      db.prepare(`
        UPDATE purchase_claims
        SET status = ?, details_json = ?, finished_at = ?
        WHERE claim_id = ?
      `).run(status, JSON.stringify(mergedDetails), now, row.claimId);
      return {
        ok: true,
        claim: {
          claimId: row.claimId,
          productId: row.productId,
          pcId: row.pcId,
          status,
          details: mergedDetails,
          finishedAt: now,
        },
      };
    },

    listPurchaseClaims(userId, { limit = 50 } = {}) {
      const safeLimit = Math.max(1, Math.min(200, Number(limit) || 50));
      return db.prepare(`
        SELECT claim_id AS claimId, product_id AS productId, pc_id AS pcId, status,
               details_json AS detailsJson, created_at AS createdAt, lease_expires_at AS leaseExpiresAt, finished_at AS finishedAt
        FROM purchase_claims
        WHERE user_id = ?
        ORDER BY created_at DESC
        LIMIT ?
      `).all(userId, safeLimit).map(row => {
        let details = {};
        try { details = JSON.parse(row.detailsJson); } catch {}
        return {
          claimId: row.claimId,
          productId: row.productId,
          pcId: row.pcId,
          status: row.status,
          details,
          createdAt: row.createdAt,
          leaseExpiresAt: row.leaseExpiresAt,
          finishedAt: row.finishedAt,
        };
      });
    },

    // --- Eventos de Notificação e Deduplicação ---

    recordNotificationEvent(userId, { productId = null, eventType, dedupeKey, payload = {}, dedupeWindowSeconds = 60 }) {
      const safeType = String(eventType ?? '').trim().slice(0, 80);
      if (!safeType) throw new Error('eventType é obrigatório.');
      const safeKey = String(dedupeKey ?? `${safeType}:${productId ?? 'global'}`).trim().slice(0, 200);
      const nowMs = Date.now();
      const nowStr = new Date(nowMs).toISOString();
      const cutoffStr = new Date(nowMs - Math.max(0, dedupeWindowSeconds) * 1000).toISOString();

      if (dedupeWindowSeconds > 0) {
        const dup = db.prepare(`
          SELECT event_id AS eventId, created_at AS createdAt
          FROM notification_events
          WHERE user_id = ? AND dedupe_key = ? AND created_at >= ?
          ORDER BY created_at DESC LIMIT 1
        `).get(userId, safeKey, cutoffStr);
        if (dup) {
          return { deduplicated: true, eventId: dup.eventId };
        }
      }

      const eventId = randomUUID();
      const payloadJson = JSON.stringify(payload && typeof payload === 'object' ? payload : {});
      db.prepare(`
        INSERT INTO notification_events (event_id, user_id, product_id, event_type, dedupe_key, payload_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(eventId, userId, productId ? String(productId).slice(0, 100) : null, safeType, safeKey, payloadJson, nowStr);

      // Mantém histórico enxuto por usuário (últimos 500 eventos)
      db.prepare(`
        DELETE FROM notification_events
        WHERE user_id = ? AND event_id NOT IN (
          SELECT event_id FROM notification_events
          WHERE user_id = ?
          ORDER BY created_at DESC
          LIMIT 500
        )
      `).run(userId, userId);

      return {
        deduplicated: false,
        event: {
          eventId,
          productId: productId ?? null,
          eventType: safeType,
          dedupeKey: safeKey,
          payload,
          createdAt: nowStr,
        },
      };
    },

    listNotificationEvents(userId, { limit = 50 } = {}) {
      const safeLimit = Math.max(1, Math.min(200, Number(limit) || 50));
      return db.prepare(`
        SELECT event_id AS eventId, product_id AS productId, event_type AS eventType,
               dedupe_key AS dedupeKey, payload_json AS payloadJson, created_at AS createdAt
        FROM notification_events
        WHERE user_id = ?
        ORDER BY created_at DESC
        LIMIT ?
      `).all(userId, safeLimit).map(row => {
        let payload = {};
        try { payload = JSON.parse(row.payloadJson); } catch {}
        return {
          eventId: row.eventId,
          productId: row.productId,
          eventType: row.eventType,
          dedupeKey: row.dedupeKey,
          payload,
          createdAt: row.createdAt,
        };
      });
    },
  };
}
