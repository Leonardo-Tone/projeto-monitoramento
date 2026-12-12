import { join } from 'node:path';
import { readFileSync, statSync, createReadStream } from 'node:fs';

const version = /^\d{1,6}\.\d{1,6}\.\d{1,6}$/;
const fields = {
  theme: ['light', 'dark'], mode: ['strict', 'tolerance'], subsetMatch: ['any', 'all'],
  restrictMessagesToScope: [true, false], onlyMultiMonitoredGroups: [true, false],
  includeWhitelisted: [true, false],
};

export function createRastreioStore(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS rastreio_devices (
      user_id TEXT REFERENCES users(id) ON DELETE CASCADE, device_id TEXT, name TEXT,
      version TEXT, last_seen TEXT, PRIMARY KEY (user_id, device_id)
    );
    CREATE TABLE IF NOT EXISTS rastreio_preferences (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, prefs TEXT NOT NULL
    );
  `);
  const heartbeat = db.prepare(`INSERT INTO rastreio_devices VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(user_id, device_id) DO UPDATE SET name=excluded.name,
    version=excluded.version, last_seen=excluded.last_seen`);
  const save = db.prepare(`INSERT INTO rastreio_preferences VALUES (?, ?)
    ON CONFLICT(user_id) DO UPDATE SET prefs=json_patch(prefs, excluded.prefs)`);
  const read = db.prepare('SELECT prefs FROM rastreio_preferences WHERE user_id=?');
  const list = db.prepare('SELECT name, version, last_seen AS lastSeen FROM rastreio_devices WHERE user_id=? ORDER BY last_seen DESC LIMIT 20');
  return (id, body) => {
    const { deviceId, name, appVersion, changes = {} } = body ?? {};
    if (typeof deviceId !== 'string' || !/^[a-f0-9-]{36}$/.test(deviceId) ||
        typeof name !== 'string' || name.length > 100 || typeof appVersion !== 'string' || !version.test(appVersion) ||
        !changes || typeof changes !== 'object' || Array.isArray(changes) ||
        Object.entries(changes).some(([k,v]) => !Object.hasOwn(fields,k) || !fields[k].includes(v))) return null;
    heartbeat.run(id, deviceId, name, appVersion, new Date().toISOString());
    if (Object.keys(changes).length) save.run(id, JSON.stringify(changes));
    return { preferences: JSON.parse(read.get(id)?.prefs ?? '{}'), devices: list.all(id) };
  };
}

// Subdiretório separado para que a rota de download legada não publique builds privados.
export function serveRastreioRelease({ req, res, url, sendJson, releasesDir, session }) {
  const dir = join(releasesDir, 'rastreio');
  const channels = session.user.role === 'admin' ? ['admin', 'stable'] : ['stable'];
  const releases = [];
  for (const channel of channels) {
    try {
      const m = JSON.parse(readFileSync(join(dir, channel + '.json'), 'utf8'));
      if (typeof m.version !== 'string' || !version.test(m.version) ||
          m.filename !== 'Rastreio-Setup-' + m.version + '.exe' || !/^[a-f0-9]{64}$/i.test(m.sha256)) {
        return sendJson(503, { error: 'Manifesto inválido.' });
      }
      const size = statSync(join(dir, m.filename)).size;
      releases.push({ app: 'rastreio', available: true, channel, version: m.version,
        sha256: m.sha256, filename: m.filename, size, notes: String(m.notes ?? '').slice(0, 2000) });
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
  }
  if (url.pathname === '/api/rastreio/updates/latest') {
    return sendJson(200, releases[0] ?? { app: 'rastreio', available: false });
  }
  const current = releases.find(r => url.pathname === '/api/rastreio/updates/download/' + r.filename);
  if (!current) return sendJson(404, { error: 'Versão indisponível.' });
  res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': current.size, 'Cache-Control': 'no-store' });
  const stream = createReadStream(join(dir, current.filename));
  res.on('close', () => stream.destroy());
  stream.on('error', () => res.destroy()).pipe(res);
}
