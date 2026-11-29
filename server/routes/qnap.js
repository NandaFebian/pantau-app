const express = require('express');
const jwt = require('jsonwebtoken');
const db = require('../database');
const { authenticateToken, requirePermission, JWT_SECRET } = require('../middleware/auth');
const qnap = require('../lib/qnapClient');

const router = express.Router();

// Middleware auth yang juga mendukung ?token= untuk iframe PDF viewer / tab baru
function authHeaderOrQuery(req, res, next) {
  if (req.headers['authorization']) {
    return authenticateToken(req, res, next);
  }
  const qToken = req.query.token;
  if (!qToken) {
    return res.status(401).json({ error: 'Token tidak ditemukan' });
  }
  jwt.verify(String(qToken), JWT_SECRET, (err, user) => {
    if (err) return res.status(403).json({ error: 'Token tidak valid' });
    req.user = user;
    next();
  });
}

// GET /api/qnap/shares — daftar shared folder di QNAP (atau root FTP)
router.get('/shares', authenticateToken, async (req, res) => {
  try {
    const shares = await qnap.listShares();
    res.json({
      host: qnap.QNAP_CONFIG.host,
      protocol: qnap.QNAP_CONFIG.protocol,
      ftpPort: qnap.QNAP_CONFIG.ftpPort,
      shares
    });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

// GET /api/qnap/files?share=...&path=... — daftar folder & file PDF di QNAP
router.get('/files', authenticateToken, async (req, res) => {
  const { share, path: subpath = '' } = req.query;
  if (!share) return res.status(400).json({ error: 'Parameter share wajib diisi' });
  try {
    const listing = await qnap.listFolder(share, subpath);
    res.json({ share, path: subpath, ...listing });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

// POST /api/qnap/folder — buat folder baru di QNAP
router.post('/folder', authenticateToken, requirePermission('canManageDvr'), async (req, res) => {
  const { share, path: subpath = '', name } = req.body || {};
  if (!share || !name) return res.status(400).json({ error: 'Share dan nama folder wajib diisi' });
  try {
    const created = await qnap.createFolder(share, subpath, name);
    db.prepare('INSERT INTO activity_logs (user_id, action, detail) VALUES (?, ?, ?)')
      .run(req.user.id, 'QNAP_CREATE_FOLDER', `Buat folder "${created.path}" di share ${share}`);
    res.json({ message: `Folder "${created.name}" berhasil dibuat`, ...created });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// POST /api/qnap/upload?share=...&path=...&filename=... — upload PDF ke QNAP
router.post(
  '/upload',
  authenticateToken,
  requirePermission('canManageDvr'),
  express.raw({ type: ['application/pdf', 'application/octet-stream'], limit: '50mb' }),
  async (req, res) => {
    const share = req.query.share || req.headers['x-qnap-share'];
    const subpath = req.query.path || req.headers['x-qnap-path'] || '';
    const filename = req.query.filename || req.headers['x-filename'];

    if (!share || !filename) {
      return res.status(400).json({ error: 'Share dan nama file wajib diisi' });
    }
    try {
      const result = await qnap.uploadPdf(share, subpath, filename, req.body);
      db.prepare('INSERT INTO activity_logs (user_id, action, detail) VALUES (?, ?, ?)')
        .run(req.user.id, 'QNAP_UPLOAD_PDF', `Upload "${result.name}" (${result.size} bytes) ke ${share}/${subpath || ''}`);
      res.json({ message: `File "${result.name}" berhasil diupload ke QNAP`, ...result });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  }
);

// GET /api/qnap/view?share=...&path=...&filename=... — baca/stream PDF inline
router.get('/view', authHeaderOrQuery, async (req, res) => {
  const { share, path: subpath = '', filename, download } = req.query;
  if (!share || !filename) {
    return res.status(400).json({ error: 'Parameter share dan filename wajib diisi' });
  }
  try {
    const pdfBuf = await qnap.downloadPdf(share, subpath, filename);
    const safeName = String(filename).replace(/["\r\n]/g, '_');
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `${download === '1' ? 'attachment' : 'inline'}; filename="${safeName}"`);
    res.send(pdfBuf);
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

// DELETE /api/qnap/file — hapus file PDF di QNAP
router.delete('/file', authenticateToken, requirePermission('canManageDvr'), async (req, res) => {
  const { share, path: subpath = '', filename } = req.query;
  if (!share || !filename) {
    return res.status(400).json({ error: 'Parameter share dan filename wajib diisi' });
  }
  try {
    const result = await qnap.deletePdf(share, subpath, filename);
    db.prepare('INSERT INTO activity_logs (user_id, action, detail) VALUES (?, ?, ?)')
      .run(req.user.id, 'QNAP_DELETE_PDF', `Hapus "${result.deleted}" dari ${share}/${subpath || ''}`);
    res.json({ message: `File "${result.deleted}" berhasil dihapus`, ...result });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

module.exports = router;
