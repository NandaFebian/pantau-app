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
const { authenticateToken } = require('./middleware/auth');
const { gzipJson, gzipStatic } = require('./middleware/compression');
const { THUMBNAIL_DIR } = require('./lib/paths');
const { canAccessDvr } = require('./lib/scope');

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
  '/api/acs': require('./routes/acs'),
  '/api/live': require('./routes/live'),
  // Layar TV lobby: auth sendiri (whitelist IP / LOBBY_TOKEN), read-only, bukan JWT.
  '/api/lobby': require('./routes/lobby'),
};

// Guard: tiap file route harus meng-export Express Router (function), bukan object.
for (const [mount, mod] of Object.entries(routes)) {
  if (typeof mod !== 'function') {
    throw new Error(`Route untuk ${mount} tidak meng-export Express Router (dapat: ${typeof mod}). Pastikan file diakhiri: module.exports = router;`);
  }
}

const WEB_DIST = path.join(__dirname, '..', 'web', 'dist');
const hasBuiltUi = () => fs.existsSync(path.join(WEB_DIST, 'index.html'));

const RELOAD_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180">
  <rect width="320" height="180" fill="#0f172a"/>
  <text x="160" y="96" fill="#e2e8f0" font-family="sans-serif" font-size="18" text-anchor="middle">Muat ulang halaman</text>
</svg>`;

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
    res.json({ status: 'ok', ui_built: hasBuiltUi(), timestamp: new Date().toISOString() });
  });
  // Endpoint /api yang tidak dikenal → JSON 404 (bukan HTML SPA)
  app.use('/api', (req, res) => res.status(404).json({ error: `Endpoint tidak ditemukan: ${req.method} ${req.originalUrl}` }));

  // ---------- File statis ----------
  // Snapshot kamera hasil refresh-thumbnail (default public/thumbnails, env THUMBNAIL_DIR).
  // Aturannya sama dengan /api/dvr/:id: wajib login, dan DVR di luar scope user dibalas 404.
  app.use(
    '/thumbnails',
    // Tab yang dibuka sebelum foto dikunci tidak mengirim token. Kalau <img>-nya gagal, tab itu beralih ke
    // /api/dvr/:id/cameras/:ch/thumbnail tanpa henti dan DVR ikut dihubungi, jadi 401 ini berisi gambar.
    (req, res, next) => {
      if (req.headers.authorization || req.query.token) return next();
      return res.status(401).type('svg').send(RELOAD_SVG);
    },
    authenticateToken,
    (req, res, next) => {
      // Nama harus persis: express.static juga membuka cam_1_1.jpg%2F..%2Fcam_2_1.jpg, yaitu foto DVR 2.
      const dvrId = /^\/cam_(\d+)_\d+\.jpg$/.exec(req.path)?.[1];
      if (dvrId && canAccessDvr(req.user.id, Number(dvrId))) return next();
      return res.status(404).json({ error: 'Foto tidak ditemukan' });
    },
    express.static(THUMBNAIL_DIR, { setHeaders: (res) => res.set('Cache-Control', 'private, no-cache') }),
  );

  // Frontend React (hasil `npm run build` → web/dist)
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
    if (hasBuiltUi()) return res.sendFile(path.join(WEB_DIST, 'index.html'));
    return res.status(503).type('text').send('Frontend belum di-build. Jalankan: npm run build');
  });

  return app;
}

module.exports = { createApp };
