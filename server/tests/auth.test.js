// Tes password bawaan admin. Jalankan: node --test "server/tests/*.test.js"
// Memakai database baru di folder temp, dvr_monitor.db asli tidak disentuh.
const { test, describe, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pantau-auth-'));
process.env.DB_PATH = path.join(TMP_DIR, 'test.db');
process.env.THUMBNAIL_DIR = path.join(TMP_DIR, 'thumbs');
process.env.JWT_SECRET = 'rahasia-tes';
process.env.ADMIN_INITIAL_PASSWORD = '';

const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const Database = require('better-sqlite3');

// Password awal hanya ditulis ke log saat database dibuat, jadi log ditangkap di sini.
const logs = [];
const { log } = console;
console.log = (...args) => logs.push(args.join(' '));
const db = require('../database');
console.log = log;
const { createApp } = require('../app');

const BAWAAN = 'admin123';
// bcrypt mengulang kunci "admin123\0", jadi teks ini cocok dengan hash "admin123".
const BAWAAN_NUL = 'admin123\0admin123';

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

async function login(body) {
  const r = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', ...body }),
  });
  return { status: r.status, ...(await r.json()) };
}
const me = (token) => fetch(`${base}/api/auth/me`, { headers: { Authorization: `Bearer ${token}` } });
const hashOf = (username, from = db) => from.prepare('SELECT password FROM users WHERE username = ?').get(username).password;
const adminHash = () => hashOf('admin');
const passwordDiLog = (teks) => teks.match(/Password awal[^:]*: (\S{12,})/)?.[1];

/** Instalasi baru di proses terpisah. → { log, hash } */
function instalasiBaru(file, env) {
  const DB_PATH = path.join(TMP_DIR, file);
  const log = execFileSync(process.execPath, ['-e', "require('./server/database')"], {
    cwd: path.join(__dirname, '..', '..'),
    env: { ...process.env, ...env, DB_PATH },
    encoding: 'utf8',
  });
  const baru = new Database(DB_PATH, { readonly: true });
  const hash = hashOf('admin', baru);
  baru.close();
  return { log, hash };
}

test('database baru: admin123 ditolak, password acak di log bisa dipakai', async () => {
  assert.equal((await login({ password: BAWAAN })).status, 401);
  const acak = passwordDiLog(logs.join('\n'));
  assert.ok(acak, 'password awal tercetak di log');
  assert.equal((await login({ password: acak })).status, 200);
});

test('password awal berbeda tiap instalasi, dan yang dari .env tidak ditulis ke log', () => {
  const acak = instalasiBaru('acak.db', {});
  assert.ok(bcrypt.compareSync(passwordDiLog(acak.log), acak.hash));
  assert.notEqual(passwordDiLog(acak.log), passwordDiLog(logs.join('\n')));

  const dariEnv = instalasiBaru('env.db', { ADMIN_INITIAL_PASSWORD: 'dari-env-9' });
  assert.ok(bcrypt.compareSync('dari-env-9', dariEnv.hash));
  assert.ok(!dariEnv.log.includes('dari-env-9'));
});

test('sesi yang dibuat sebelum update ini berakhir', async () => {
  const admin = db.prepare("SELECT id, username, role FROM users WHERE username = 'admin'").get();
  const tokenLama = jwt.sign(admin, process.env.JWT_SECRET, { expiresIn: '7d' });
  assert.equal((await me(tokenLama)).status, 403);
});

describe('akun yang masih memakai password bawaan', () => {
  beforeEach(() => {
    db.prepare("UPDATE users SET password = ? WHERE username = 'admin'").run(bcrypt.hashSync(BAWAAN, 4));
  });

  test('tidak dapat token sampai password baru dibuat', async () => {
    const tolak = await login({ password: BAWAAN });
    assert.equal(tolak.status, 403);
    assert.equal(tolak.code, 'PASSWORD_CHANGE_REQUIRED');
    assert.equal(tolak.token, undefined);

    const ganti = await login({ password: BAWAAN, new_password: 'kopi-susu-9' });
    assert.equal(ganti.status, 200);
    assert.equal((await me(ganti.token)).status, 200);

    assert.equal((await login({ password: BAWAAN })).status, 401, 'password bawaan mati');
    assert.equal((await login({ password: 'kopi-susu-9' })).status, 200, 'password baru jalan');
  });

  test('berlaku untuk akun mana pun, dan hanya akun itu yang berubah', async () => {
    db.prepare("INSERT INTO users (username, password, full_name, role) VALUES ('budi', ?, 'Budi', 'viewer')").run(bcrypt.hashSync(BAWAAN, 4));
    const sebelum = adminHash();
    const tolak = await login({ username: 'budi', password: BAWAAN });
    assert.equal(tolak.code, 'PASSWORD_CHANGE_REQUIRED');
    assert.doesNotMatch(tolak.error, /token/i, 'frontend menganggap 403 berisi kata token sebagai sesi habis');

    const ganti = await login({ username: 'budi', password: BAWAAN, new_password: 'kopi-susu-9' });
    assert.equal(ganti.user.username, 'budi');
    assert.ok(bcrypt.compareSync('kopi-susu-9', hashOf('budi')));
    assert.equal(adminHash(), sebelum, 'password admin tidak ikut berubah');
    const catatan = db.prepare('SELECT detail FROM activity_logs').all().map((l) => l.detail).join('\n');
    assert.match(catatan, /budi — Ganti password bawaan/);
    assert.ok(!catatan.includes('kopi-susu-9'), 'password baru tidak masuk log aktivitas');
  });

  test('karakter Unicode yang terpotong ditolak, tidak membuat server macet', async () => {
    assert.equal((await login({ password: 'x\ud800' })).status, 401);
    assert.equal((await login({ password: BAWAAN, new_password: 'abcdef\ud800' })).status, 400);
  });

  test('teks lain yang cocok dengan hash yang sama ikut ditolak', async () => {
    const r = await login({ password: BAWAAN_NUL });
    assert.equal(r.status, 403);
    assert.equal(r.token, undefined);
  });

  test('password baru ditolak bila pendek, bukan teks, atau sama dengan bawaan', async () => {
    const sebelum = adminHash();
    for (const new_password of ['lima5', 1234567, BAWAAN, BAWAAN_NUL]) {
      const r = await login({ password: BAWAAN, new_password });
      assert.equal(r.status, 400, JSON.stringify(new_password));
      assert.equal(r.token, undefined);
    }
    assert.equal(adminHash(), sebelum);
  });

  test('new_password tidak mengubah apa pun bila password lama salah atau bukan bawaan', async () => {
    const sebelum = adminHash();
    assert.equal((await login({ password: 'salah', new_password: 'kopi-susu-9' })).status, 401);
    assert.equal(adminHash(), sebelum);

    const pribadi = bcrypt.hashSync('teh-manis-7', 4);
    db.prepare("UPDATE users SET password = ? WHERE username = 'admin'").run(pribadi);
    assert.equal((await login({ password: 'teh-manis-7', new_password: 'kopi-susu-9' })).status, 200);
    assert.equal(adminHash(), pribadi);
  });
});
