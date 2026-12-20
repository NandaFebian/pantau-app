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
