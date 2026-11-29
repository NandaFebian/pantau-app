// Konfigurasi aplikasi Express: middleware, route API, dan penyajian frontend.
// Dipisah dari server.js supaya app bisa di-require tanpa ikut menjalankan
// listener & cron (mis. untuk testing).

const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
// express-rate-limit v6 (CJS) meng-export function langsung; v7+ lewat .rateLimit/.default.
const rateLimitPkg = require('express-rate-limit');
const rateLimit = rateLimitPkg.rateLimit || rateLimitPkg.default || rateLimitPkg;

const { bandwidthMiddleware } = require('./lib/bandwidthTracker');
const { gzipJson, gzipStatic } = require('./middleware/compression');
const { THUMBNAIL_DIR } = require('./lib/paths');

const routes = {
  '/api/auth': require('./routes/auth'),
  '/api/dvr': require('./routes/dvr'),
  '/api/users': require('./routes/users'),
  '/api/access': require('./routes/access'),
  '/api/locations': require('./routes/locations'),
  '/api/regions': require('./routes/regions'),
  '/api/areas': require('./routes/areas'),
  '/api/roles': require('./routes/roles'),
  '/api/qnap': require('./routes/qnap'),
};

// Guard: tiap file route harus meng-export Express Router (function), bukan object.
for (const [mount, mod] of Object.entries(routes)) {
  if (typeof mod !== 'function') {
    throw new Error(`Route untuk ${mount} tidak meng-export Express Router (dapat: ${typeof mod}). Pastikan file diakhiri: module.exports = router;`);
  }
}

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const WEB_DIST = path.join(__dirname, '..', 'web', 'dist');
const hasNewUi = () => fs.existsSync(path.join(WEB_DIST, 'index.html'));

function createApp() {
  const app = express();

  app.use(cors());
  app.use(bandwidthMiddleware);
  app.use(express.json({ limit: '5mb' }));

  // ---------- API ----------
  app.use('/api', gzipJson);
  app.use(
    '/api/auth',
    rateLimit({
      windowMs: 15 * 60 * 1000,
      max: 30,
      message: { error: 'Terlalu banyak percobaan login. Coba lagi dalam 15 menit.' },
    }),
  );
  for (const [mount, router] of Object.entries(routes)) app.use(mount, router);

  app.get('/api/health', (req, res) => {
    res.json({ status: 'ok', ui: hasNewUi() ? 'web' : 'legacy', timestamp: new Date().toISOString() });
  });
  // Endpoint /api yang tidak dikenal → JSON 404 (bukan HTML SPA)
  app.use('/api', (req, res) => res.status(404).json({ error: `Endpoint tidak ditemukan: ${req.method} ${req.originalUrl}` }));

  // ---------- File statis ----------
  // Snapshot kamera hasil refresh-thumbnail (default public/thumbnails, env THUMBNAIL_DIR)
  app.use('/thumbnails', express.static(THUMBNAIL_DIR, { maxAge: 0 }));

  // UI lama tetap tersedia di /legacy selama masa transisi
  app.use('/legacy', gzipStatic(PUBLIC_DIR), express.static(PUBLIC_DIR, { index: 'index.html' }));

  // UI baru (React, hasil `npm run build`). Kalau belum di-build, fallback ke UI lama.
  const assetsDir = `${path.sep}assets${path.sep}`;
  app.use(
    gzipStatic(WEB_DIST),
    express.static(WEB_DIST, {
      index: false,
      setHeaders: (res, filePath) => res.set('Cache-Control', filePath.includes(assetsDir) ? 'public, max-age=31536000, immutable' : 'no-cache'),
    }),
  );

  // SPA fallback: semua route non-API diarahkan ke index.html
  app.get('*', (req, res) => {
    res.set('Cache-Control', 'no-cache');
    if (hasNewUi()) return res.sendFile(path.join(WEB_DIST, 'index.html'));
    return res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
  });

  return app;
}

module.exports = { createApp };
