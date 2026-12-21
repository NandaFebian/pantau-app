// API untuk layar TV lobby (/lobby). Read-only, tidak memakai login JWT.
// Auth: IP di env LOBBY_ALLOWED_IPS (dipisah koma) boleh masuk tanpa key. Selain itu wajib key
// dari env LOBBY_TOKEN, dikirim lewat header `x-lobby-key` atau query `?key=`.
// Ringkasan dibaca dari cache poller (lib/lobbyPoller.js) — request TV tidak pernah ke DVR,
// kecuali stream kamera yang memang ditandai untuk lobby.
const express = require('express');
const crypto = require('crypto');
const db = require('../database');
const { getLobbyState } = require('../lib/lobbyPoller');

const router = express.Router();

const ROTATION = { summarySec: 20, camerasSec: 30 };
const STREAM_OPTS = { fps: 10, quality: 5, pool: 'lobby' }; // kualitas sama dengan web utama, kuota terpisah

const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest();

/** IP klien dari socket (trust proxy tidak diubah), tanpa prefix IPv4-mapped "::ffff:". */
function clientIp(req) {
  return String(req.socket?.remoteAddress || '').replace(/^::ffff:/i, '');
}

function lobbyAllowedIps() {
  return (process.env.LOBBY_ALLOWED_IPS || '').split(',').map((s) => s.trim().replace(/^::ffff:/i, '')).filter(Boolean);
}

/**
 * Akses lobby: IP di LOBBY_ALLOWED_IPS masuk tanpa key; selain itu wajib key LOBBY_TOKEN.
 * Keduanya kosong → 503 (fitur nonaktif, bukan terbuka).
 */
function lobbyAuth(req, res, next) {
  res.set('Cache-Control', 'no-store');

  const expected = process.env.LOBBY_TOKEN || '';
  const allowed = lobbyAllowedIps();
  if (!expected && !allowed.length) {
    return res.status(503).json({ error: 'Layar lobby belum dikonfigurasi (LOBBY_TOKEN dan LOBBY_ALLOWED_IPS kosong)' });
  }

  // IP terdaftar (TV lobby) boleh masuk tanpa key.
  if (allowed.includes(clientIp(req))) return next();
  if (!expected) return res.status(403).json({ error: 'IP tidak diizinkan' });

  const given = req.get('x-lobby-key') || (typeof req.query.key === 'string' ? req.query.key : '');
  // Bandingkan hash (panjang selalu sama) supaya timingSafeEqual tidak melempar.
  if (!given || !crypto.timingSafeEqual(sha256(given), sha256(expected))) {
    return res.status(401).json({ error: 'Key lobby tidak valid' });
  }
  next();
}

router.use(lobbyAuth);

// GET /api/lobby/summary — ringkasan status semua DVR dari cache poller
router.get('/summary', (req, res) => {
  const { summary, lastError } = getLobbyState();
  if (!summary) return res.status(503).json({ error: lastError || 'Data belum tersedia, poller baru mulai' });
  // ageSec dihitung dengan jam server: jam TV sering tidak akurat.
  const ageSec = Math.max(0, Math.round((Date.now() - Date.parse(summary.updatedAt)) / 1000));
  res.json({ ...summary, lastError, ageSec });
});

// GET /api/lobby/config — durasi rotasi + daftar kamera kunci
router.get('/config', (req, res) => {
  const streamBaseUrl = (process.env.STREAM_BASE_URL || '').trim().replace(/\/+$/, '');
  const rows = db.prepare(`
    SELECT c.id, c.dvr_id, c.channel_no, c.name, d.name AS dvr_name
    FROM cameras c JOIN dvr_devices d ON d.id = c.dvr_id
    WHERE c.is_lobby = 1 AND c.is_installed = 1 AND d.is_active = 1
    ORDER BY c.lobby_order, c.id
  `).all();
  res.json({
    rotation: ROTATION,
    streamBaseUrl,
    cameras: rows.map((c) => ({
      id: c.id,
      name: `${c.name} · ${c.dvr_name}`,
      // go2rtc: nama stream di go2rtc.yaml; tanpa go2rtc: stream MJPEG bawaan server.
      src: streamBaseUrl ? `dvr${c.dvr_id}_ch${c.channel_no}` : `/api/lobby/stream/${c.id}`,
    })),
  });
});

// GET /api/lobby/stream/:cameraId — MJPEG, hanya untuk kamera yang ditandai lobby
router.get('/stream/:cameraId', (req, res) => {
  const id = Number(req.params.cameraId);
  const cam = Number.isInteger(id)
    ? db.prepare(`
        SELECT c.dvr_id, c.channel_no FROM cameras c JOIN dvr_devices d ON d.id = c.dvr_id
        WHERE c.id = ? AND c.is_lobby = 1 AND c.is_installed = 1 AND d.is_active = 1
      `).get(id)
    : null;
  if (!cam) return res.status(404).json({ error: 'Kamera lobby tidak ditemukan' });
  // require di sini: route DVR besar & memuat banyak modul; cukup saat stream diminta.
  return require('./dvr').startMjpegStream(req, res, cam.dvr_id, cam.channel_no, STREAM_OPTS);
});

module.exports = router;
