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

// Aturan memberi role, dipakai saat membuat dan mengedit user. → null bila boleh.
function checkRoleGrant(actor, role) {
  // Wajib teks: better-sqlite3 membaca ["superadmin"] sebagai "superadmin", tetapi === di bawah tidak.
  const exists = typeof role === 'string' && db.prepare('SELECT 1 FROM roles WHERE key = ?').get(role);
  if (!exists) return { status: 400, error: 'Role tidak valid' };
  if (actor.role !== 'superadmin' && role === 'superadmin') {
    return { status: 403, error: 'Hanya superadmin yang bisa memberi role superadmin' };
  }
  if (!['superadmin', 'admin'].includes(actor.role) && isPrivilegedRole(role)) {
    return { status: 403, error: 'Anda tidak memiliki izin untuk memberikan role ini' };
  }
  return null;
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

  const denied = checkRoleGrant(req.user, role || 'viewer');
  if (denied) return res.status(denied.status).json({ error: denied.error });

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
  const denied = role && checkRoleGrant(req.user, role);
  if (denied) return res.status(denied.status).json({ error: denied.error });

  // Parameter bernama: dengan "?", array di full_name dibentangkan dan isinya bisa mendarat di kolom role.
  db.prepare(`
    UPDATE users SET full_name=@full_name, email=@email, role=@role, is_active=@is_active WHERE id=@id
  `).run({
    full_name: full_name || user.full_name,
    email: email !== undefined ? email : user.email,
    role: role || user.role,
    is_active: is_active !== undefined ? is_active : user.is_active,
    id: req.params.id
  });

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
