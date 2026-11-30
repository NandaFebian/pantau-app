// Lokasi folder bersama — satu sumber supaya route & job terjadwal selalu sepakat.
require('../env');
const path = require('path');

const ROOT_DIR = path.join(__dirname, '..', '..');
// THUMBNAIL_DIR bisa diarahkan ke disk lain lewat .env (default: public/thumbnails)
const THUMBNAIL_DIR = process.env.THUMBNAIL_DIR
  ? path.resolve(ROOT_DIR, process.env.THUMBNAIL_DIR)
  : path.join(ROOT_DIR, 'public', 'thumbnails');

// BACKUP_DIR: tujuan backup harian database (default: backups/)
const BACKUP_DIR = process.env.BACKUP_DIR
  ? path.resolve(ROOT_DIR, process.env.BACKUP_DIR)
  : path.join(ROOT_DIR, 'backups');

module.exports = { ROOT_DIR, THUMBNAIL_DIR, BACKUP_DIR };
