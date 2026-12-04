const db = require('../database');

// Gabungkan izin dari role (users.role -> roles.key) dengan override per-user
// (users.can_manage_users, users.access_all_locations) yang sudah ada sejak fitur sebelumnya.
function getEffectivePermissions(userId) {
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  if (!user) return null;
  const role = db.prepare('SELECT * FROM roles WHERE key = ?').get(user.role) || {};
  const isSuperOrAdmin = user.role === 'superadmin' || user.role === 'admin';

  return {
    role: user.role,
    canManageDvr: isSuperOrAdmin || !!role.can_manage_dvr,
    canManageUsers: isSuperOrAdmin || !!role.can_manage_users || !!user.can_manage_users,
    canManageLocations: isSuperOrAdmin || !!role.can_manage_locations,
    accessAllLocations: isSuperOrAdmin || !!role.access_all_locations_default || !!user.access_all_locations
  };
}

// Helper memastikan tabel role_scopes selalu siap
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
  } catch (e) { /* ignore if already exists */ }
}

// Ambil scope lokasi (region/area/location) user: dari Hak Akses per-user bila ada, kalau tidak dari Role.
function getUserScope(userId) {
  const perms = getEffectivePermissions(userId);
  if (perms?.accessAllLocations) return { all: true };

  const user = db.prepare('SELECT id, role FROM users WHERE id = ?').get(userId);
  const role = user ? db.prepare('SELECT id, access_all_locations_default FROM roles WHERE key = ?').get(user.role) : null;
  if (role?.access_all_locations_default) return { all: true };

  ensureRoleScopesTable();
  const userRows = db.prepare('SELECT scope_type, scope_id FROM user_scopes WHERE user_id = ?').all(userId);
  let roleRows = [];
  // Scope per-user (Hak Akses) lebih spesifik dan MENGGANTIKAN scope bawaan role, bukan ditambahkan.
  // Contoh: user Makassar yang memakai role "it_support" (scope Bali) hanya boleh melihat Makassar.
  // Scope role hanya dipakai sebagai default bila user belum diberi scope sendiri.
  if (role && userRows.length === 0) {
    try {
      roleRows = db.prepare('SELECT scope_type, scope_id FROM role_scopes WHERE role_id = ?').all(role.id);
    } catch (err) {
      ensureRoleScopesTable();
      try {
        roleRows = db.prepare('SELECT scope_type, scope_id FROM role_scopes WHERE role_id = ?').all(role.id);
      } catch (e) { roleRows = []; }
    }
  }

  const combined = [...userRows, ...roleRows];
  return {
    all: false,
    regionIds: [...new Set(combined.filter(r => r.scope_type === 'region').map(r => r.scope_id))],
    areaIds: [...new Set(combined.filter(r => r.scope_type === 'area').map(r => r.scope_id))],
    locationIds: [...new Set(combined.filter(r => r.scope_type === 'location').map(r => r.scope_id))]
  };
}

// Ambil scope lokasi (region/area/location) yang di-assign langsung ke sebuah role.
function getRoleScope(roleId) {
  const role = db.prepare('SELECT id, access_all_locations_default FROM roles WHERE id = ?').get(roleId);
  if (!role) return null;
  if (role.access_all_locations_default) return { all: true, regionIds: [], areaIds: [], locationIds: [] };

  ensureRoleScopesTable();
  let rows = [];
  try {
    rows = db.prepare('SELECT scope_type, scope_id FROM role_scopes WHERE role_id = ?').all(roleId);
  } catch (err) {
    ensureRoleScopesTable();
    try {
      rows = db.prepare('SELECT scope_type, scope_id FROM role_scopes WHERE role_id = ?').all(roleId);
    } catch (e) { rows = []; }
  }

  return {
    all: false,
    regionIds: rows.filter(r => r.scope_type === 'region').map(r => r.scope_id),
    areaIds: rows.filter(r => r.scope_type === 'area').map(r => r.scope_id),
    locationIds: rows.filter(r => r.scope_type === 'location').map(r => r.scope_id)
  };
}

// Cek apakah sebuah location (row locations dengan area_id) berada dalam scope user.
// `location` harus berupa row locations, dan diperlukan join ke areas untuk dapat region_id-nya.
function isLocationInScope(scope, locationId) {
  if (scope.all) return true;
  if (!locationId) return false;

  if (scope.locationIds.includes(locationId)) return true;

  const location = db.prepare(`
    SELECT l.id, l.area_id, a.region_id
    FROM locations l LEFT JOIN areas a ON a.id = l.area_id
    WHERE l.id = ?
  `).get(locationId);
  if (!location) return false;

  if (location.area_id && scope.areaIds.includes(location.area_id)) return true;
  if (location.region_id && scope.regionIds.includes(location.region_id)) return true;
  return false;
}

// Fragmen SQL WHERE yang membatasi baris dvr_devices (alias `alias`) ke DVR yang boleh dilihat user:
// DVR yang diberikan langsung (user_access) atau berlokasi di region/area/lokasi dalam scope user.
// Self-contained (pakai subquery), jadi tidak perlu join locations/areas dan tidak menggandakan baris.
function dvrScopeFilter(userId, alias = 'd') {
  const scope = getUserScope(userId);
  if (scope.all) return { all: true, sql: '1=1', params: [] };

  const regionIn = inClause('a.region_id', scope.regionIds);
  const areaIn = inClause('l.area_id', scope.areaIds);
  const locIn = inClause('l.id', scope.locationIds);
  return {
    all: false,
    sql: `(${alias}.id IN (SELECT dvr_id FROM user_access WHERE user_id = ?)
      OR ${alias}.location_id IN (
        SELECT l.id FROM locations l LEFT JOIN areas a ON a.id = l.area_id
        WHERE ${regionIn.sql} OR ${areaIn.sql} OR ${locIn.sql}
      ))`,
    params: [userId, ...regionIn.params, ...areaIn.params, ...locIn.params]
  };
}

function canAccessDvr(userId, dvrId) {
  const f = dvrScopeFilter(userId);
  if (f.all) return true;
  return !!db.prepare(`SELECT 1 FROM dvr_devices d WHERE d.id = ? AND ${f.sql}`).get(dvrId, ...f.params);
}

// Bangun fragmen SQL "col IN (?,?,?)" secara parameterized dari array angka.
// Kalau array kosong, kembalikan kondisi yang selalu FALSE (supaya OR-chain aman).
function inClause(column, ids) {
  if (!ids || ids.length === 0) return { sql: '1=0', params: [] };
  return { sql: `${column} IN (${ids.map(() => '?').join(',')})`, params: ids };
}

module.exports = { getEffectivePermissions, getUserScope, getRoleScope, isLocationInScope, inClause, dvrScopeFilter, canAccessDvr };
