const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const db = require('../database');
const { authenticateToken, JWT_SECRET } = require('../middleware/auth');

const router = express.Router();

// "admin123" dulu password bawaan akun admin dan tertulis di dokumentasi publik. Yang dicek hash
// tersimpan, bukan teks yang diketik, karena bcrypt juga menerima "admin123\0admin123".
const isPublicPassword = (hash) => bcrypt.compareSync('admin123', hash);

// bcryptjs 2.4.3 tidak berhenti pada karakter Unicode yang terpotong, jadi teks seperti itu ditolak dulu.
const isText = (value) => typeof value === 'string' && value.isWellFormed();

// POST /api/auth/login
router.post('/login', (req, res) => {
  const { username, password } = req.body;
  if (!username || !password) {
    return res.status(400).json({ error: 'Username dan password wajib diisi' });
  }

  const user = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
  if (!user || !user.is_active) {
    return res.status(401).json({ error: 'Username atau password salah' });
  }

  const valid = isText(password) && bcrypt.compareSync(password, user.password);
  if (!valid) {
    return res.status(401).json({ error: 'Username atau password salah' });
  }

  if (isPublicPassword(user.password)) {
    const { new_password } = req.body;
    if (!new_password) {
      return res.status(403).json({
        code: 'PASSWORD_CHANGE_REQUIRED',
        error: `Password akun ${user.username} masih bawaan dan diketahui publik. Muat ulang halaman ini (F5), lalu buat password baru.`,
      });
    }
    if (!isText(new_password) || new_password.length < 6) {
      return res.status(400).json({ error: 'Password baru minimal 6 karakter' });
    }
    const hashed = bcrypt.hashSync(new_password, 10);
    if (isPublicPassword(hashed)) {
      return res.status(400).json({ error: 'Password baru harus berbeda dari password bawaan' });
    }
    db.prepare('UPDATE users SET password = ? WHERE id = ?').run(hashed, user.id);
    db.prepare('INSERT INTO activity_logs (user_id, action, detail) VALUES (?, ?, ?)')
      .run(user.id, 'RESET_PASSWORD', `${user.username} — Ganti password bawaan saat login`);
  }

  const token = jwt.sign(
    { id: user.id, username: user.username, role: user.role },
    JWT_SECRET,
    { expiresIn: '7d' }
  );

  db.prepare("UPDATE users SET last_login = datetime('now','localtime') WHERE id = ?").run(user.id);
  db.prepare('INSERT INTO activity_logs (user_id, action, detail) VALUES (?, ?, ?)')
    .run(user.id, 'LOGIN', `${user.username} — Login berhasil`);

  res.json({
    token,
    user: {
      id: user.id,
      username: user.username,
      full_name: user.full_name,
      email: user.email,
      role: user.role
    }
  });
});

// GET /api/auth/me — data user yang sedang login, dipanggil tiap kali aplikasi dibuka/refresh
// supaya perubahan role/status dari admin langsung kepakai tanpa perlu login ulang manual
router.get('/me', authenticateToken, (req, res) => {
  const user = db.prepare(`
    SELECT id, username, full_name, email, role, is_active, created_at, last_login
    FROM users WHERE id = ?
  `).get(req.user.id);

  if (!user || !user.is_active) {
    return res.status(401).json({ error: 'User tidak ditemukan atau sudah dinonaktifkan' });
  }

  res.json(user);
});

// POST /api/auth/logout — JWT bersifat stateless (token dihapus di browser),
// endpoint ini hanya mencatat aktivitas. Sebelumnya dipanggil frontend tapi belum ada (404).
router.post('/logout', authenticateToken, (req, res) => {
  db.prepare('INSERT INTO activity_logs (user_id, action, detail) VALUES (?, ?, ?)')
    .run(req.user.id, 'LOGOUT', `${req.user.username} — Logout`);
  res.json({ message: 'Logout berhasil' });
});

module.exports = router;
