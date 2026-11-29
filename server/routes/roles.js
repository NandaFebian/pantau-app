const express = require('express');
const db = require('../database');
const { authenticateToken, requireRole, requirePermission } = require('../middleware/auth');

const router = express.Router();

// GET /api/roles/me/permissions — izin efektif user yang sedang login (role + override per-user).
// Dipakai frontend untuk menentukan tombol/menu mana yang tampil, tanpa perlu ubah routes/auth.js.
router.get('/me/permissions', authenticateToken, (req, res) => {
  const { getEffectivePermissions } = require('../lib/scope');
  const perms = getEffectivePermissions(req.user.id);
  if (!perms) return res.status(404).json({ error: 'User tidak ditemukan' });
  res.json(perms);
});

function ensureRoleScopesTable() {
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS role_scopes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        role_id INTEGER NOT NULL,
        scope_type TEXT NOT NULL CHECK(scope_type IN ('region','area','location')),
        scope_id INTEGER NOT NULL,
        created_at TEXT DEFAULT (datetime('now','localtime')),
        FOREIGN KEY (role_id) REFERENCES roles(id) ON DELETE CASCADE,
        UNIQUE(role_id, scope_type, scope_id)
      );
      CREATE INDEX IF NOT EXISTS idx_role_scopes_role ON role_scopes(role_id);
    `);
  } catch (e) { /* ignore */ }
}

// GET /api/roles — daftar semua role (dipakai buat dropdown Role di Tambah/Edit User & Kelola Role)
router.get('/', authenticateToken, requirePermission('canManageUsers'), (req, res) => {
  ensureRoleScopesTable();
  const roles = db.prepare('SELECT * FROM roles ORDER BY is_system DESC, name').all();
  let allRoleScopes = [];
  try {
    allRoleScopes = db.prepare(`
      SELECT rs.*, loc.name as location_name, reg.name as region_name, ar.name as area_name
      FROM role_scopes rs
      LEFT JOIN locations loc ON rs.scope_type = 'location' AND loc.id = rs.scope_id
      LEFT JOIN regions reg ON rs.scope_type = 'region' AND reg.id = rs.scope_id
      LEFT JOIN areas ar ON rs.scope_type = 'area' AND ar.id = rs.scope_id
    `).all();
  } catch (e) {
    allRoleScopes = [];
  }

  const enrichedRoles = roles.map(r => {
    const scopes = allRoleScopes.filter(s => s.role_id === r.id);
    const locationScopes = scopes.filter(s => s.scope_type === 'location');
    const regionScopes = scopes.filter(s => s.scope_type === 'region');
    const areaScopes = scopes.filter(s => s.scope_type === 'area');

    let locationScope = 'all';
    if (!r.access_all_locations_default) {
      if (regionScopes.some(s => s.region_name && s.region_name.toLowerCase() === 'lombok')) {
        locationScope = 'Lombok';
      } else if (regionScopes.some(s => s.region_name && s.region_name.toLowerCase() === 'makassar')) {
        locationScope = 'Makassar';
      } else if (regionScopes.some(s => s.region_name && s.region_name.toLowerCase() === 'bali')) {
        locationScope = 'Bali';
      } else if (regionScopes.length > 0) {
        locationScope = regionScopes.map(s => s.region_name).join(', ');
      } else {
        locationScope = 'none';
      }
    }

    return {
      ...r,
      location_scope: locationScope,
      location_ids: locationScopes.map(s => s.scope_id),
      location_names: locationScopes.map(s => s.location_name).filter(Boolean),
      region_ids: regionScopes.map(s => s.scope_id),
      region_names: regionScopes.map(s => s.region_name).filter(Boolean),
      area_ids: areaScopes.map(s => s.scope_id),
      area_names: areaScopes.map(s => s.area_name).filter(Boolean),
    };
  });

  res.json(enrichedRoles);
});

// GET /api/roles/:id/scopes — ambil scope lokasi sebuah role
router.get('/:id/scopes', authenticateToken, requireRole('superadmin', 'admin'), (req, res) => {
  ensureRoleScopesTable();
  const role = db.prepare('SELECT id, name, access_all_locations_default FROM roles WHERE id = ?').get(req.params.id);
  if (!role) return res.status(404).json({ error: 'Role tidak ditemukan' });

  let rows = [];
  try {
    rows = db.prepare('SELECT scope_type, scope_id FROM role_scopes WHERE role_id = ?').all(req.params.id);
  } catch (e) {
    rows = [];
  }

  res.json({
    allLocations: !!role.access_all_locations_default,
    regionIds: rows.filter(r => r.scope_type === 'region').map(r => r.scope_id),
    areaIds: rows.filter(r => r.scope_type === 'area').map(r => r.scope_id),
    locationIds: rows.filter(r => r.scope_type === 'location').map(r => r.scope_id)
  });
});

// POST /api/roles — buat role custom baru (khusus admin/superadmin)
router.post('/', authenticateToken, requireRole('superadmin', 'admin'), (req, res) => {
  ensureRoleScopesTable();
  const { key, name, description, can_manage_dvr, can_manage_users, can_manage_locations, access_all_locations_default, location_ids, region_ids, area_ids, location_scope } = req.body;
  if (!key || !/^[a-z0-9_]+$/.test(key)) {
    return res.status(400).json({ error: 'Key role wajib diisi, huruf kecil/angka/underscore saja' });
  }
  if (!name || !name.trim()) return res.status(400).json({ error: 'Nama role wajib diisi' });

  let accessAll = access_all_locations_default ? 1 : 0;
  let finalRegionIds = Array.isArray(region_ids) ? [...region_ids] : [];
  const locationIds = Array.isArray(location_ids) ? location_ids : [];
  const areaIds = Array.isArray(area_ids) ? area_ids : [];

  if (location_scope !== undefined) {
    if (location_scope === 'all') {
      accessAll = 1;
      finalRegionIds = [];
    } else {
      accessAll = 0;
      const reg = db.prepare('SELECT id FROM regions WHERE LOWER(name) = LOWER(?)').get(location_scope);
      if (reg) {
        finalRegionIds = [reg.id];
      }
    }
  }

  try {
    let roleId;
    const createRoleTx = db.transaction(() => {
      const result = db.prepare(`
        INSERT INTO roles (key, name, description, is_system, can_manage_dvr, can_manage_users, can_manage_locations, access_all_locations_default)
        VALUES (?, ?, ?, 0, ?, ?, ?, ?)
      `).run(
        key, name.trim(), description || '',
        can_manage_dvr ? 1 : 0, can_manage_users ? 1 : 0, can_manage_locations ? 1 : 0, accessAll
      );
      roleId = result.lastInsertRowid;

      if (!accessAll) {
        const insertScope = db.prepare('INSERT OR IGNORE INTO role_scopes (role_id, scope_type, scope_id) VALUES (?, ?, ?)');
        for (const id of finalRegionIds) insertScope.run(roleId, 'region', id);
        for (const id of areaIds) insertScope.run(roleId, 'area', id);
        for (const id of locationIds) insertScope.run(roleId, 'location', id);
      }
    });

    createRoleTx();

    db.prepare("INSERT INTO activity_logs (user_id, action, detail) VALUES (?, ?, ?)")
      .run(req.user.id, 'ADD_ROLE', `Tambah role: ${name.trim()} (${key})`);

    res.status(201).json({ id: roleId, message: 'Role berhasil dibuat' });
  } catch (err) {
    if (err.message.includes('UNIQUE')) return res.status(400).json({ error: 'Key role sudah dipakai' });
    res.status(500).json({ error: err.message });
  }
});

// PUT /api/roles/:id — edit role custom (role sistem tidak boleh diubah)
router.put('/:id', authenticateToken, requireRole('superadmin', 'admin'), (req, res) => {
  ensureRoleScopesTable();
  const role = db.prepare('SELECT * FROM roles WHERE id = ?').get(req.params.id);
  if (!role) return res.status(404).json({ error: 'Role tidak ditemukan' });
  if (role.is_system) return res.status(400).json({ error: 'Role sistem tidak dapat diubah' });

  const { name, description, can_manage_dvr, can_manage_users, can_manage_locations, access_all_locations_default, location_ids, region_ids, area_ids, location_scope } = req.body;
  if (!name || !name.trim()) return res.status(400).json({ error: 'Nama role wajib diisi' });

  let accessAll = access_all_locations_default ? 1 : 0;
  let finalRegionIds = Array.isArray(region_ids) ? [...region_ids] : [];
  const locationIds = Array.isArray(location_ids) ? location_ids : [];
  const areaIds = Array.isArray(area_ids) ? area_ids : [];

  if (location_scope !== undefined) {
    if (location_scope === 'all') {
      accessAll = 1;
      finalRegionIds = [];
    } else {
      accessAll = 0;
      const reg = db.prepare('SELECT id FROM regions WHERE LOWER(name) = LOWER(?)').get(location_scope);
      if (reg) {
        finalRegionIds = [reg.id];
      }
    }
  }

  try {
    const updateRoleTx = db.transaction(() => {
      db.prepare(`
        UPDATE roles SET name=?, description=?, can_manage_dvr=?, can_manage_users=?, can_manage_locations=?, access_all_locations_default=?
        WHERE id=?
      `).run(
        name.trim(), description || '',
        can_manage_dvr ? 1 : 0, can_manage_users ? 1 : 0, can_manage_locations ? 1 : 0, accessAll,
        req.params.id
      );

      db.prepare('DELETE FROM role_scopes WHERE role_id = ?').run(req.params.id);
      if (!accessAll) {
        const insertScope = db.prepare('INSERT OR IGNORE INTO role_scopes (role_id, scope_type, scope_id) VALUES (?, ?, ?)');
        for (const id of finalRegionIds) insertScope.run(req.params.id, 'region', id);
        for (const id of areaIds) insertScope.run(req.params.id, 'area', id);
        for (const id of locationIds) insertScope.run(req.params.id, 'location', id);
      }
    });

    updateRoleTx();

    db.prepare("INSERT INTO activity_logs (user_id, action, detail) VALUES (?, ?, ?)")
      .run(req.user.id, 'UPDATE_ROLE', `Perbarui role: ${name.trim()} (${role.key})`);

    res.json({ message: 'Role berhasil diperbarui' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/roles/:id — hapus role (termasuk role bawaan sistem), selama tidak sedang dipakai user.
// Pengecualian: key 'superadmin' tidak boleh dihapus sama sekali karena itu satu-satunya role
// yang bisa membuat akun superadmin lain — menghapusnya bisa mengunci akses admin permanen.
router.delete('/:id', authenticateToken, requireRole('superadmin', 'admin'), (req, res) => {
  const role = db.prepare('SELECT * FROM roles WHERE id = ?').get(req.params.id);
  if (!role) return res.status(404).json({ error: 'Role tidak ditemukan' });
  if (role.key === 'superadmin') return res.status(400).json({ error: 'Role "superadmin" tidak dapat dihapus' });

  const inUse = db.prepare('SELECT COUNT(*) as c FROM users WHERE role = ?').get(role.key);
  if (inUse.c > 0) {
    return res.status(400).json({ error: `Role ini masih dipakai oleh ${inUse.c} user. Pindahkan role user tersebut dahulu.` });
  }

  db.prepare('DELETE FROM roles WHERE id = ?').run(req.params.id);
  res.json({ message: 'Role berhasil dihapus' });
});

module.exports = router;
