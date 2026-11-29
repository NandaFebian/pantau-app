const express = require('express');
const db = require('../database');
const { authenticateToken, requirePermission } = require('../middleware/auth');
const { getUserScope, inClause } = require('../lib/scope');

const router = express.Router();

// GET /api/regions — daftar region (discoped untuk user biasa)
router.get('/', authenticateToken, (req, res) => {
  const scope = getUserScope(req.user.id);
  let regions;
  if (scope.all) {
    regions = db.prepare('SELECT * FROM regions ORDER BY name').all();
  } else {
    // Region muncul kalau user punya scope region langsung, atau punya scope area/location
    // yang berada di dalam region tersebut.
    const regionIn = inClause('r.id', scope.regionIds);
    const areaIn = inClause('a.id', scope.areaIds);
    const locIn = inClause('l.id', scope.locationIds);
    regions = db.prepare(`
      SELECT DISTINCT r.* FROM regions r
      LEFT JOIN areas a ON a.region_id = r.id
      LEFT JOIN locations l ON l.area_id = a.id
      WHERE ${regionIn.sql} OR ${areaIn.sql} OR ${locIn.sql}
      ORDER BY r.name
    `).all(...regionIn.params, ...areaIn.params, ...locIn.params);
  }
  res.json(regions);
});

// POST /api/regions — tambah region baru
router.post('/', authenticateToken, requirePermission('canManageLocations'), (req, res) => {
  const { name } = req.body;
  if (!name || !name.trim()) return res.status(400).json({ error: 'Nama region wajib diisi' });

  try {
    const result = db.prepare('INSERT INTO regions (name) VALUES (?)').run(name.trim());
    db.prepare("INSERT INTO activity_logs (user_id, action, detail) VALUES (?, ?, ?)")
      .run(req.user.id, 'ADD_REGION', `Tambah region: ${name.trim()}`);
    res.status(201).json({ id: result.lastInsertRowid, name: name.trim(), message: 'Region berhasil ditambahkan' });
  } catch (err) {
    if (err.message.includes('UNIQUE')) return res.status(400).json({ error: 'Nama region sudah ada' });
    res.status(500).json({ error: err.message });
  }
});

// PUT /api/regions/:id — edit region
router.put('/:id', authenticateToken, requirePermission('canManageLocations'), (req, res) => {
  const { name } = req.body;
  if (!name || !name.trim()) return res.status(400).json({ error: 'Nama region wajib diisi' });

  try {
    db.prepare('UPDATE regions SET name=? WHERE id=?').run(name.trim(), req.params.id);
    res.json({ message: 'Region berhasil diperbarui' });
  } catch (err) {
    if (err.message.includes('UNIQUE')) return res.status(400).json({ error: 'Nama region sudah ada' });
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/regions/:id — hapus region
router.delete('/:id', authenticateToken, requirePermission('canManageLocations'), (req, res) => {
  const region = db.prepare('SELECT * FROM regions WHERE id=?').get(req.params.id);
  if (!region) return res.status(404).json({ error: 'Region tidak ditemukan' });

  const inUse = db.prepare('SELECT COUNT(*) as c FROM areas WHERE region_id=?').get(req.params.id);
  if (inUse.c > 0) {
    return res.status(400).json({ error: `Region ini masih memiliki ${inUse.c} Area. Hapus/pindahkan Area tersebut dahulu.` });
  }

  db.prepare('DELETE FROM regions WHERE id=?').run(req.params.id);
  res.json({ message: 'Region berhasil dihapus' });
});

module.exports = router;
