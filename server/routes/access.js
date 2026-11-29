const express = require('express');
const db = require('../database');
const { authenticateToken, requireRole } = require('../middleware/auth');

const router = express.Router();

// GET /api/access/user/:userId — akses seorang user
router.get('/user/:userId', authenticateToken, requireRole('superadmin', 'admin'), (req, res) => {
  const access = db.prepare(`
    SELECT ua.*, d.name as dvr_name, d.ip_address, c.name as camera_name, c.channel_no
    FROM user_access ua
    LEFT JOIN dvr_devices d ON d.id = ua.dvr_id
    LEFT JOIN cameras c ON c.id = ua.camera_id
    WHERE ua.user_id = ?
    ORDER BY d.name, c.channel_no
  `).all(req.params.userId);
  res.json(access);
});

// POST /api/access — berikan akses DVR ke user
router.post('/', authenticateToken, requireRole('superadmin', 'admin'), (req, res) => {
  const { user_id, dvr_id, can_view, can_playback, can_ptz } = req.body;
  if (!user_id || !dvr_id) return res.status(400).json({ error: 'user_id dan dvr_id wajib diisi' });

  try {
    // Upsert: update jika sudah ada, insert jika belum
    const existing = db.prepare('SELECT id FROM user_access WHERE user_id = ? AND dvr_id = ? AND camera_id IS NULL').get(user_id, dvr_id);

    if (existing) {
      db.prepare(`
        UPDATE user_access SET can_view=?, can_playback=?, can_ptz=? WHERE id=?
      `).run(can_view ? 1 : 0, can_playback ? 1 : 0, can_ptz ? 1 : 0, existing.id);
    } else {
      db.prepare(`
        INSERT INTO user_access (user_id, dvr_id, can_view, can_playback, can_ptz)
        VALUES (?, ?, ?, ?, ?)
      `).run(user_id, dvr_id, can_view ? 1 : 0, can_playback ? 1 : 0, can_ptz ? 1 : 0);
    }

    const dvr = db.prepare('SELECT name FROM dvr_devices WHERE id = ?').get(dvr_id);
    const user = db.prepare('SELECT username FROM users WHERE id = ?').get(user_id);
    db.prepare("INSERT INTO activity_logs (user_id, action, detail) VALUES (?, ?, ?)")
      .run(req.user.id, 'GRANT_ACCESS', `Berikan akses DVR "${dvr?.name}" ke user "${user?.username}"`);

    res.json({ message: 'Akses berhasil disimpan' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/access/bulk — berikan akses semua DVR ke user
router.post('/bulk', authenticateToken, requireRole('superadmin', 'admin'), (req, res) => {
  const { user_id, dvr_ids, can_view, can_playback, can_ptz } = req.body;
  if (!user_id || !dvr_ids?.length) return res.status(400).json({ error: 'user_id dan dvr_ids wajib diisi' });

  const insertOrUpdate = db.prepare(`
    INSERT INTO user_access (user_id, dvr_id, can_view, can_playback, can_ptz)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(user_id, dvr_id) DO UPDATE SET can_view=excluded.can_view, can_playback=excluded.can_playback, can_ptz=excluded.can_ptz
  `);

  const insertMany = db.transaction((ids) => {
    for (const dvrId of ids) {
      try {
        insertOrUpdate.run(user_id, dvrId, can_view ? 1 : 0, can_playback ? 1 : 0, can_ptz ? 1 : 0);
      } catch (e) { /* skip duplicate */ }
    }
  });

  insertMany(dvr_ids);
  res.json({ message: `Akses ke ${dvr_ids.length} DVR berhasil disimpan` });
});

// DELETE /api/access/:id — cabut akses
router.delete('/:id', authenticateToken, requireRole('superadmin', 'admin'), (req, res) => {
  db.prepare('DELETE FROM user_access WHERE id = ?').run(req.params.id);
  res.json({ message: 'Akses berhasil dicabut' });
});

// DELETE /api/access/user/:userId/dvr/:dvrId — cabut akses DVR dari user
router.delete('/user/:userId/dvr/:dvrId', authenticateToken, requireRole('superadmin', 'admin'), (req, res) => {
  db.prepare('DELETE FROM user_access WHERE user_id = ? AND dvr_id = ?').run(req.params.userId, req.params.dvrId);
  res.json({ message: 'Akses berhasil dicabut' });
});

// GET /api/access/user/:userId/scopes — akses Region/Area/Location seorang user
router.get('/user/:userId/scopes', authenticateToken, requireRole('superadmin', 'admin'), (req, res) => {
  const user = db.prepare('SELECT id, access_all_locations FROM users WHERE id = ?').get(req.params.userId);
  if (!user) return res.status(404).json({ error: 'User tidak ditemukan' });

  const rows = db.prepare('SELECT scope_type, scope_id FROM user_scopes WHERE user_id = ?').all(req.params.userId);

  res.json({
    allLocations: !!user.access_all_locations,
    regionIds: rows.filter(r => r.scope_type === 'region').map(r => r.scope_id),
    areaIds: rows.filter(r => r.scope_type === 'area').map(r => r.scope_id),
    locationIds: rows.filter(r => r.scope_type === 'location').map(r => r.scope_id)
  });
});

// POST /api/access/user/:userId/scopes — atur akses Region/Area/Location seorang user
router.post('/user/:userId/scopes', authenticateToken, requireRole('superadmin', 'admin'), (req, res) => {
  const { all_locations, region_ids, area_ids, location_ids } = req.body;
  const user = db.prepare('SELECT id, username FROM users WHERE id = ?').get(req.params.userId);
  if (!user) return res.status(404).json({ error: 'User tidak ditemukan' });

  const regionIds = Array.isArray(region_ids) ? region_ids : [];
  const areaIds = Array.isArray(area_ids) ? area_ids : [];
  const locationIds = Array.isArray(location_ids) ? location_ids : [];

  const applyChanges = db.transaction(() => {
    db.prepare('UPDATE users SET access_all_locations = ? WHERE id = ?').run(all_locations ? 1 : 0, req.params.userId);
    db.prepare('DELETE FROM user_scopes WHERE user_id = ?').run(req.params.userId);
    if (!all_locations) {
      const insert = db.prepare('INSERT OR IGNORE INTO user_scopes (user_id, scope_type, scope_id) VALUES (?, ?, ?)');
      for (const id of regionIds) insert.run(req.params.userId, 'region', id);
      for (const id of areaIds) insert.run(req.params.userId, 'area', id);
      for (const id of locationIds) insert.run(req.params.userId, 'location', id);
    }
  });
  applyChanges();

  const totalScopes = regionIds.length + areaIds.length + locationIds.length;
  db.prepare("INSERT INTO activity_logs (user_id, action, detail) VALUES (?, ?, ?)")
    .run(req.user.id, 'SET_LOCATION_ACCESS', `Atur akses lokasi untuk user "${user.username}"${all_locations ? ' (semua lokasi)' : ` (${totalScopes} scope)`}`);

  res.json({ message: 'Akses lokasi berhasil disimpan' });
});

// GET /api/access/user/:userId/menu-access — status akses menu tambahan (mis. Manajemen User)
router.get('/user/:userId/menu-access', authenticateToken, requireRole('superadmin', 'admin'), (req, res) => {
  const user = db.prepare('SELECT id, role, can_manage_users FROM users WHERE id = ?').get(req.params.userId);
  if (!user) return res.status(404).json({ error: 'User tidak ditemukan' });

  res.json({ canManageUsers: !!user.can_manage_users });
});

// POST /api/access/user/:userId/menu-access — berikan/cabut akses menu "Manajemen User" ke user tertentu
router.post('/user/:userId/menu-access', authenticateToken, requireRole('superadmin', 'admin'), (req, res) => {
  const { can_manage_users } = req.body;
  const user = db.prepare('SELECT id, username, role FROM users WHERE id = ?').get(req.params.userId);
  if (!user) return res.status(404).json({ error: 'User tidak ditemukan' });
  if (['superadmin', 'admin'].includes(user.role)) {
    return res.status(400).json({ error: `Role "${user.role}" sudah otomatis memiliki akses ke menu ini` });
  }

  db.prepare('UPDATE users SET can_manage_users = ? WHERE id = ?').run(can_manage_users ? 1 : 0, req.params.userId);

  db.prepare("INSERT INTO activity_logs (user_id, action, detail) VALUES (?, ?, ?)")
    .run(req.user.id, 'SET_MENU_ACCESS', `Atur akses menu "Manajemen User" untuk "${user.username}": ${can_manage_users ? 'diberikan' : 'dicabut'}`);

  res.json({ message: 'Akses menu berhasil disimpan' });
});

// GET /api/access/matrix — matrix akses semua user vs semua DVR
router.get('/matrix', authenticateToken, requireRole('superadmin', 'admin'), (req, res) => {
  const users = db.prepare("SELECT id, username, full_name, role FROM users WHERE is_active = 1 AND role NOT IN ('superadmin') ORDER BY full_name").all();
  const dvrs = db.prepare('SELECT id, name, location FROM dvr_devices WHERE is_active = 1 ORDER BY name').all();
  const accesses = db.prepare('SELECT * FROM user_access WHERE camera_id IS NULL').all();

  res.json({ users, dvrs, accesses });
});

// GET /api/access/logs — log aktivitas
router.get('/logs', authenticateToken, requireRole('superadmin', 'admin'), (req, res) => {
  const limit = parseInt(req.query.limit) || 50;
  const logs = db.prepare(`
    SELECT l.*, u.username, u.full_name FROM activity_logs l
    LEFT JOIN users u ON u.id = l.user_id
    ORDER BY l.created_at DESC LIMIT ?
  `).all(limit);
  res.json(logs);
});

module.exports = router;
