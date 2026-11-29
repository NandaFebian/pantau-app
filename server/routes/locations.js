const express = require('express');
const db = require('../database');
const { authenticateToken, requirePermission } = require('../middleware/auth');
const { getUserScope, inClause } = require('../lib/scope');

const router = express.Router();

const VALID_TYPES = ['back_office', 'store'];

// GET /api/locations — daftar lokasi (opsional filter ?area_id=, discoped untuk user biasa)
router.get('/', authenticateToken, (req, res) => {
  const scope = getUserScope(req.user.id);
  const areaFilter = req.query.area_id ? 'AND l.area_id = ?' : '';
  const areaFilterParams = req.query.area_id ? [req.query.area_id] : [];

  let locations;
  if (scope.all) {
    locations = db.prepare(`
      SELECT l.*, a.name as area_name, a.region_id, r.name as region_name
      FROM locations l
      LEFT JOIN areas a ON a.id = l.area_id
      LEFT JOIN regions r ON r.id = a.region_id
      WHERE 1=1 ${areaFilter}
      ORDER BY l.name
    `).all(...areaFilterParams);
  } else {
    const regionIn = inClause('a.region_id', scope.regionIds);
    const areaIn = inClause('l.area_id', scope.areaIds);
    const locIn = inClause('l.id', scope.locationIds);
    locations = db.prepare(`
      SELECT l.*, a.name as area_name, a.region_id, r.name as region_name
      FROM locations l
      LEFT JOIN areas a ON a.id = l.area_id
      LEFT JOIN regions r ON r.id = a.region_id
      WHERE (${regionIn.sql} OR ${areaIn.sql} OR ${locIn.sql}) ${areaFilter}
      ORDER BY l.name
    `).all(...regionIn.params, ...areaIn.params, ...locIn.params, ...areaFilterParams);
  }
  res.json(locations);
});

// POST /api/locations — tambah lokasi baru
router.post('/', authenticateToken, requirePermission('canManageLocations'), (req, res) => {
  const { name, address, area_id, type } = req.body;
  if (!name || !name.trim()) return res.status(400).json({ error: 'Nama lokasi wajib diisi' });

  const scope = getUserScope(req.user.id);
  let finalAreaId = area_id ? parseInt(area_id) : null;
  if (!finalAreaId) {
    if (scope.areaIds && scope.areaIds.length > 0) {
      finalAreaId = scope.areaIds[0];
    } else if (scope.regionIds && scope.regionIds.length > 0) {
      const a = db.prepare('SELECT id FROM areas WHERE region_id = ? LIMIT 1').get(scope.regionIds[0]);
      if (a) finalAreaId = a.id;
    } else {
      const defaultArea = db.prepare('SELECT id FROM areas ORDER BY id ASC LIMIT 1').get();
      if (defaultArea) finalAreaId = defaultArea.id;
    }
  }

  if (!finalAreaId) return res.status(400).json({ error: 'Area wajib dipilih' });

  if (!scope.all) {
    const areaRow = db.prepare('SELECT region_id FROM areas WHERE id = ?').get(finalAreaId);
    if (!scope.areaIds.includes(finalAreaId) && (!areaRow || !scope.regionIds.includes(areaRow.region_id))) {
      return res.status(403).json({ error: 'Anda tidak memiliki izin menambah lokasi di area/wilayah ini' });
    }
  }

  const finalType = type && VALID_TYPES.includes(type) ? type : 'store';

  try {
    const result = db.prepare('INSERT INTO locations (name, address, area_id, type) VALUES (?, ?, ?, ?)')
      .run(name.trim(), address || '', finalAreaId, finalType);
    db.prepare("INSERT INTO activity_logs (user_id, action, detail) VALUES (?, ?, ?)")
      .run(req.user.id, 'ADD_LOCATION', `Tambah lokasi: ${name.trim()}`);
    res.status(201).json({ id: result.lastInsertRowid, name: name.trim(), message: 'Lokasi berhasil ditambahkan' });
  } catch (err) {
    if (err.message.includes('UNIQUE')) return res.status(400).json({ error: 'Nama lokasi sudah ada' });
    res.status(500).json({ error: err.message });
  }
});

// PUT /api/locations/:id — edit lokasi
router.put('/:id', authenticateToken, requirePermission('canManageLocations'), (req, res) => {
  const { name, address, area_id, type } = req.body;
  if (!name || !name.trim()) return res.status(400).json({ error: 'Nama lokasi wajib diisi' });
  if (!area_id) return res.status(400).json({ error: 'Area wajib dipilih' });
  if (!VALID_TYPES.includes(type)) return res.status(400).json({ error: 'Tipe lokasi wajib "back_office" atau "store"' });

  try {
    db.prepare('UPDATE locations SET name=?, address=?, area_id=?, type=? WHERE id=?')
      .run(name.trim(), address || '', area_id, type, req.params.id);
    res.json({ message: 'Lokasi berhasil diperbarui' });
  } catch (err) {
    if (err.message.includes('UNIQUE')) return res.status(400).json({ error: 'Nama lokasi sudah ada' });
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/locations/:id — hapus lokasi
router.delete('/:id', authenticateToken, requirePermission('canManageLocations'), (req, res) => {
  const loc = db.prepare('SELECT * FROM locations WHERE id=?').get(req.params.id);
  if (!loc) return res.status(404).json({ error: 'Lokasi tidak ditemukan' });

  const inUse = db.prepare('SELECT COUNT(*) as c FROM dvr_devices WHERE location_id=? AND is_active=1').get(loc.id);
  if (inUse.c > 0) {
    return res.status(400).json({ error: `Lokasi ini masih dipakai oleh ${inUse.c} DVR. Pindahkan DVR tersebut ke lokasi lain sebelum menghapus.` });
  }

  // DVR yang sudah dinonaktifkan (soft-delete) tetap menyimpan location_id lama untuk riwayat;
  // lepas dulu referensinya supaya tidak kena FOREIGN KEY constraint saat lokasi dihapus.
  db.prepare('UPDATE dvr_devices SET location_id = NULL WHERE location_id = ? AND is_active = 0').run(loc.id);

  db.prepare('DELETE FROM locations WHERE id=?').run(req.params.id);
  res.json({ message: 'Lokasi berhasil dihapus' });
});

module.exports = router;
