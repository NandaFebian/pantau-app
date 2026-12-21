// Tes fitur Lobby TV. Jalankan: node --test server/tests/
// Memakai SALINAN database (VACUUM INTO) di folder temp — dvr_monitor.db asli tidak pernah ditulis.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');

const SRC_DB = path.join(__dirname, '..', '..', 'dvr_monitor.db');
const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pantau-lobby-'));
const TMP_DB = path.join(TMP_DIR, 'test.db');
{
  const src = new Database(SRC_DB, { readonly: true });
  src.exec(`VACUUM INTO '${TMP_DB.replace(/'/g, "''")}'`);
  src.close();
}
process.env.DB_PATH = TMP_DB;
process.env.THUMBNAIL_DIR = path.join(TMP_DIR, 'thumbs');
delete process.env.LOBBY_TOKEN;
delete process.env.LOBBY_ALLOWED_IPS;
delete process.env.STREAM_BASE_URL;

const db = require('../database');
const { createApp } = require('../app');
const { getTotalBytes } = require('../lib/bandwidthTracker');

let server;
let base;
before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server?.close();
});

test('kolom is_lobby & lobby_order ada di tabel cameras', () => {
  const cols = db.prepare('PRAGMA table_info(cameras)').all().map((c) => c.name);
  assert.ok(cols.includes('is_lobby'), 'is_lobby ada');
  assert.ok(cols.includes('lobby_order'), 'lobby_order ada');
});

test('getTotalBytes bertambah setelah request', async () => {
  const before = getTotalBytes();
  const r = await fetch(`${base}/api/health`);
  await r.text();
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(getTotalBytes() > before, `total byte naik (${before} -> ${getTotalBytes()})`);
});

// ---------- Poller ----------
const lobby = require('../lib/lobbyPoller');

/** Kondisi dasar: semua DVR aktif online, semua kamera online, semua HDD ok, tanpa kamera lobby. */
function baseline() {
  db.exec(`
    UPDATE dvr_devices SET status = 'online';
    UPDATE cameras SET status = 'online', is_lobby = 0, lobby_order = 0;
    UPDATE dvr_storage SET status = 'ok';
  `);
}
function pickDvr(offset = 0) {
  return db.prepare(`
    SELECT d.* FROM dvr_devices d
    WHERE d.is_active = 1 AND d.ip_address LIKE '%.%' AND d.ip_address != '0.0.0.0'
      AND EXISTS (SELECT 1 FROM cameras c WHERE c.dvr_id = d.id AND c.is_installed = 1)
    ORDER BY d.id LIMIT 1 OFFSET ?
  `).get(offset);
}

test('buildSummary: semua normal → ok', () => {
  baseline();
  const s = lobby.buildSummary();
  assert.equal(s.status, 'ok');
  assert.equal(s.cameras.online, s.cameras.total);
  assert.ok(s.cameras.total > 0);
  assert.deepEqual(s.hddIssues, []);
  assert.ok(s.dvrs.every((d) => d.status === 'ok'));
});

test('buildSummary: DVR offline → critical, DVR itu offline & di urutan pertama', () => {
  baseline();
  const x = pickDvr();
  db.prepare("UPDATE dvr_devices SET status = 'offline' WHERE id = ?").run(x.id);
  const s = lobby.buildSummary();
  assert.equal(s.status, 'critical');
  assert.equal(s.dvrs[0].id, x.id);
  assert.equal(s.dvrs[0].status, 'offline');
  assert.equal(s.dvrs[0].camerasOnline, 0);
});

test('buildSummary: satu kamera terpasang offline → warning', () => {
  baseline();
  const x = pickDvr();
  db.prepare("UPDATE cameras SET status = 'offline' WHERE id = (SELECT id FROM cameras WHERE dvr_id = ? AND is_installed = 1 LIMIT 1)").run(x.id);
  const s = lobby.buildSummary();
  assert.equal(s.status, 'warning');
  assert.equal(s.cameras.online, s.cameras.total - 1);
  assert.equal(s.dvrs.find((d) => d.id === x.id).status, 'warning');
});

test('buildSummary: HDD error → critical + hddIssues', () => {
  baseline();
  const st = db.prepare(`SELECT s.*, d.name FROM dvr_storage s JOIN dvr_devices d ON d.id = s.dvr_id
    WHERE d.is_active = 1 AND d.ip_address LIKE '%.%' AND d.ip_address != '0.0.0.0' LIMIT 1`).get();
  db.prepare("UPDATE dvr_storage SET status = 'error' WHERE id = ?").run(st.id);
  const s = lobby.buildSummary();
  assert.equal(s.status, 'critical');
  assert.deepEqual(s.hddIssues, [{ dvr: st.name, slot: st.hdd_no, status: 'error' }]);
});

test('buildSummary: DVR dengan IP 0.0.0.0 tidak dihitung', () => {
  baseline();
  const x = pickDvr();
  const ip = x.ip_address;
  db.prepare("UPDATE dvr_devices SET ip_address = '0.0.0.0', status = 'offline' WHERE id = ?").run(x.id);
  try {
    const s = lobby.buildSummary();
    assert.ok(!s.dvrs.some((d) => d.id === x.id));
    assert.equal(s.status, 'ok');
  } finally {
    db.prepare('UPDATE dvr_devices SET ip_address = ? WHERE id = ?').run(ip, x.id);
  }
});

test('pollOnce: hanya cek DVR kamera lobby; error → offline, timeout → status DB dipertahankan', async () => {
  baseline();
  const a = pickDvr(0);
  const b = pickDvr(1);
  db.prepare('UPDATE cameras SET is_lobby = 1 WHERE dvr_id IN (?, ?) AND channel_no = 1').run(a.id, b.id);
  const checked = [];
  const check = (dvr) => {
    checked.push(dvr.id);
    if (dvr.id === a.id) return Promise.reject(new Error('boom'));
    return new Promise(() => {}); // tidak pernah selesai → kena timeout
  };
  await lobby.pollOnce({ check, timeoutMs: 50 });
  assert.deepEqual(checked.sort((x, y) => x - y), [a.id, b.id].sort((x, y) => x - y));
  const st = lobby.getLobbyState();
  assert.ok(st.summary, 'cache terisi');
  assert.equal(st.summary.dvrs.find((d) => d.id === a.id).status, 'offline');
  // DVR lambat (timeout) bukan bukti offline → pakai status DB (online)
  assert.equal(st.summary.dvrs.find((d) => d.id === b.id).status, 'ok');
  assert.equal(st.summary.status, 'critical');
  // DB tidak diubah oleh kegagalan cek lobby
  assert.equal(db.prepare('SELECT status FROM dvr_devices WHERE id = ?').get(a.id).status, 'online');

  // Poll berikutnya: b masih in-flight → tidak dicek ulang (anti tumpang-tindih)
  checked.length = 0;
  await lobby.pollOnce({ check: (d) => { checked.push(d.id); return Promise.resolve({ online: true }); }, timeoutMs: 50 });
  assert.deepEqual(checked, [a.id]);
  assert.equal(lobby.getLobbyState().summary.dvrs.find((d) => d.id === a.id).status, 'ok');
});

test('pollOnce: hasil cek { online: false } → offline di lobby', async () => {
  baseline();
  const a = pickDvr(2);
  db.prepare('UPDATE cameras SET is_lobby = 1 WHERE dvr_id = ? AND channel_no = 1').run(a.id);
  await lobby.pollOnce({ check: () => Promise.resolve({ online: false, error: 'x' }), timeoutMs: 50 });
  assert.equal(lobby.getLobbyState().summary.dvrs.find((d) => d.id === a.id).status, 'offline');
});

test('pollOnce: DVR yang tidak lagi punya kamera lobby kembali ke status DB', async () => {
  baseline();
  const a = pickDvr(3);
  db.prepare('UPDATE cameras SET is_lobby = 1 WHERE dvr_id = ? AND channel_no = 1').run(a.id);
  await lobby.pollOnce({ check: () => Promise.reject(new Error('boom')), timeoutMs: 50 });
  assert.equal(lobby.getLobbyState().summary.dvrs.find((d) => d.id === a.id).status, 'offline');
  db.prepare('UPDATE cameras SET is_lobby = 0 WHERE dvr_id = ?').run(a.id);
  await lobby.pollOnce({ check: () => Promise.reject(new Error('tidak boleh dipanggil')), timeoutMs: 50 });
  assert.equal(lobby.getLobbyState().summary.dvrs.find((d) => d.id === a.id).status, 'ok');
});

test('pollOnce (cek bawaan): tidak menulis status/kamera/downtime web utama', async () => {
  baseline();
  const a = pickDvr(4);
  const orig = db.prepare('SELECT ip_address, port, protocol, last_check FROM dvr_devices WHERE id = ?').get(a.id);
  // Port tertutup di localhost → koneksi langsung ditolak (cepat, tanpa jaringan luar)
  db.prepare("UPDATE dvr_devices SET ip_address = '127.0.0.1', port = 1, protocol = 'isapi' WHERE id = ?").run(a.id);
  db.prepare('UPDATE cameras SET is_lobby = 1 WHERE dvr_id = ? AND channel_no = 1').run(a.id);
  const downtimeBefore = db.prepare('SELECT COUNT(*) n FROM camera_downtime_log').get().n;
  try {
    await lobby.pollOnce({ timeoutMs: 5000 });
    const row = db.prepare('SELECT status, last_check FROM dvr_devices WHERE id = ?').get(a.id);
    assert.equal(row.status, 'online', 'status DVR di DB tidak diubah');
    assert.equal(row.last_check, orig.last_check, 'last_check tidak diubah');
    assert.equal(db.prepare("SELECT COUNT(*) n FROM cameras WHERE dvr_id = ? AND status != 'online'").get(a.id).n, 0);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM camera_downtime_log').get().n, downtimeBefore);
    assert.equal(lobby.getLobbyState().summary.dvrs.find((d) => d.id === a.id).status, 'offline');
  } finally {
    db.prepare('UPDATE dvr_devices SET ip_address = ?, port = ?, protocol = ? WHERE id = ?').run(orig.ip_address, orig.port, orig.protocol, a.id);
    db.prepare('UPDATE cameras SET is_lobby = 0 WHERE dvr_id = ?').run(a.id);
  }
});

test('startLobbyPoller: tidak jalan bila LOBBY_TOKEN & LOBBY_ALLOWED_IPS kosong', () => withEnv({ LOBBY_TOKEN: undefined, LOBBY_ALLOWED_IPS: undefined }, () => {
  assert.equal(lobby.startLobbyPoller({ check: () => Promise.resolve({ online: true }) }), false);
}));

test('startLobbyPoller: jalan bila hanya LOBBY_ALLOWED_IPS diisi', () => withEnv({ LOBBY_TOKEN: undefined, LOBBY_ALLOWED_IPS: '10.9.9.9' }, () => {
  try {
    assert.equal(lobby.startLobbyPoller({ pollMs: 60_000, check: () => Promise.resolve({ online: true }) }), true);
  } finally {
    lobby.stopLobbyPoller();
  }
}));

test('pollOnce: buildSummary gagal → lastError terisi, cache lama dipertahankan', async () => {
  const prev = lobby.getLobbyState().summary;
  db.exec('ALTER TABLE dvr_storage RENAME TO dvr_storage_tmp');
  try {
    await lobby.pollOnce({ check: () => Promise.resolve({ online: true }), timeoutMs: 50 });
  } finally {
    db.exec('ALTER TABLE dvr_storage_tmp RENAME TO dvr_storage');
  }
  const st = lobby.getLobbyState();
  assert.ok(st.lastError);
  assert.equal(st.summary, prev);
});

// ---------- Router /api/lobby ----------
const jwt = require('jsonwebtoken');
const { JWT_SECRET } = require('../middleware/auth');
const TOKEN = 'rahasia-lobby-123456';

function withEnv(vars, fn) {
  const old = {};
  for (const k of Object.keys(vars)) {
    old[k] = process.env[k];
    if (vars[k] === undefined) delete process.env[k];
    else process.env[k] = vars[k];
  }
  return Promise.resolve().then(fn).finally(() => {
    for (const k of Object.keys(old)) {
      if (old[k] === undefined) delete process.env[k];
      else process.env[k] = old[k];
    }
  });
}
const get = (p, headers = {}) => fetch(`${base}${p}`, { headers });

test('lobby: LOBBY_TOKEN & LOBBY_ALLOWED_IPS kosong → 503 (tidak terbuka)', () => withEnv({ LOBBY_TOKEN: undefined, LOBBY_ALLOWED_IPS: undefined }, async () => {
  const r = await get('/api/lobby/summary', { 'x-lobby-key': 'apa-saja' });
  assert.equal(r.status, 503);
}));

test('lobby: key salah (panjang beda / sama) → 401', () => withEnv({ LOBBY_TOKEN: TOKEN }, async () => {
  assert.equal((await get('/api/lobby/summary', { 'x-lobby-key': 'x' })).status, 401);
  assert.equal((await get('/api/lobby/summary', { 'x-lobby-key': TOKEN.replace(/.$/, 'X') })).status, 401);
  assert.equal((await get('/api/lobby/summary')).status, 401);
}));

test('lobby: key benar via header & ?key= → 200 + no-store', () => withEnv({ LOBBY_TOKEN: TOKEN }, async () => {
  await lobby.pollOnce({ check: () => Promise.resolve({ online: true }), timeoutMs: 50 });
  const r1 = await get('/api/lobby/summary', { 'x-lobby-key': TOKEN });
  assert.equal(r1.status, 200);
  assert.equal(r1.headers.get('cache-control'), 'no-store');
  const body = await r1.json();
  assert.ok(typeof body.ageSec === 'number' && body.ageSec >= 0 && body.ageSec < 60, 'ageSec dari jam server');
  for (const k of ['status', 'cameras', 'dvrs', 'hddIssues', 'bandwidthMbps', 'updatedAt', 'lastError']) assert.ok(k in body, k);
  const r2 = await get(`/api/lobby/summary?key=${TOKEN}`);
  assert.equal(r2.status, 200);
}));

test('lobby: IP di whitelist boleh masuk tanpa key (termasuk format ::ffff:)', async () => {
  await lobby.pollOnce({ check: () => Promise.resolve({ online: true }), timeoutMs: 50 });
  await withEnv({ LOBBY_TOKEN: TOKEN, LOBBY_ALLOWED_IPS: ' 10.9.9.9 , 127.0.0.1' }, async () => {
    assert.equal((await get('/api/lobby/summary')).status, 200);
    assert.equal((await get('/api/lobby/summary', { 'x-lobby-key': 'salah' })).status, 200);
  });
  await withEnv({ LOBBY_TOKEN: TOKEN, LOBBY_ALLOWED_IPS: '::ffff:127.0.0.1' }, async () => {
    assert.equal((await get('/api/lobby/summary')).status, 200);
  });
});

test('lobby: IP di luar whitelist tetap bisa pakai key, tanpa key → 401', () => withEnv({ LOBBY_TOKEN: TOKEN, LOBBY_ALLOWED_IPS: '10.9.9.9' }, async () => {
  assert.equal((await get('/api/lobby/summary', { 'x-lobby-key': TOKEN })).status, 200);
  assert.equal((await get('/api/lobby/summary')).status, 401);
  assert.equal((await get('/api/lobby/summary', { 'x-lobby-key': 'salah' })).status, 401);
}));

test('lobby: mode whitelist saja (LOBBY_TOKEN kosong)', async () => {
  await withEnv({ LOBBY_TOKEN: undefined, LOBBY_ALLOWED_IPS: '127.0.0.1' }, async () => {
    assert.equal((await get('/api/lobby/summary')).status, 200);
  });
  await withEnv({ LOBBY_TOKEN: undefined, LOBBY_ALLOWED_IPS: '10.9.9.9' }, async () => {
    assert.equal((await get('/api/lobby/summary')).status, 403);
    assert.equal((await get('/api/lobby/summary', { 'x-lobby-key': '' })).status, 403);
  });
});

test('lobby: /config hanya kamera is_lobby, urut lobby_order', () => withEnv({ LOBBY_TOKEN: TOKEN, STREAM_BASE_URL: undefined }, async () => {
  baseline();
  const a = pickDvr(0);
  const camA = db.prepare('SELECT * FROM cameras WHERE dvr_id = ? ORDER BY channel_no LIMIT 2').all(a.id);
  db.prepare('UPDATE cameras SET is_lobby = 1, lobby_order = 2 WHERE id = ?').run(camA[0].id);
  db.prepare('UPDATE cameras SET is_lobby = 1, lobby_order = 1 WHERE id = ?').run(camA[1].id);
  const r = await get('/api/lobby/config', { 'x-lobby-key': TOKEN });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  const cfg = await r.json();
  assert.deepEqual(cfg.rotation, { summarySec: 20, camerasSec: 30 });
  assert.equal(cfg.streamBaseUrl, '');
  assert.deepEqual(cfg.cameras.map((c) => c.id), [camA[1].id, camA[0].id]);
  assert.equal(cfg.cameras[0].src, `/api/lobby/stream/${camA[1].id}`);
  assert.ok(cfg.cameras[0].name);
}));

test('lobby: /config dengan STREAM_BASE_URL → src nama stream go2rtc', () => withEnv({ LOBBY_TOKEN: TOKEN, STREAM_BASE_URL: 'http://go2rtc.local:1984/' }, async () => {
  const cfg = await (await get('/api/lobby/config', { 'x-lobby-key': TOKEN })).json();
  assert.equal(cfg.streamBaseUrl, 'http://go2rtc.local:1984');
  const cam = db.prepare('SELECT * FROM cameras WHERE id = ?').get(cfg.cameras[0].id);
  assert.equal(cfg.cameras[0].src, `dvr${cam.dvr_id}_ch${cam.channel_no}`);
}));

test('lobby: stream kamera non-lobby → 404; router read-only', () => withEnv({ LOBBY_TOKEN: TOKEN }, async () => {
  const nonLobby = db.prepare('SELECT id FROM cameras WHERE is_lobby = 0 LIMIT 1').get();
  assert.equal((await get(`/api/lobby/stream/${nonLobby.id}`, { 'x-lobby-key': TOKEN })).status, 404);
  assert.equal((await get('/api/lobby/stream/abc', { 'x-lobby-key': TOKEN })).status, 404);
  const p = await fetch(`${base}/api/lobby/summary`, { method: 'POST', headers: { 'x-lobby-key': TOKEN } });
  assert.equal(p.status, 404);
  // key lobby tidak membuka endpoint lain
  assert.equal((await get('/api/dvr', { 'x-lobby-key': TOKEN })).status, 401);
}));

test('PUT /api/dvr/:id/cameras/:ch/lobby mengubah is_lobby & lobby_order', async () => {
  baseline();
  const admin = db.prepare("SELECT id, username, role FROM users WHERE role = 'superadmin' LIMIT 1").get();
  const token = jwt.sign({ id: admin.id, username: admin.username, role: admin.role }, JWT_SECRET);
  const cam = db.prepare('SELECT c.* FROM cameras c WHERE c.dvr_id = ? ORDER BY channel_no LIMIT 1').get(pickDvr(0).id);
  const put = (body, tok = token) => fetch(`${base}/api/dvr/${cam.dvr_id}/cameras/${cam.channel_no}/lobby`, {
    method: 'PUT', headers: { 'content-type': 'application/json', ...(tok ? { authorization: `Bearer ${tok}` } : {}) }, body: JSON.stringify(body),
  });
  assert.equal((await put({ is_lobby: true, lobby_order: 3 }, null)).status, 401);
  assert.equal((await put({ is_lobby: 'ya' })).status, 400);
  const r = await put({ is_lobby: true, lobby_order: 3 });
  assert.equal(r.status, 200);
  let row = db.prepare('SELECT is_lobby, lobby_order FROM cameras WHERE id = ?').get(cam.id);
  assert.deepEqual({ ...row }, { is_lobby: 1, lobby_order: 3 });
  await put({ is_lobby: false });
  row = db.prepare('SELECT is_lobby, lobby_order FROM cameras WHERE id = ?').get(cam.id);
  assert.equal(row.is_lobby, 0);
  assert.equal(row.lobby_order, 3, 'lobby_order tidak berubah bila tidak dikirim');
});

test('stream web utama tetap butuh JWT setelah ekstraksi startMjpegStream', async () => {
  const cam = db.prepare('SELECT dvr_id, channel_no FROM cameras LIMIT 1').get();
  const r = await get(`/api/dvr/${cam.dvr_id}/cameras/${cam.channel_no}/stream`, { 'x-lobby-key': TOKEN });
  assert.equal(r.status, 401);
});

test('lobby: kamera is_lobby tapi tidak terpasang tidak tampil & tidak bisa di-stream', () => withEnv({ LOBBY_TOKEN: TOKEN, STREAM_BASE_URL: undefined }, async () => {
  baseline();
  const cam = db.prepare('SELECT * FROM cameras WHERE dvr_id = ? ORDER BY channel_no LIMIT 1').get(pickDvr(0).id);
  db.prepare('UPDATE cameras SET is_lobby = 1, is_installed = 0 WHERE id = ?').run(cam.id);
  try {
    const cfg = await (await get('/api/lobby/config', { 'x-lobby-key': TOKEN })).json();
    assert.ok(!cfg.cameras.some((c) => c.id === cam.id));
    assert.equal((await get(`/api/lobby/stream/${cam.id}`, { 'x-lobby-key': TOKEN })).status, 404);
  } finally {
    db.prepare('UPDATE cameras SET is_installed = ? WHERE id = ?').run(cam.is_installed, cam.id);
  }
}));

test('stream lobby punya kuota sendiri: tidak mengurangi batas 12 stream web utama', () => {
  const dvr = require('../routes/dvr');
  assert.equal(dvr.streamPoolFull('main'), false);
  const keys = Array.from({ length: 20 }, (_, i) => `test-lobby-${i}`);
  keys.forEach((k) => dvr.activeStreams.set(k, { pool: 'lobby' }));
  try {
    assert.equal(dvr.streamPoolFull('main'), false, 'stream lobby tidak memakai kuota web utama');
    assert.equal(dvr.streamPoolFull('lobby'), true, 'stream lobby dibatasi LOBBY_MAX_STREAMS');
  } finally {
    keys.forEach((k) => dvr.activeStreams.delete(k));
  }
  // Stream lama tanpa pool (web utama) tetap dihitung untuk batas 12
  const mainKeys = Array.from({ length: 12 }, (_, i) => `test-main-${i}`);
  mainKeys.forEach((k) => dvr.activeStreams.set(k, {}));
  try {
    assert.equal(dvr.streamPoolFull('main'), true);
  } finally {
    mainKeys.forEach((k) => dvr.activeStreams.delete(k));
  }
});
