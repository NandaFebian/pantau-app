const jwt = require('jsonwebtoken');

const crypto = require('crypto');
const { isProduction } = require('../env');

// JWT_SECRET wajib diset di .env untuk produksi. Tanpa itu (mode dev), dibuat secret
// acak per proses — artinya semua sesi login hilang setiap server restart.
const baseSecret = process.env.JWT_SECRET || (() => {
  if (isProduction) throw new Error('JWT_SECRET belum diset. Salin .env.example ke .env lalu isi JWT_SECRET.');
  console.warn('⚠ JWT_SECRET belum diset — memakai secret acak sementara (login hilang tiap restart). Lihat .env.example.');
  return crypto.randomBytes(48).toString('hex');
})();
// Akhiran ini membatalkan semua token lama, termasuk yang didapat dengan password bawaan.
const JWT_SECRET = `${baseSecret}:2`;

function authenticateToken(req, res, next) {
  const authHeader = req.headers['authorization'];
  const token = (authHeader && authHeader.split(' ')[1]) || req.query?.token;
  if (!token) return res.status(401).json({ error: 'Token tidak ditemukan' });

  jwt.verify(token, JWT_SECRET, (err, user) => {
    if (err) return res.status(403).json({ error: 'Token tidak valid atau sudah kadaluarsa' });
    req.user = user;
    next();
  });
}

function requireRole(...roles) {
  return (req, res, next) => {
    if (!roles.includes(req.user.role)) {
      return res.status(403).json({ error: 'Anda tidak memiliki izin untuk aksi ini' });
    }
    next();
  };
}

// Izinkan berdasarkan izin efektif user (role + override per-user), lihat lib/scope.js.
// permKey salah satu dari: canManageDvr, canManageUsers, canManageLocations, accessAllLocations
function requirePermission(permKey) {
  return (req, res, next) => {
    const { getEffectivePermissions } = require('../lib/scope');
    const perms = getEffectivePermissions(req.user.id);
    if (perms && perms[permKey]) return next();
    return res.status(403).json({ error: 'Anda tidak memiliki izin untuk aksi ini' });
  };
}

// Alias lama, dipertahankan supaya tidak perlu ubah semua pemanggil sekaligus.
const requireUserManagement = requirePermission('canManageUsers');

module.exports = { authenticateToken, requireRole, requireUserManagement, requirePermission, JWT_SECRET };
