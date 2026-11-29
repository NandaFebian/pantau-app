const express = require('express');
const db = require('../database');
const { authenticateToken, requirePermission } = require('../middleware/auth');
const { getUserScope, inClause } = require('../lib/scope');

const router = express.Router();

// GET /api/areas — daftar area (opsional filter ?region_id=, discoped untuk user biasa)
router.get('/', authenticateToken, (req, res) => {
  const scope = getUserScope(req.user.id);
  const regionFilter = req.query.region_id ? 'AND a.region_id = ?' : '';
  const regionFilterParams = req.query.region_id ? [req.query.region_id] : [];

  let areas;
  if (scope.all) {
    areas = db.prepare(`
      SELECT a.*, r.name as region_name FROM areas a
      JOIN regions r ON r.id = a.region_id
      WHERE 1=1 ${regionFilter} ORDER BY a.name
    `).all(...regionFilterParams);
  } else {
    const regionIn = inClause('a.region_id', scope.regionIds);
    const areaIn = inClause('a.id', scope.areaIds);
    const locIn = inClause('l.id', scope.locationIds);
    areas = db.prepare(`
      SELECT DISTINCT a.*, r.name as region_name FROM areas a
      JOIN regions r ON r.id = a.region_id
      LEFT JOIN locations l ON l.area_id = a.id
      WHERE (${regionIn.sql} OR ${areaIn.sql} OR ${locIn.sql}) ${regionFilter}
      ORDER BY a.name
    `).all(...regionIn.params, ...areaIn.params, ...locIn.params, ...regionFilterParams);
  }
  res.json(areas);
});

// POST /api/areas — tambah area baru
router.post('/', authenticateToken, requirePermission('canManageLocations'), (req, res) => {
  const { region_id, name } = req.body;
  if (!region_id) return res.status(400).json({ error: 'Region wajib dipilih' });
  if (!name || !name.trim()) return res.status(400).json({ error: 'Nama area wajib diisi' });

  try {
    const result = db.prepare('INSERT INTO areas (region_id, name) VALUES (?, ?)').run(region_id, name.trim());
    db.prepare("INSERT INTO activity_logs (user_id, action, detail) VALUES (?, ?, ?)")
      .run(req.user.id, 'ADD_AREA', `Tambah area: ${name.trim()}`);
    res.status(201).json({ id: result.lastInsertRowid, name: name.trim(), message: 'Area berhasil ditambahkan' });
  } catch (err) {
    if (err.message.includes('UNIQUE')) return res.status(400).json({ error: 'Nama area sudah ada di region ini' });
    res.status(500).json({ error: err.message });
  }
});

// PUT /api/areas/:id — edit area
router.put('/:id', authenticateToken, requirePermission('canManageLocations'), (req, res) => {
  const { region_id, name } = req.body;
  if (!region_id) return res.status(400).json({ error: 'Region wajib dipilih' });
  if (!name || !name.trim()) return res.status(400).json({ error: 'Nama area wajib diisi' });

  try {
    db.prepare('UPDATE areas SET region_id=?, name=? WHERE id=?').run(region_id, name.trim(), req.params.id);
    res.json({ message: 'Area berhasil diperbarui' });
  } catch (err) {
    if (err.message.includes('UNIQUE')) return res.status(400).json({ error: 'Nama area sudah ada di region ini' });
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/areas/:id — hapus area
router.delete('/:id', authenticateToken, requirePermission('canManageLocations'), (req, res) => {
  const area = db.prepare('SELECT * FROM areas WHERE id=?').get(req.params.id);
  if (!area) return res.status(404).json({ error: 'Area tidak ditemukan' });

  const inUse = db.prepare('SELECT COUNT(*) as c FROM locations WHERE area_id=?').get(req.params.id);
  if (inUse.c > 0) {
    return res.status(400).json({ error: `Area ini masih memiliki ${inUse.c} Location. Hapus/pindahkan Location tersebut dahulu.` });
  }

  db.prepare('DELETE FROM areas WHERE id=?').run(req.params.id);
  res.json({ message: 'Area berhasil dihapus' });
});

module.exports = router;
