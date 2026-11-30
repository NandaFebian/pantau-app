// Perawatan harian database SQLite:
//   1. Retensi: hapus log lebih tua dari LOG_RETENTION_DAYS (ntp_audit_logs, activity_logs,
//      dan insiden camera_downtime_log yang sudah selesai — insiden yang masih offline tidak disentuh).
//   2. Backup: salin database lewat API backup SQLite (aman walau WAL sedang aktif, beda
//      dengan menyalin file .db biasa), simpan BACKUP_KEEP salinan terakhir.

require('../env');
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const db = require('../database');
const { BACKUP_DIR } = require('../lib/paths');

const BACKUP_FILE = /^dvr_monitor-\d{4}-\d{2}-\d{2}\.db$/;

function intEnv(name, fallback) {
  const v = parseInt(process.env[name] ?? String(fallback), 10);
  return Number.isFinite(v) && v >= 0 ? v : fallback;
}

/** @returns {{ days: number, ntpAudit: number, activity: number, downtime: number } | null} */
function pruneOldLogs() {
  const days = intEnv('LOG_RETENTION_DAYS', 180); // 0 = simpan selamanya
  if (days === 0) return null;
  const cutoff = `-${days} days`;
  const run = db.transaction(() => ({
    days,
    ntpAudit: db.prepare(`DELETE FROM ntp_audit_logs WHERE created_at < datetime('now','localtime',?)`).run(cutoff).changes,
    activity: db.prepare(`DELETE FROM activity_logs WHERE created_at < datetime('now','localtime',?)`).run(cutoff).changes,
    // went_offline_at <= came_online_at, jadi syarat pertama hanya mempersempit lewat index.
    downtime: db.prepare(`
      DELETE FROM camera_downtime_log
      WHERE went_offline_at < datetime('now','localtime',?)
        AND came_online_at IS NOT NULL AND came_online_at < datetime('now','localtime',?)
    `).run(cutoff, cutoff).changes,
  }));
  return run();
}

/** @returns {Promise<{ file: string, removed: number } | null>} */
async function backupDatabase() {
  const keep = intEnv('BACKUP_KEEP', 7); // 0 = backup nonaktif
  if (keep === 0) return null;
  fs.mkdirSync(BACKUP_DIR, { recursive: true });

  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const file = path.join(BACKUP_DIR, `dvr_monitor-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.db`);
  const tmp = `${file}.tmp`;
  // Tulis ke file sementara dulu supaya backup yang gagal di tengah jalan tidak menimpa yang lama.
  fs.rmSync(tmp, { force: true });
  await db.backup(tmp);

  // Backup menyalin isi apa adanya, termasuk kerusakan. Cek dulu: kalau rusak, jangan rotasi
  // supaya backup lama yang masih sehat tidak ikut terhapus.
  const check = new Database(tmp);
  check.pragma('journal_mode = DELETE'); // backup jadi satu file mandiri, tanpa -wal/-shm
  const result = check.pragma('quick_check', { simple: true });
  check.close();
  if (result !== 'ok') {
    fs.renameSync(tmp, `${file}.corrupt`);
    throw new Error(`Database rusak (quick_check gagal), backup lama tidak dihapus: ${String(result).slice(0, 200)}`);
  }
  fs.renameSync(tmp, file);

  const old = fs.readdirSync(BACKUP_DIR).filter(f => BACKUP_FILE.test(f)).sort().reverse().slice(keep);
  for (const f of old) fs.rmSync(path.join(BACKUP_DIR, f), { force: true });
  return { file, removed: old.length };
}

async function runDbMaintenance() {
  const parts = [];
  const pruned = pruneOldLogs();
  if (pruned) {
    parts.push(`retensi ${pruned.days} hari: ${pruned.ntpAudit} audit NTP, ${pruned.activity} log aktivitas, ${pruned.downtime} riwayat downtime dihapus`);
  }
  const backup = await backupDatabase();
  if (backup) parts.push(`backup → ${path.basename(backup.file)} (${backup.removed} backup lama dihapus)`);
  return parts.length ? parts.join('; ') : null;
}

module.exports = { runDbMaintenance, pruneOldLogs, backupDatabase };
