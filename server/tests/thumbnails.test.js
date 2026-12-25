// Tes foto kamera di /thumbnails. Jalankan: node --test "server/tests/*.test.js"
// Memakai database baru di folder temp, dvr_monitor.db asli tidak disentuh. DVR diganti server palsu.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pantau-foto-'));
process.env.DB_PATH = path.join(TMP_DIR, 'test.db');
process.env.THUMBNAIL_DIR = path.join(TMP_DIR, 'thumbs');
process.env.JWT_SECRET = 'rahasia-tes';

const jwt = require('jsonwebtoken');
const db = require('../database');
const { createApp } = require('../app');
const { JWT_SECRET } = require('../middleware/auth');

function addUser(username, role) {
  const id = db.prepare("INSERT INTO users (username, password, full_name, role) VALUES (?, 'x', ?, ?)").run(username, username, role).lastInsertRowid;
  return jwt.sign({ id, username, role }, JWT_SECRET);
}

// Penjaga hanya boleh melihat lokasi DVR pertama.
const [milik, lain] = db.prepare('SELECT id, location_id FROM dvr_devices ORDER BY id LIMIT 2').all();
const SUPERADMIN = addUser('siti', 'superadmin');
const PENJAGA = addUser('budi', 'viewer');
db.prepare("INSERT INTO user_scopes (user_id, scope_type, scope_id) SELECT id, 'location', ? FROM users WHERE username = 'budi'").run(milik.location_id);

const isiFoto = (dvr) => `foto kamera DVR ${dvr.id}`;
for (const dvr of [milik, lain]) fs.writeFileSync(path.join(process.env.THUMBNAIL_DIR, `cam_${dvr.id}_1.jpg`), isiFoto(dvr));

let panggilanDvr = 0;
const dvrPalsu = http.createServer((req, res) => {
  panggilanDvr++;
  res.writeHead(404).end();
});

let server;
let base;
before(async () => {
  dvrPalsu.listen(0, '127.0.0.1');
  await new Promise((r) => dvrPalsu.once('listening', r));
  db.prepare("UPDATE dvr_devices SET ip_address = '127.0.0.1', port = ?, rtsp_port = 1, status = 'online', protocol = 'isapi'").run(dvrPalsu.address().port);
  server = createApp().listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server?.close();
  dvrPalsu.close();
  db.close();
  fs.rmSync(TMP_DIR, { recursive: true, force: true });
});

const buka = async (nama, token) => {
  const r = await fetch(`${base}/thumbnails/${nama}${token ? `?t=1&token=${token}` : ''}`);
  return { status: r.status, tipe: r.headers.get('content-type'), cache: r.headers.get('cache-control'), isi: await r.text() };
};
const foto = (dvr) => `cam_${dvr.id}_1.jpg`;

test('tanpa login: foto ditolak 401', async () => {
  const r = await buka(foto(milik));
  assert.equal(r.status, 401);
  assert.ok(!r.isi.includes(isiFoto(milik)));
});

test('balasan 401 berupa gambar, supaya tab lama tidak beralih ke rute yang menghubungi DVR', async () => {
  const r = await buka(foto(milik));
  assert.match(r.tipe, /^image\/svg\+xml/);
  assert.match(r.isi, /Muat ulang halaman/);
});

test('token palsu: foto ditolak 403', async () => {
  assert.equal((await buka(foto(milik), jwt.sign({ id: 1 }, 'bukan-secret'))).status, 403);
});

test('user login melihat foto, dan foto tidak disimpan cache bersama', async () => {
  const r = await buka(foto(milik), SUPERADMIN);
  assert.equal(r.status, 200);
  assert.equal(r.tipe, 'image/jpeg');
  assert.equal(r.isi, isiFoto(milik));
  assert.match(r.cache, /private/);
});

test('batas lokasi berlaku: foto DVR di luar scope dibalas 404', async () => {
  assert.equal((await buka(foto(milik), PENJAGA)).status, 200);
  assert.equal((await buka(foto(lain), PENJAGA)).status, 404);
});

test('nama file yang disamarkan tidak melewati batas lokasi', async () => {
  const samaran = [
    `%63am_${lain.id}_1.jpg`,
    `/cam_${lain.id}_1.jpg`,
    `CAM_${lain.id}_1.JPG`,
    `cam_${milik.id}_1.jpg%2F..%2Fcam_${lain.id}_1.jpg`,
  ];
  for (const nama of samaran) {
    const r = await buka(nama, PENJAGA);
    assert.equal(r.status, 404, nama);
    assert.ok(!r.isi.includes(isiFoto(lain)), nama);
  }
});

test('foto lama dikirim dari disk tanpa menghubungi DVR', async () => {
  const kemarin = new Date(Date.now() - 24 * 60 * 60 * 1000);
  fs.utimesSync(path.join(process.env.THUMBNAIL_DIR, foto(milik)), kemarin, kemarin);
  assert.equal((await buka(foto(milik), SUPERADMIN)).status, 200);
  assert.equal(panggilanDvr, 0);
});
