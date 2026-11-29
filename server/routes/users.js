const express = require('express');
const bcrypt = require('bcryptjs');
const db = require('../database');
const { authenticateToken, requireRole, requireUserManagement } = require('../middleware/auth');

const router = express.Router();

// Role dianggap "privileged" kalau admin/superadmin bawaan, atau role custom yang
// diberi izin kelola apa pun / akses semua lokasi — dipakai untuk mencegah user yang
// didelegasikan (bukan admin/superadmin) menaikkan privilege orang lain lewat role custom.
function isPrivilegedRole(roleKey) {
  if (roleKey === 'superadmin' || roleKey === 'admin') return true;
  const role = db.prepare('SELECT * FROM roles WHERE key = ?').get(roleKey);
  if (!role) return false;
  return !!(role.can_manage_dvr || role.can_manage_users || role.can_manage_locations || role.access_all_locations_default);
}

// GET /api/users — daftar semua user
router.get('/', authenticateToken, requireUserManagement, (req, res) => {
  const users = db.prepare(`
    SELECT id, username, full_name, email, role, is_active, created_at, last_login
    FROM users ORDER BY full_name
  `).all();
  res.json(users);
});

// POST /api/users — tambah user baru
router.post('/', authenticateToken, requireUserManagement, (req, res) => {
  const { username, password, full_name, email, role } = req.body;
  if (!username || !password || !full_name) {
    return res.status(400).json({ error: 'Username, password, dan nama lengkap wajib diisi' });
  }
  if (password.length < 6) return res.status(400).json({ error: 'Password minimal 6 karakter' });

  const roleRow = db.prepare('SELECT key FROM roles WHERE key = ?').get(role || 'viewer');
  if (!roleRow) return res.status(400).json({ error: 'Role tidak valid' });

  if (req.user.role !== 'superadmin' && role === 'superadmin') {
    return res.status(403).json({ error: 'Hanya superadmin yang bisa membuat superadmin' });
  }
  if (!['superadmin', 'admin'].includes(req.user.role) && isPrivilegedRole(role || 'viewer')) {
    return res.status(403).json({ error: 'Anda tidak memiliki izin untuk membuat user dengan role ini' });
  }

  try {
    const hashed = bcrypt.hashSync(password, 10);
    const result = db.prepare(`
      INSERT INTO users (username, password, full_name, email, role)
      VALUES (?, ?, ?, ?, ?)
    `).run(username, hashed, full_name, email || '', role || 'viewer');

    db.prepare("INSERT INTO activity_logs (user_id, action, detail) VALUES (?, ?, ?)")
      .run(req.user.id, 'ADD_USER', `Tambah user: ${username} (${role})`);

    res.status(201).json({ id: result.lastInsertRowid, message: 'User berhasil dibuat' });
  } catch (err) {
    if (err.message.includes('UNIQUE')) return res.status(400).json({ error: 'Username sudah digunakan' });
    res.status(500).json({ error: err.message });
  }
});

// PUT /api/users/:id — edit user
router.put('/:id', authenticateToken, requireUserManagement, (req, res) => {
  const { full_name, email, role, is_active } = req.body;
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
  if (!user) return res.status(404).json({ error: 'User tidak ditemukan' });

  // Hanya superadmin yang bisa mengubah akun superadmin
  if (req.user.role !== 'superadmin' && user.role === 'superadmin') {
    return res.status(403).json({ error: 'Tidak dapat mengubah akun superadmin' });
  }
  if (role) {
    const roleRow = db.prepare('SELECT key FROM roles WHERE key = ?').get(role);
    if (!roleRow) return res.status(400).json({ error: 'Role tidak valid' });
    if (!['superadmin', 'admin'].includes(req.user.role) && isPrivilegedRole(role)) {
      return res.status(403).json({ error: 'Anda tidak memiliki izin untuk memberikan role ini' });
    }
  }

  db.prepare(`
    UPDATE users SET full_name=?, email=?, role=?, is_active=? WHERE id=?
  `).run(
    full_name || user.full_name,
    email !== undefined ? email : user.email,
    role || user.role,
    is_active !== undefined ? is_active : user.is_active,
    req.params.id
  );

  res.json({ message: 'User berhasil diperbarui' });
});

// POST /api/users/:id/reset-password — reset password user
router.post('/:id/reset-password', authenticateToken, requireUserManagement, (req, res) => {
  const { new_password } = req.body;
  if (!new_password || new_password.length < 6) {
    return res.status(400).json({ error: 'Password baru minimal 6 karakter' });
  }

  const target = db.prepare('SELECT role FROM users WHERE id = ?').get(req.params.id);
  if (target && target.role === 'superadmin' && req.user.role !== 'superadmin') {
    return res.status(403).json({ error: 'Tidak dapat mereset password akun superadmin' });
  }

  const hashed = bcrypt.hashSync(new_password, 10);
  db.prepare('UPDATE users SET password = ? WHERE id = ?').run(hashed, req.params.id);

  db.prepare("INSERT INTO activity_logs (user_id, action, detail) VALUES (?, ?, ?)")
    .run(req.user.id, 'RESET_PASSWORD', `Reset password user ID: ${req.params.id}`);

  res.json({ message: 'Password berhasil direset' });
});

// DELETE /api/users/:id — hapus permanen user (bukan sekadar nonaktifkan)
router.delete('/:id', authenticateToken, requireRole('superadmin'), (req, res) => {
  if (parseInt(req.params.id) === req.user.id) {
    return res.status(400).json({ error: 'Tidak dapat menghapus akun sendiri' });
  }

  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
  if (!user) return res.status(404).json({ error: 'User tidak ditemukan' });

  // Cegah menghapus superadmin terakhir — kalau ini satu-satunya, sistem jadi tidak
  // bisa dikelola sama sekali (tidak ada yang bisa membuat superadmin baru).
  if (user.role === 'superadmin') {
    const superadminCount = db.prepare("SELECT COUNT(*) as c FROM users WHERE role = 'superadmin'").get().c;
    if (superadminCount <= 1) {
      return res.status(400).json({ error: 'Tidak dapat menghapus superadmin terakhir' });
    }
  }

  // Lepas referensi di activity_logs dulu (riwayat tetap ada, hanya user_id jadi kosong)
  // supaya tidak kena FOREIGN KEY constraint saat user dihapus permanen.
  // user_access & user_scopes sudah ON DELETE CASCADE, otomatis ikut terhapus.
  db.prepare('UPDATE activity_logs SET user_id = NULL WHERE user_id = ?').run(req.params.id);
  db.prepare('DELETE FROM users WHERE id = ?').run(req.params.id);

  db.prepare("INSERT INTO activity_logs (user_id, action, detail) VALUES (?, ?, ?)")
    .run(req.user.id, 'DELETE_USER', `Hapus permanen user: ${user.username}`);

  res.json({ message: 'User berhasil dihapus permanen' });
});

module.exports = router;
