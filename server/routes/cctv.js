/**
 * routes/cctv.js — API CCTV Monitoring System
 *
 * Endpoint:
 *   Dashboard   GET  /dashboard/stats
 *   Devices     GET|POST /devices, PUT|DELETE /devices/:id
 *   Cameras     GET|POST /cameras, GET|PUT|DELETE /cameras/:id
 *   Stream      POST /cameras/:id/stream-token, GET /streams/active
 *   Auth hook   POST /auth/validate-stream  (dipanggil oleh MediaMTX)
 *   Permissions GET|POST /permissions, DELETE /permissions/:id
 *   MediaMTX    POST /mediamtx/generate-config, POST /mediamtx/reload, GET /mediamtx/paths
 *
 * Semua endpoint (kecuali validate-stream) pakai authenticateToken existing.
 */

const express = require('express');
const crypto = require('crypto');
const db = require('../database');
const { authenticateToken, requireRole } = require('../middleware/auth');
const { encrypt, decrypt } = require('../lib/cctv-crypto');

const router = express.Router();

// =============================================
//  HELPER: bangun RTSP path berdasarkan brand & channel
// =============================================
function buildRtspPaths(brand, channelNumber, device) {
  let mainPath, subPath;

  if (device.main_stream_tpl) {
    mainPath = device.main_stream_tpl.replace('{ch}', channelNumber);
  }
  if (device.sub_stream_tpl) {
    subPath = device.sub_stream_tpl.replace('{ch}', channelNumber);
  }

  if (!mainPath || !subPath) {
    const b = (brand || 'hikvision').toLowerCase();
    if (b === 'dahua') {
      mainPath = mainPath || `/cam/realmonitor?channel=${channelNumber}&subtype=0`;
      subPath  = subPath  || `/cam/realmonitor?channel=${channelNumber}&subtype=1`;
    } else {
      // Hikvision (default)
      const ch2digit = String(channelNumber).padStart(2, '0');
      mainPath = mainPath || `/Streaming/Channels/${ch2digit}01`;
      subPath  = subPath  || `/Streaming/Channels/${ch2digit}02`;
    }
  }

  return { mainPath, subPath };
}

// =============================================
//  HELPER: cek apakah user admin/superadmin
// =============================================
function isAdmin(user) {
  return ['superadmin', 'admin'].includes(user.role);
}

// =============================================
//  HELPER: cek apakah user punya akses ke kamera CCTV tertentu
// =============================================
function userCanAccessCamera(userId, cameraId) {
  const user = db.prepare('SELECT role FROM users WHERE id = ?').get(userId);
  if (!user) return false;
  if (isAdmin(user)) return true;

  const perm = db.prepare(
    'SELECT id FROM cctv_permissions WHERE user_id = ? AND camera_id = ?'
  ).get(userId, cameraId);
  return !!perm;
}

// =============================================
//  HELPER: bersihkan session streaming yang sudah expire
// =============================================
function cleanExpiredSessions() {
  db.prepare("DELETE FROM cctv_stream_sessions WHERE expires_at < datetime('now','localtime')").run();
}

// =============================================
//  DASHBOARD
// =============================================

// GET /api/cctv/dashboard/stats
router.get('/dashboard/stats', authenticateToken, (req, res) => {
  try {
    cleanExpiredSessions();

    const totalDevices   = db.prepare('SELECT COUNT(*) as c FROM cctv_devices').get().c;
    const onlineDevices  = db.prepare("SELECT COUNT(*) as c FROM cctv_devices WHERE status = 'online'").get().c;
    const offlineDevices = db.prepare("SELECT COUNT(*) as c FROM cctv_devices WHERE status = 'offline'").get().c;
    const totalCameras   = db.prepare('SELECT COUNT(*) as c FROM cctv_cameras').get().c;
    const enabledCameras = db.prepare('SELECT COUNT(*) as c FROM cctv_cameras WHERE enabled = 1').get().c;
    const activeStreams   = db.prepare('SELECT COUNT(*) as c FROM cctv_stream_sessions').get().c;

    // Kamera per lokasi
    const camerasByLocation = db.prepare(`
      SELECT COALESCE(cc.location, 'Tanpa Lokasi') as location, COUNT(*) as count
      FROM cctv_cameras cc
      WHERE cc.enabled = 1
      GROUP BY cc.location
      ORDER BY count DESC
    `).all();

    res.json({
      devices: { total: totalDevices, online: onlineDevices, offline: offlineDevices },
      cameras: { total: totalCameras, enabled: enabledCameras },
      active_streams: activeStreams,
      cameras_by_location: camerasByLocation
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// =============================================
//  DVR/NVR DEVICE MANAGEMENT
// =============================================

// GET /api/cctv/devices
router.get('/devices', authenticateToken, (req, res) => {
  try {
    const devices = db.prepare(`
      SELECT id, name, brand, ip_address, rtsp_port, http_port, username,
             channel_count, main_stream_tpl, sub_stream_tpl,
             status, last_checked_at, notes, created_at, updated_at
      FROM cctv_devices
      ORDER BY name
    `).all();
    // Jangan kirim encrypted_password ke frontend
    res.json(devices);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/cctv/devices
router.post('/devices', authenticateToken, requireRole('superadmin', 'admin'), (req, res) => {
  const { name, brand, ip_address, rtsp_port, http_port, username, password,
          channel_count, main_stream_tpl, sub_stream_tpl, notes } = req.body;

  if (!name || !ip_address || !username || !password) {
    return res.status(400).json({ error: 'Nama, IP, username, dan password wajib diisi' });
  }
  if (!['hikvision', 'dahua'].includes((brand || 'hikvision').toLowerCase())) {
    return res.status(400).json({ error: 'Brand harus "hikvision" atau "dahua"' });
  }

  try {
    const encPassword = encrypt(password);
    const result = db.prepare(`
      INSERT INTO cctv_devices (name, brand, ip_address, rtsp_port, http_port, username,
        encrypted_password, channel_count, main_stream_tpl, sub_stream_tpl, notes)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      name.trim(),
      (brand || 'hikvision').toLowerCase(),
      ip_address.trim(),
      rtsp_port || 554,
      http_port || 80,
      username.trim(),
      encPassword,
      channel_count || 16,
      main_stream_tpl || null,
      sub_stream_tpl || null,
      notes || null
    );

    db.prepare("INSERT INTO activity_logs (user_id, action, detail) VALUES (?, ?, ?)")
      .run(req.user.id, 'CCTV_ADD_DEVICE', `Tambah CCTV device: ${name} (${ip_address})`);

    res.status(201).json({ id: result.lastInsertRowid, message: 'Device CCTV berhasil ditambahkan' });
  } catch (err) {
    if (err.message.includes('UNIQUE')) {
      return res.status(400).json({ error: 'Device dengan data tersebut sudah ada' });
    }
    res.status(500).json({ error: err.message });
  }
});

// PUT /api/cctv/devices/:id
router.put('/devices/:id', authenticateToken, requireRole('superadmin', 'admin'), (req, res) => {
  const device = db.prepare('SELECT * FROM cctv_devices WHERE id = ?').get(req.params.id);
  if (!device) return res.status(404).json({ error: 'Device tidak ditemukan' });

  const { name, brand, ip_address, rtsp_port, http_port, username, password,
          channel_count, main_stream_tpl, sub_stream_tpl, notes } = req.body;

  try {
    const encPassword = password ? encrypt(password) : device.encrypted_password;

    db.prepare(`
      UPDATE cctv_devices SET
        name = ?, brand = ?, ip_address = ?, rtsp_port = ?, http_port = ?,
        username = ?, encrypted_password = ?, channel_count = ?,
        main_stream_tpl = ?, sub_stream_tpl = ?, notes = ?,
        updated_at = datetime('now','localtime')
      WHERE id = ?
    `).run(
      (name || device.name).trim(),
      (brand || device.brand).toLowerCase(),
      (ip_address || device.ip_address).trim(),
      rtsp_port !== undefined ? rtsp_port : device.rtsp_port,
      http_port !== undefined ? http_port : device.http_port,
      (username || device.username).trim(),
      encPassword,
      channel_count !== undefined ? channel_count : device.channel_count,
      main_stream_tpl !== undefined ? main_stream_tpl : device.main_stream_tpl,
      sub_stream_tpl !== undefined ? sub_stream_tpl : device.sub_stream_tpl,
      notes !== undefined ? notes : device.notes,
      req.params.id
    );

    db.prepare("INSERT INTO activity_logs (user_id, action, detail) VALUES (?, ?, ?)")
      .run(req.user.id, 'CCTV_EDIT_DEVICE', `Edit CCTV device ID ${req.params.id}: ${name || device.name}`);

    res.json({ message: 'Device berhasil diperbarui' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/cctv/devices/:id
router.delete('/devices/:id', authenticateToken, requireRole('superadmin'), (req, res) => {
  const device = db.prepare('SELECT * FROM cctv_devices WHERE id = ?').get(req.params.id);
  if (!device) return res.status(404).json({ error: 'Device tidak ditemukan' });

  try {
    // ON DELETE CASCADE akan menghapus cctv_cameras, cctv_permissions, cctv_stream_sessions terkait
    db.prepare('DELETE FROM cctv_devices WHERE id = ?').run(req.params.id);

    db.prepare("INSERT INTO activity_logs (user_id, action, detail) VALUES (?, ?, ?)")
      .run(req.user.id, 'CCTV_DELETE_DEVICE', `Hapus CCTV device: ${device.name} (${device.ip_address})`);

    res.json({ message: 'Device berhasil dihapus' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// =============================================
//  CAMERA MANAGEMENT
// =============================================

// GET /api/cctv/cameras — daftar kamera (filtered by permission untuk non-admin)
router.get('/cameras', authenticateToken, (req, res) => {
  try {
    const userId = req.user.id;
    const admin = isAdmin(req.user);
    const { device_id, enabled } = req.query;

    let sql = `
      SELECT cc.*, cd.name as device_name, cd.brand, cd.ip_address, cd.status as device_status
      FROM cctv_cameras cc
      JOIN cctv_devices cd ON cd.id = cc.device_id
    `;
    const conditions = [];
    const params = [];

    if (!admin) {
      conditions.push('cc.id IN (SELECT camera_id FROM cctv_permissions WHERE user_id = ?)');
      params.push(userId);
    }
    if (device_id) {
      conditions.push('cc.device_id = ?');
      params.push(device_id);
    }
    if (enabled !== undefined) {
      conditions.push('cc.enabled = ?');
      params.push(enabled === 'true' || enabled === '1' ? 1 : 0);
    }

    if (conditions.length > 0) {
      sql += ' WHERE ' + conditions.join(' AND ');
    }
    sql += ' ORDER BY cd.name, cc.channel_number';

    const cameras = db.prepare(sql).all(...params);

    // Tambahkan computed RTSP paths (tanpa credentials!)
    const result = cameras.map(cam => {
      const device = db.prepare('SELECT * FROM cctv_devices WHERE id = ?').get(cam.device_id);
      const paths = buildRtspPaths(cam.brand, cam.channel_number, device || {});
      return {
        ...cam,
        computed_main_path: cam.main_stream_path || paths.mainPath,
        computed_sub_path: cam.sub_stream_path || paths.subPath
        // TIDAK kirim RTSP URL lengkap (dengan credentials) ke frontend
      };
    });

    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/cctv/cameras/:id
router.get('/cameras/:id', authenticateToken, (req, res) => {
  try {
    const camera = db.prepare(`
      SELECT cc.*, cd.name as device_name, cd.brand, cd.ip_address, cd.status as device_status
      FROM cctv_cameras cc
      JOIN cctv_devices cd ON cd.id = cc.device_id
      WHERE cc.id = ?
    `).get(req.params.id);

    if (!camera) return res.status(404).json({ error: 'Kamera tidak ditemukan' });

    if (!isAdmin(req.user) && !userCanAccessCamera(req.user.id, camera.id)) {
      return res.status(403).json({ error: 'Anda tidak memiliki akses ke kamera ini' });
    }

    const device = db.prepare('SELECT * FROM cctv_devices WHERE id = ?').get(camera.device_id);
    const paths = buildRtspPaths(camera.brand, camera.channel_number, device || {});
    camera.computed_main_path = camera.main_stream_path || paths.mainPath;
    camera.computed_sub_path = camera.sub_stream_path || paths.subPath;

    res.json(camera);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/cctv/cameras
router.post('/cameras', authenticateToken, requireRole('superadmin', 'admin'), (req, res) => {
  const { device_id, name, location, channel_number, main_stream_path, sub_stream_path, enabled } = req.body;

  if (!device_id || !name || !channel_number) {
    return res.status(400).json({ error: 'device_id, name, dan channel_number wajib diisi' });
  }

  const device = db.prepare('SELECT id, brand FROM cctv_devices WHERE id = ?').get(device_id);
  if (!device) return res.status(400).json({ error: 'Device tidak ditemukan' });

  try {
    const result = db.prepare(`
      INSERT INTO cctv_cameras (device_id, name, location, channel_number, main_stream_path, sub_stream_path, enabled)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      device_id,
      name.trim(),
      location || null,
      channel_number,
      main_stream_path || null,
      sub_stream_path || null,
      enabled !== undefined ? (enabled ? 1 : 0) : 1
    );

    db.prepare("INSERT INTO activity_logs (user_id, action, detail) VALUES (?, ?, ?)")
      .run(req.user.id, 'CCTV_ADD_CAMERA', `Tambah kamera CCTV: ${name} (device ${device_id}, ch ${channel_number})`);

    res.status(201).json({ id: result.lastInsertRowid, message: 'Kamera berhasil ditambahkan' });
  } catch (err) {
    if (err.message.includes('UNIQUE')) {
      return res.status(400).json({ error: `Channel ${channel_number} sudah dipakai di device ini` });
    }
    res.status(500).json({ error: err.message });
  }
});

// PUT /api/cctv/cameras/:id
router.put('/cameras/:id', authenticateToken, requireRole('superadmin', 'admin'), (req, res) => {
  const camera = db.prepare('SELECT * FROM cctv_cameras WHERE id = ?').get(req.params.id);
  if (!camera) return res.status(404).json({ error: 'Kamera tidak ditemukan' });

  const { name, location, channel_number, main_stream_path, sub_stream_path, enabled } = req.body;

  try {
    db.prepare(`
      UPDATE cctv_cameras SET
        name = ?, location = ?, channel_number = ?,
        main_stream_path = ?, sub_stream_path = ?, enabled = ?,
        updated_at = datetime('now','localtime')
      WHERE id = ?
    `).run(
      (name || camera.name).trim(),
      location !== undefined ? location : camera.location,
      channel_number !== undefined ? channel_number : camera.channel_number,
      main_stream_path !== undefined ? main_stream_path : camera.main_stream_path,
      sub_stream_path !== undefined ? sub_stream_path : camera.sub_stream_path,
      enabled !== undefined ? (enabled ? 1 : 0) : camera.enabled,
      req.params.id
    );

    db.prepare("INSERT INTO activity_logs (user_id, action, detail) VALUES (?, ?, ?)")
      .run(req.user.id, 'CCTV_EDIT_CAMERA', `Edit kamera CCTV ID ${req.params.id}: ${name || camera.name}`);

    res.json({ message: 'Kamera berhasil diperbarui' });
  } catch (err) {
    if (err.message.includes('UNIQUE')) {
      return res.status(400).json({ error: `Channel ${channel_number} sudah dipakai di device ini` });
    }
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/cctv/cameras/:id
router.delete('/cameras/:id', authenticateToken, requireRole('superadmin', 'admin'), (req, res) => {
  const camera = db.prepare('SELECT * FROM cctv_cameras WHERE id = ?').get(req.params.id);
  if (!camera) return res.status(404).json({ error: 'Kamera tidak ditemukan' });

  try {
    db.prepare('DELETE FROM cctv_cameras WHERE id = ?').run(req.params.id);

    db.prepare("INSERT INTO activity_logs (user_id, action, detail) VALUES (?, ?, ?)")
      .run(req.user.id, 'CCTV_DELETE_CAMERA', `Hapus kamera CCTV: ${camera.name} (ID ${req.params.id})`);

    res.json({ message: 'Kamera berhasil dihapus' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// =============================================
//  STREAM TOKEN
// =============================================

// POST /api/cctv/cameras/:id/stream-token
// Generate token streaming berumur terbatas untuk WebRTC auth ke MediaMTX
router.post('/cameras/:id/stream-token', authenticateToken, (req, res) => {
  const cameraId = parseInt(req.params.id);
  const { stream_type } = req.body; // 'main' | 'sub', default 'sub'

  const camera = db.prepare('SELECT * FROM cctv_cameras WHERE id = ?').get(cameraId);
  if (!camera) return res.status(404).json({ error: 'Kamera tidak ditemukan' });
  if (!camera.enabled) return res.status(400).json({ error: 'Kamera tidak aktif' });

  if (!userCanAccessCamera(req.user.id, cameraId)) {
    return res.status(403).json({ error: 'Anda tidak memiliki akses ke kamera ini' });
  }

  try {
    cleanExpiredSessions();

    const type = (stream_type === 'main') ? 'main' : 'sub';
    const token = crypto.randomBytes(32).toString('hex');

    // Token berlaku 8 jam
    db.prepare(`
      INSERT INTO cctv_stream_sessions (user_id, camera_id, stream_type, token, expires_at)
      VALUES (?, ?, ?, ?, datetime('now','localtime','+8 hours'))
    `).run(req.user.id, cameraId, type, token);

    // Bangun path MediaMTX untuk kamera ini
    const device = db.prepare('SELECT * FROM cctv_devices WHERE id = ?').get(camera.device_id);
    const paths = buildRtspPaths(device.brand, camera.channel_number, device);
    const streamPath = type === 'main'
      ? (camera.main_stream_path || paths.mainPath)
      : (camera.sub_stream_path || paths.subPath);

    // MediaMTX path: cctv/{deviceId}/{channelNumber}/{type}
    const mediamtxPath = `cctv/${camera.device_id}/${camera.channel_number}/${type}`;

    res.json({
      token,
      stream_type: type,
      mediamtx_path: mediamtxPath,
      expires_in: '8 hours'
      // TIDAK kirim RTSP URL — hanya MediaMTX path untuk WebRTC
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/cctv/streams/active — admin: lihat sesi streaming aktif
router.get('/streams/active', authenticateToken, requireRole('superadmin', 'admin'), (req, res) => {
  try {
    cleanExpiredSessions();

    const sessions = db.prepare(`
      SELECT s.id, s.stream_type, s.started_at, s.expires_at,
             u.username, u.full_name,
             cc.name as camera_name, cc.channel_number,
             cd.name as device_name, cd.ip_address
      FROM cctv_stream_sessions s
      JOIN users u ON u.id = s.user_id
      JOIN cctv_cameras cc ON cc.id = s.camera_id
      JOIN cctv_devices cd ON cd.id = cc.device_id
      ORDER BY s.started_at DESC
    `).all();

    res.json(sessions);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// =============================================
//  MediaMTX HTTP AUTH HOOK
// =============================================

// POST /api/cctv/auth/validate-stream
// Dipanggil oleh MediaMTX untuk memvalidasi akses stream.
// Tidak pakai authenticateToken — MediaMTX mengirim data via body.
router.post('/auth/validate-stream', (req, res) => {
  const { user: streamUser, path: streamPath, action, query } = req.body;
  // MediaMTX mengirim: user (kadang kosong), path, action (read/publish), query string

  // Untuk action "publish" — hanya server yang boleh push RTSP ke MediaMTX
  // Ini bisa divalidasi lewat IP atau internal secret (Phase 2)
  if (action === 'publish') {
    // Sementara: izinkan publish dari localhost / internal
    return res.status(200).json({ ok: true });
  }

  // Untuk action "read" — validasi token dari query parameter
  const tokenMatch = (query || '').match(/token=([a-f0-9]+)/i) || [];
  const token = streamUser || tokenMatch[1];

  if (!token) {
    return res.status(401).json({ error: 'Token tidak ditemukan' });
  }

  try {
    cleanExpiredSessions();

    const session = db.prepare(`
      SELECT s.*, cc.device_id, cc.channel_number
      FROM cctv_stream_sessions s
      JOIN cctv_cameras cc ON cc.id = s.camera_id
      WHERE s.token = ?
    `).get(token);

    if (!session) {
      return res.status(401).json({ error: 'Token tidak valid atau sudah kadaluarsa' });
    }

    // Validasi path cocok dengan session
    const expectedPath = `cctv/${session.device_id}/${session.channel_number}/${session.stream_type}`;
    const cleanPath = (streamPath || '').replace(/^\//, '');

    if (cleanPath !== expectedPath) {
      return res.status(403).json({ error: 'Token tidak berlaku untuk path ini' });
    }

    res.status(200).json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// =============================================
//  PERMISSIONS
// =============================================

// GET /api/cctv/permissions — daftar permission (admin: semua, user: milik sendiri)
router.get('/permissions', authenticateToken, (req, res) => {
  try {
    const admin = isAdmin(req.user);
    const { user_id } = req.query;

    let sql, params;
    if (admin && user_id) {
      sql = `
        SELECT p.id, p.user_id, p.camera_id, p.created_at,
               u.username, u.full_name,
               cc.name as camera_name, cc.channel_number,
               cd.name as device_name
        FROM cctv_permissions p
        JOIN users u ON u.id = p.user_id
        JOIN cctv_cameras cc ON cc.id = p.camera_id
        JOIN cctv_devices cd ON cd.id = cc.device_id
        WHERE p.user_id = ?
        ORDER BY cd.name, cc.channel_number
      `;
      params = [user_id];
    } else if (admin) {
      sql = `
        SELECT p.id, p.user_id, p.camera_id, p.created_at,
               u.username, u.full_name,
               cc.name as camera_name, cc.channel_number,
               cd.name as device_name
        FROM cctv_permissions p
        JOIN users u ON u.id = p.user_id
        JOIN cctv_cameras cc ON cc.id = p.camera_id
        JOIN cctv_devices cd ON cd.id = cc.device_id
        ORDER BY u.full_name, cd.name, cc.channel_number
      `;
      params = [];
    } else {
      sql = `
        SELECT p.id, p.user_id, p.camera_id, p.created_at,
               cc.name as camera_name, cc.channel_number,
               cd.name as device_name
        FROM cctv_permissions p
        JOIN cctv_cameras cc ON cc.id = p.camera_id
        JOIN cctv_devices cd ON cd.id = cc.device_id
        WHERE p.user_id = ?
        ORDER BY cd.name, cc.channel_number
      `;
      params = [req.user.id];
    }

    const permissions = db.prepare(sql).all(...params);
    res.json(permissions);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/cctv/permissions — tambah permission (admin+)
router.post('/permissions', authenticateToken, requireRole('superadmin', 'admin'), (req, res) => {
  const { user_id, camera_ids } = req.body;
  // camera_ids bisa array (bulk assign) atau camera_id tunggal
  const ids = camera_ids || (req.body.camera_id ? [req.body.camera_id] : []);

  if (!user_id || ids.length === 0) {
    return res.status(400).json({ error: 'user_id dan camera_id(s) wajib diisi' });
  }

  const targetUser = db.prepare('SELECT id, username FROM users WHERE id = ?').get(user_id);
  if (!targetUser) return res.status(400).json({ error: 'User tidak ditemukan' });

  try {
    const insert = db.prepare('INSERT OR IGNORE INTO cctv_permissions (user_id, camera_id) VALUES (?, ?)');
    const insertMany = db.transaction((camIds) => {
      let added = 0;
      for (const camId of camIds) {
        const cam = db.prepare('SELECT id FROM cctv_cameras WHERE id = ?').get(camId);
        if (cam) {
          const r = insert.run(user_id, camId);
          if (r.changes > 0) added++;
        }
      }
      return added;
    });

    const added = insertMany(ids);

    db.prepare("INSERT INTO activity_logs (user_id, action, detail) VALUES (?, ?, ?)")
      .run(req.user.id, 'CCTV_ADD_PERMISSION', `Tambah ${added} permission CCTV ke user ${targetUser.username}`);

    res.status(201).json({ message: `${added} permission berhasil ditambahkan` });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/cctv/permissions/:id — hapus permission (admin+)
router.delete('/permissions/:id', authenticateToken, requireRole('superadmin', 'admin'), (req, res) => {
  const perm = db.prepare('SELECT * FROM cctv_permissions WHERE id = ?').get(req.params.id);
  if (!perm) return res.status(404).json({ error: 'Permission tidak ditemukan' });

  try {
    db.prepare('DELETE FROM cctv_permissions WHERE id = ?').run(req.params.id);

    db.prepare("INSERT INTO activity_logs (user_id, action, detail) VALUES (?, ?, ?)")
      .run(req.user.id, 'CCTV_DELETE_PERMISSION', `Hapus permission CCTV ID ${req.params.id} (user ${perm.user_id}, camera ${perm.camera_id})`);

    res.json({ message: 'Permission berhasil dihapus' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// =============================================
//  HELPER: generate RTSP URL (internal only, untuk MediaMTX config)
// =============================================

/**
 * Bangun full RTSP URL untuk sebuah kamera (hanya dipakai backend → MediaMTX).
 * TIDAK PERNAH dikirim ke frontend.
 * @param {number} cameraId
 * @param {'main'|'sub'} streamType
 * @returns {{ url: string, path: string } | null}
 */
function buildFullRtspUrl(cameraId, streamType = 'sub') {
  const camera = db.prepare(`
    SELECT cc.*, cd.brand, cd.ip_address, cd.rtsp_port, cd.username, cd.encrypted_password,
           cd.main_stream_tpl, cd.sub_stream_tpl
    FROM cctv_cameras cc
    JOIN cctv_devices cd ON cd.id = cc.device_id
    WHERE cc.id = ?
  `).get(cameraId);

  if (!camera) return null;

  const password = decrypt(camera.encrypted_password);
  const paths = buildRtspPaths(camera.brand, camera.channel_number, camera);
  const streamPath = streamType === 'main'
    ? (camera.main_stream_path || paths.mainPath)
    : (camera.sub_stream_path || paths.subPath);

  const url = `rtsp://${encodeURIComponent(camera.username)}:${encodeURIComponent(password)}@${camera.ip_address}:${camera.rtsp_port}${streamPath}`;
  const mediamtxPath = `cctv/${camera.device_id}/${camera.channel_number}/${streamType}`;

  return { url, path: mediamtxPath };
}

// Export buildFullRtspUrl agar bisa dipakai dari server.js / MediaMTX config generator (Phase 2)
router.buildFullRtspUrl = buildFullRtspUrl;

// =============================================
//  MEDIAMTX MANAGEMENT
// =============================================

const mediamtxConfig = require('../lib/mediamtx-config');

// GET /api/cctv/mediamtx/paths — lihat paths yang akan digenerate (tanpa credentials)
router.get('/mediamtx/paths', authenticateToken, requireRole('superadmin', 'admin'), (req, res) => {
  try {
    const paths = mediamtxConfig.generatePathsConfig();
    // Sensor credentials dari RTSP URL sebelum kirim ke frontend
    const sanitized = {};
    for (const [key, cfg] of Object.entries(paths)) {
      sanitized[key] = {
        ...cfg,
        source: cfg.source.replace(/rtsp:\/\/[^@]+@/, 'rtsp://***:***@')
      };
    }
    res.json({
      count: Object.keys(sanitized).length,
      paths: sanitized
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/cctv/mediamtx/generate-config — generate file config
router.post('/mediamtx/generate-config', authenticateToken, requireRole('superadmin'), (req, res) => {
  try {
    const result = mediamtxConfig.writeMediamtxConfig();

    db.prepare("INSERT INTO activity_logs (user_id, action, detail) VALUES (?, ?, ?)")
      .run(req.user.id, 'CCTV_GENERATE_CONFIG', `Generate MediaMTX config: ${result.pathCount} paths → ${result.outputPath}`);

    res.json({
      message: 'Konfigurasi MediaMTX berhasil digenerate',
      path_count: result.pathCount,
      output_path: result.outputPath
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/cctv/mediamtx/reload — hot-reload paths ke MediaMTX via REST API
router.post('/mediamtx/reload', authenticateToken, requireRole('superadmin'), async (req, res) => {
  try {
    const result = await mediamtxConfig.reloadMediamtx();

    db.prepare("INSERT INTO activity_logs (user_id, action, detail) VALUES (?, ?, ?)")
      .run(req.user.id, 'CCTV_RELOAD_MEDIAMTX', `Reload MediaMTX: ${result.message}`);

    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
