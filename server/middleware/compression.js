// Kompresi gzip tanpa dependency tambahan (zlib bawaan Node).
//
// Sengaja TIDAK memakai middleware `compression` generik: endpoint live-view mengirim
// stream MJPEG (multipart/x-mixed-replace) yang tidak boleh di-buffer. Di sini hanya
// dua hal yang dikompres: respons JSON API dan file teks statis (HTML/JS/CSS/SVG).

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const acceptsGzip = (req) => /\bgzip\b/.test(req.headers['accept-encoding'] || '');

/** res.json() > 1 KB dikompres (daftar DVR/kamera bisa ratusan KB). Pasang di /api. */
function gzipJson(req, res, next) {
  if (!acceptsGzip(req)) return next();
  const originalJson = res.json.bind(res);
  res.json = (body) => {
    const str = JSON.stringify(body);
    if (str === undefined || str.length < 1024 || res.headersSent) return originalJson(body);
    res.set('Content-Type', 'application/json; charset=utf-8');
    res.set('Content-Encoding', 'gzip');
    res.vary('Accept-Encoding');
    return res.send(zlib.gzipSync(str, { level: 6 }));
  };
  next();
}

const TEXT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
};

/**
 * Melayani file teks statis dari `rootDir` dalam bentuk gzip, di-cache di memori
 * (dibuat ulang otomatis saat file berubah). File lain diteruskan ke express.static.
 * File di /assets/ (nama ber-hash dari Vite) diberi cache 1 tahun; selain itu no-cache.
 */
function gzipStatic(rootDir) {
  const cache = new Map();
  const root = path.resolve(rootDir);
  return (req, res, next) => {
    if ((req.method !== 'GET' && req.method !== 'HEAD') || !acceptsGzip(req)) return next();
    const rel = req.path === '/' ? '/index.html' : req.path;
    const type = TEXT_TYPES[path.extname(rel).toLowerCase()];
    if (!type) return next();

    const file = path.join(root, decodeURIComponent(rel));
    if (!file.startsWith(root)) return next(); // cegah path traversal

    fs.stat(file, (err, st) => {
      if (err || !st.isFile()) return next();
      const etag = `W/"${st.size}-${st.mtimeMs}"`;
      res.set('ETag', etag);
      res.set('Cache-Control', rel.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache');
      res.vary('Accept-Encoding');
      if (req.headers['if-none-match'] === etag) return res.status(304).end();

      let hit = cache.get(file);
      if (!hit || hit.mtimeMs !== st.mtimeMs) {
        hit = { mtimeMs: st.mtimeMs, buf: zlib.gzipSync(fs.readFileSync(file), { level: 9 }) };
        cache.set(file, hit);
      }
      res.set('Content-Type', type);
      res.set('Content-Encoding', 'gzip');
      res.send(hit.buf);
    });
  };
}

module.exports = { gzipJson, gzipStatic, acceptsGzip };
