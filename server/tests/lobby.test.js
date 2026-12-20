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

test('pollOnce: hanya cek DVR kamera lobby; check error/timeout tidak crash & DVR tampil offline', async () => {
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
  assert.equal(st.summary.dvrs.find((d) => d.id === b.id).status, 'offline');
  assert.equal(st.summary.status, 'critical');
  // DB tidak diubah oleh kegagalan cek lobby
  assert.equal(db.prepare('SELECT status FROM dvr_devices WHERE id = ?').get(a.id).status, 'online');

  // Poll berikutnya: b masih in-flight → tidak dicek ulang (anti tumpang-tindih)
  checked.length = 0;
  await lobby.pollOnce({ check: (d) => { checked.push(d.id); return Promise.resolve({ online: true }); }, timeoutMs: 50 });
  assert.deepEqual(checked, [a.id]);
  assert.equal(lobby.getLobbyState().summary.dvrs.find((d) => d.id === a.id).status, 'ok');
});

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
