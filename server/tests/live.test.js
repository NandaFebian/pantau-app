// Tes Live View via go2rtc (MSE lewat WebSocket). Jalankan: node --test "server/tests/*.test.js"
// Memakai SALINAN database (VACUUM INTO) di folder temp — dvr_monitor.db asli tidak pernah ditulis.
// go2rtc diganti server palsu yang mencatat request upgrade dan mengirim satu pesan WS.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');

const SRC_DB = path.join(__dirname, '..', '..', 'dvr_monitor.db');
const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pantau-live-'));
const TMP_DB = path.join(TMP_DIR, 'test.db');
{
  const src = new Database(SRC_DB, { readonly: true });
  src.exec(`VACUUM INTO '${TMP_DB.replace(/'/g, "''")}'`);
  src.close();
}
process.env.DB_PATH = TMP_DB;
process.env.THUMBNAIL_DIR = path.join(TMP_DIR, 'thumbs');
delete process.env.GO2RTC_URL;

const jwt = require('jsonwebtoken');
const db = require('../database');
const { createApp } = require('../app');
const { JWT_SECRET } = require('../middleware/auth');
const { attachLiveWs } = require('../lib/go2rtcProxy');

// ---------- Data uji ----------
const cam = db
  .prepare(
    `SELECT d.id dvrId, c.channel_no ch FROM cameras c JOIN dvr_devices d ON d.id = c.dvr_id
     WHERE d.is_active = 1 AND d.ip_address LIKE '%.%' ORDER BY d.id, c.channel_no LIMIT 1`,
  )
  .get();
db.prepare(`UPDATE dvr_devices SET status = 'online', username = 'adm', password = 'p@ss:1' WHERE id = ?`).run(cam.dvrId);

const superadmin = db.prepare(`SELECT id, username, role FROM users WHERE role = 'superadmin' LIMIT 1`).get();
const scopedId = db
  .prepare(`INSERT INTO users (username, password, full_name, role, is_active) VALUES ('live_test_scoped', 'x', 'Tes', 'it_support', 1)`)
  .run().lastInsertRowid;
db.prepare(`INSERT INTO user_scopes (user_id, scope_type, scope_id) VALUES (?, 'location', -1)`).run(scopedId);

const sign = (u) => jwt.sign({ id: u.id, username: u.username, role: u.role }, JWT_SECRET, { expiresIn: '1h' });
const ADMIN_TOKEN = sign(superadmin);
const SCOPED_TOKEN = sign({ id: scopedId, username: 'live_test_scoped', role: 'it_support' });

// ---------- go2rtc palsu ----------
let upstream = []; // request upgrade yang sampai ke go2rtc palsu
const fake = http.createServer((req, res) => res.writeHead(404).end());
fake.on('upgrade', (req, socket) => {
  upstream.push({ url: req.url, headers: req.headers });
  const accept = crypto.createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  const payload = Buffer.from(JSON.stringify({ type: 'mse', value: 'video/mp4; codecs="avc1.640029"' }));
  socket.write(Buffer.concat([Buffer.from([0x81, payload.length]), payload])); // frame teks, tanpa mask
  socket.on('error', () => {});
  fakeSockets.add(socket);
  socket.on('close', () => fakeSockets.delete(socket));
});
const fakeSockets = new Set();

let server;
let base;
before(async () => {
  fake.listen(0, '127.0.0.1');
  await new Promise((r) => fake.once('listening', r));
  server = createApp().listen(0);
  attachLiveWs(server);
  await new Promise((r) => server.once('listening', r));
  base = `127.0.0.1:${server.address().port}`;
});
after(() => {
  for (const s of fakeSockets) s.destroy(); // tunnel ikut tertutup
  server?.close();
  server?.closeAllConnections();
  fake.close();
});
beforeEach(() => {
  upstream = [];
  process.env.GO2RTC_URL = `http://127.0.0.1:${fake.address().port}`;
});

/** Buka WS, tunggu pesan pertama atau gagal. → { opened, message } */
function wsTry(query) {
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://${base}/api/live/ws?${new URLSearchParams(query)}`);
    let opened = false;
    const done = (message) => {
      clearTimeout(t);
      try { ws.close(); } catch { /* sudah tertutup */ }
      resolve({ opened, message });
    };
    const t = setTimeout(() => done(null), 3000);
    ws.onopen = () => { opened = true; };
    ws.onmessage = (e) => done(e.data);
    ws.onerror = () => done(null);
    ws.onclose = () => done(null);
  });
}

const valid = () => ({ dvr: cam.dvrId, ch: cam.ch, token: ADMIN_TOKEN });

// ---------- /api/live/config ----------
test('GET /api/live/config: wajib login', async () => {
  const r = await fetch(`http://${base}/api/live/config`);
  assert.equal(r.status, 401);
});

test('GET /api/live/config: go2rtc true/false sesuai GO2RTC_URL', async () => {
  const h = { Authorization: `Bearer ${ADMIN_TOKEN}` };
  assert.deepEqual(await (await fetch(`http://${base}/api/live/config`, { headers: h })).json(), { go2rtc: true });
  delete process.env.GO2RTC_URL;
  assert.deepEqual(await (await fetch(`http://${base}/api/live/config`, { headers: h })).json(), { go2rtc: false });
});

// ---------- WebSocket /api/live/ws ----------
test('WS: user login + DVR dalam scope → tersambung ke go2rtc, pesan diteruskan', async () => {
  const r = await wsTry(valid());
  assert.equal(r.opened, true);
  assert.match(String(r.message), /"type":"mse"/);
  assert.equal(upstream.length, 1);
  const u = new URL(upstream[0].url, 'http://x');
  assert.equal(u.pathname, '/api/ws');
  assert.equal(u.searchParams.get('name'), `dvr${cam.dvrId}_ch${cam.ch}`);
  assert.match(u.searchParams.get('src'), /^rtsp:\/\/adm:p%40ss%3A1@/);
  assert.equal(u.searchParams.get('token'), null, 'JWT tidak diteruskan ke go2rtc');
  assert.equal(upstream[0].headers.origin, undefined, 'Origin browser tidak diteruskan');
});

test('WS: tanpa token → ditolak, go2rtc tidak dihubungi', async () => {
  const { token, ...q } = valid();
  const r = await wsTry(q);
  assert.equal(r.opened, false);
  assert.equal(upstream.length, 0);
});

test('WS: token palsu → ditolak', async () => {
  const r = await wsTry({ ...valid(), token: jwt.sign({ id: superadmin.id }, 'bukan-secret') });
  assert.equal(r.opened, false);
  assert.equal(upstream.length, 0);
});

test('WS: DVR di luar scope user → ditolak', async () => {
  const r = await wsTry({ ...valid(), token: SCOPED_TOKEN });
  assert.equal(r.opened, false);
  assert.equal(upstream.length, 0);
});

test('WS: channel tidak ada di DVR → ditolak', async () => {
  const r = await wsTry({ ...valid(), ch: 9999 });
  assert.equal(r.opened, false);
  assert.equal(upstream.length, 0);
});

test('WS: GO2RTC_URL kosong → ditolak', async () => {
  delete process.env.GO2RTC_URL;
  const r = await wsTry(valid());
  assert.equal(r.opened, false);
});

test('WS: go2rtc mati → ditolak tanpa crash', async () => {
  process.env.GO2RTC_URL = 'http://127.0.0.1:1'; // port tertutup
  const r = await wsTry(valid());
  assert.equal(r.opened, false);
  const h = await fetch(`http://${base}/api/health`);
  assert.equal(h.status, 200, 'server tetap hidup');
});

test('WS: path lain → ditolak (socket ditutup, tidak menggantung)', async () => {
  const r = await new Promise((resolve) => {
    const ws = new WebSocket(`ws://${base}/api/dvr`);
    const t = setTimeout(() => resolve('hang'), 3000);
    ws.onerror = () => { clearTimeout(t); resolve('closed'); };
    ws.onopen = () => { clearTimeout(t); resolve('open'); };
  });
  assert.equal(r, 'closed');
});
