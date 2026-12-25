// Tes aturan memberi role di /api/users. Jalankan: node --test "server/tests/*.test.js"
// Memakai database baru di folder temp, dvr_monitor.db asli tidak disentuh.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pantau-users-'));
process.env.DB_PATH = path.join(TMP_DIR, 'test.db');
process.env.THUMBNAIL_DIR = path.join(TMP_DIR, 'thumbs');
process.env.JWT_SECRET = 'rahasia-tes';

const jwt = require('jsonwebtoken');
const db = require('../database');
const { createApp } = require('../app');
const { JWT_SECRET } = require('../middleware/auth');

function addUser(username, role, canManageUsers = 0) {
  const id = db
    .prepare("INSERT INTO users (username, password, full_name, role, can_manage_users) VALUES (?, 'x', ?, ?, ?)")
    .run(username, username, role, canManageUsers).lastInsertRowid;
  return { id, username, role, token: jwt.sign({ id, username, role }, JWT_SECRET) };
}
const superadmin = addUser('siti', 'superadmin');
const admin = addUser('andi', 'admin');
const pengelola = addUser('putu', 'viewer', 1); // hanya diberi izin kelola user
const viewer = addUser('budi', 'viewer');

let server;
let base;
before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server?.close();
  db.close();
  fs.rmSync(TMP_DIR, { recursive: true, force: true });
});
beforeEach(() => {
  const reset = db.prepare('UPDATE users SET role = ? WHERE id = ?');
  for (const u of [superadmin, admin, pengelola, viewer]) reset.run(u.role, u.id);
});

const kirim = (method, url, pelaku, body) =>
  fetch(`${base}${url}`, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${pelaku.token}` },
    body: JSON.stringify(body),
  });
const edit = (pelaku, target, body) => kirim('PUT', `/api/users/${target.id}`, pelaku, body);
const tambah = (pelaku, username, role) => kirim('POST', '/api/users', pelaku, { username, password: 'kopi-susu-9', full_name: username, role });
const roleOf = (username) => db.prepare('SELECT role FROM users WHERE username = ?').get(username)?.role;

test('admin tidak bisa menjadikan dirinya atau user lain superadmin', async () => {
  for (const target of [admin, viewer]) {
    assert.equal((await edit(admin, target, { role: 'superadmin' })).status, 403);
    assert.equal(roleOf(target.username), target.role);
  }
});

// better-sqlite3 membentangkan array jadi beberapa parameter "?", jadi isinya bisa mendarat di kolom role.
test('array di body tidak bisa dipakai untuk menjadi superadmin', async () => {
  assert.equal((await edit(admin, admin, { role: ['superadmin'] })).status, 400);
  assert.equal(roleOf('andi'), 'admin');

  await edit(admin, admin, { full_name: ['Andi', 'andi@contoh.id', 'superadmin'], email: [], is_active: [] });
  assert.equal(roleOf('andi'), 'admin');

  assert.equal((await tambah(admin, 'selundupan', ['superadmin'])).status, 400);
  assert.equal(roleOf('selundupan'), undefined);
});

test('superadmin tetap bisa memberi role superadmin', async () => {
  assert.equal((await edit(superadmin, viewer, { role: 'superadmin' })).status, 200);
  assert.equal(roleOf('budi'), 'superadmin');
  assert.equal((await tambah(superadmin, 'wakil', 'superadmin')).status, 201);
  assert.equal(roleOf('wakil'), 'superadmin');
});

test('admin tetap bisa mengubah data dan role lain', async () => {
  assert.equal((await edit(admin, viewer, { full_name: 'Budi Baru', email: 'budi@contoh.id', role: 'operator', is_active: 0 })).status, 200);
  const row = db.prepare('SELECT full_name, email, role, is_active FROM users WHERE id = ?').get(viewer.id);
  assert.deepEqual(row, { full_name: 'Budi Baru', email: 'budi@contoh.id', role: 'operator', is_active: 0 });

  // Field yang tidak dikirim tidak berubah.
  assert.equal((await edit(admin, viewer, { is_active: 1 })).status, 200);
  const sesudah = db.prepare('SELECT full_name, email, role, is_active FROM users WHERE id = ?').get(viewer.id);
  assert.deepEqual(sesudah, { ...row, is_active: 1 });
});

test('user yang hanya punya izin kelola user tidak bisa memberi role admin', async () => {
  assert.equal((await edit(pengelola, viewer, { role: 'admin' })).status, 403);
  assert.equal((await tambah(pengelola, 'titipan', 'admin')).status, 403);
  assert.equal((await edit(pengelola, viewer, { role: 'operator' })).status, 200);
  assert.equal((await tambah(pengelola, 'baru', 'viewer')).status, 201);
});
