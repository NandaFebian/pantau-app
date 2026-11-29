// Pembersihan berkala folder public/thumbnails + sisa file sementara FFmpeg.
//
// Thumbnail disimpan satu file per kamera (cam_<dvrId>_<channel>.jpg / .svg) dan
// ditimpa setiap snapshot baru, jadi yang menumpuk adalah sampah:
//   1. File milik kamera/DVR yang sudah dihapus dari database (yatim).
//   2. Placeholder .svg yang sudah tergantikan .jpg, atau lebih tua dari 1 hari
//      (dibuat ulang otomatis saat dibutuhkan).
//   3. Snapshot .jpg yang lebih tua dari THUMBNAIL_MAX_AGE_DAYS — dihapus dan
//      kolom thumbnail_path di-reset, sehingga UI otomatis mengambil snapshot baru.
//   4. File lain yang tidak dikenal di folder thumbnails (> 1 hari).
//   5. File sementara FFmpeg (dvr_snap_*.jpg) di folder temp OS (> 1 jam).

require('../env');
const fs = require('fs');
const os = require('os');
const path = require('path');
const db = require('../database');
const { THUMBNAIL_DIR } = require('../lib/paths');

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const CAM_FILE = /^cam_(\d+)_(\d+)\.(jpg|svg)$/;
const TMP_SNAP = /^dvr_snap_\d+_ch\d+_\d+\.jpg$/;

function maxAgeDays() {
  const v = parseInt(process.env.THUMBNAIL_MAX_AGE_DAYS ?? '30', 10);
  return Number.isFinite(v) && v >= 0 ? v : 30; // 0 = jangan hapus berdasarkan umur
}

function tryUnlink(file) {
  try {
    fs.unlinkSync(file);
    return true;
  } catch {
    return false; // sudah terhapus / sedang dipakai — coba lagi di putaran berikutnya
  }
}

/**
 * @param {{ dryRun?: boolean, now?: number }} [opts]
 * @returns {{ scanned: number, removed: number, freedBytes: number, byReason: Record<string, number> }}
 */
function cleanupThumbnails({ dryRun = false, now = Date.now() } = {}) {
  const ageDays = maxAgeDays();
  const result = { scanned: 0, removed: 0, freedBytes: 0, byReason: {} };
  const remove = (file, size, reason) => {
    if (dryRun || tryUnlink(file)) {
      result.removed++;
      result.freedBytes += size;
      result.byReason[reason] = (result.byReason[reason] || 0) + 1;
      return true;
    }
    return false;
  };

  if (fs.existsSync(THUMBNAIL_DIR)) {
    const cameras = new Set(
      db.prepare('SELECT dvr_id, channel_no FROM cameras').all().map((c) => `${c.dvr_id}_${c.channel_no}`),
    );
    const files = fs.readdirSync(THUMBNAIL_DIR, { withFileTypes: true }).filter((d) => d.isFile());
    const names = new Set(files.map((d) => d.name));
    const expired = []; // kamera yang thumbnail_path-nya perlu di-reset

    for (const { name } of files) {
      const full = path.join(THUMBNAIL_DIR, name);
      let stat;
      try {
        stat = fs.statSync(full);
      } catch {
        continue;
      }
      result.scanned++;
      const age = now - stat.mtimeMs;
      const m = CAM_FILE.exec(name);

      if (!m) {
        if (age > DAY) remove(full, stat.size, 'unknown');
        continue;
      }
      const [, dvrId, ch, ext] = m;
      if (!cameras.has(`${dvrId}_${ch}`)) {
        remove(full, stat.size, 'orphan');
      } else if (ext === 'svg') {
        if (names.has(`cam_${dvrId}_${ch}.jpg`) || age > DAY) remove(full, stat.size, 'placeholder');
      } else if (ageDays > 0 && age > ageDays * DAY) {
        if (remove(full, stat.size, 'expired')) expired.push({ dvrId: +dvrId, ch: +ch, path: `/thumbnails/${name}` });
      }
    }

    if (!dryRun && expired.length) {
      const reset = db.prepare(
        'UPDATE cameras SET thumbnail_path = NULL, last_thumbnail_at = NULL WHERE dvr_id = ? AND channel_no = ? AND thumbnail_path = ?',
      );
      db.transaction(() => expired.forEach((e) => reset.run(e.dvrId, e.ch, e.path)))();
    }
  }

  // Sisa snapshot FFmpeg yang gagal dibersihkan (mis. proses terbunuh)
  try {
    const tmp = os.tmpdir();
    for (const name of fs.readdirSync(tmp)) {
      if (!TMP_SNAP.test(name)) continue;
      const full = path.join(tmp, name);
      try {
        const stat = fs.statSync(full);
        if (now - stat.mtimeMs > HOUR) remove(full, stat.size, 'ffmpeg-temp');
      } catch {
        /* abaikan */
      }
    }
  } catch {
    /* folder temp tidak bisa dibaca — lewati */
  }

  return result;
}

function formatResult(r) {
  if (!r.removed) return null;
  const mb = (r.freedBytes / 1024 / 1024).toFixed(1);
  const detail = Object.entries(r.byReason).map(([k, v]) => `${k}: ${v}`).join(', ');
  return `Dihapus ${r.removed} dari ${r.scanned} file, ${mb} MB dibebaskan (${detail})`;
}

module.exports = { cleanupThumbnails, formatResult };
