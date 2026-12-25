const Database = require('better-sqlite3');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const path = require('path');

// DB_PATH opsional (mis. untuk testing dengan salinan database); default tidak berubah.
require('./env');
const db = new Database(process.env.DB_PATH || path.join(__dirname, '..', 'dvr_monitor.db'));

// Aktifkan WAL mode untuk performa lebih baik
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

// =============================================
//  BUAT TABEL
// =============================================
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT UNIQUE NOT NULL,
    password TEXT NOT NULL,
    full_name TEXT NOT NULL,
    email TEXT,
    role TEXT NOT NULL DEFAULT 'viewer',
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT DEFAULT (datetime('now','localtime')),
    last_login TEXT
  );

  CREATE TABLE IF NOT EXISTS dvr_devices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    ip_address TEXT NOT NULL,
    port INTEGER NOT NULL DEFAULT 80,
    username TEXT NOT NULL DEFAULT 'admin',
    password TEXT NOT NULL DEFAULT 'admin12345',
    location TEXT,
    channel_count INTEGER NOT NULL DEFAULT 8,
    installed_cameras INTEGER,
    is_active INTEGER NOT NULL DEFAULT 1,
    status TEXT DEFAULT 'unknown',
    last_check TEXT,
    model TEXT,
    serial_number TEXT,
    firmware_version TEXT,
    protocol TEXT NOT NULL DEFAULT 'auto',
    onvif_port INTEGER DEFAULT 80,
    created_at TEXT DEFAULT (datetime('now','localtime'))
  );

  CREATE TABLE IF NOT EXISTS dvr_storage (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    dvr_id INTEGER NOT NULL,
    hdd_no INTEGER NOT NULL,
    capacity_mb INTEGER,
    free_space_mb INTEGER,
    status TEXT,
    property TEXT,
    updated_at TEXT DEFAULT (datetime('now','localtime')),
    FOREIGN KEY (dvr_id) REFERENCES dvr_devices(id) ON DELETE CASCADE,
    UNIQUE(dvr_id, hdd_no)
  );

  CREATE TABLE IF NOT EXISTS cameras (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    dvr_id INTEGER NOT NULL,
    channel_no INTEGER NOT NULL,
    name TEXT NOT NULL,
    location TEXT,
    status TEXT DEFAULT 'unknown',
    FOREIGN KEY (dvr_id) REFERENCES dvr_devices(id) ON DELETE CASCADE,
    UNIQUE(dvr_id, channel_no)
  );

  -- Riwayat kapan kamera mati & kapan nyala kembali, plus catatan penyebab dari tim support.
  -- Satu baris = satu insiden mati. came_online_at NULL artinya masih offline sampai sekarang.
  CREATE TABLE IF NOT EXISTS camera_downtime_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    camera_id INTEGER NOT NULL,
    dvr_id INTEGER NOT NULL,
    channel_no INTEGER NOT NULL,
    went_offline_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    came_online_at TEXT,
    note TEXT,
    note_by INTEGER,
    note_at TEXT,
    FOREIGN KEY (camera_id) REFERENCES cameras(id) ON DELETE CASCADE,
    FOREIGN KEY (dvr_id) REFERENCES dvr_devices(id) ON DELETE CASCADE,
    FOREIGN KEY (note_by) REFERENCES users(id)
  );

  CREATE INDEX IF NOT EXISTS idx_downtime_camera ON camera_downtime_log(camera_id);
  CREATE INDEX IF NOT EXISTS idx_downtime_open ON camera_downtime_log(camera_id, came_online_at);
  CREATE INDEX IF NOT EXISTS idx_downtime_offline_at ON camera_downtime_log(went_offline_at);

  CREATE TABLE IF NOT EXISTS user_access (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    dvr_id INTEGER,
    camera_id INTEGER,
    can_view INTEGER DEFAULT 1,
    can_playback INTEGER DEFAULT 0,
    can_ptz INTEGER DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now','localtime')),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (dvr_id) REFERENCES dvr_devices(id) ON DELETE CASCADE,
    FOREIGN KEY (camera_id) REFERENCES cameras(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS regions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT UNIQUE NOT NULL,
    created_at TEXT DEFAULT (datetime('now','localtime'))
  );

  CREATE TABLE IF NOT EXISTS areas (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    region_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    created_at TEXT DEFAULT (datetime('now','localtime')),
    FOREIGN KEY (region_id) REFERENCES regions(id) ON DELETE CASCADE,
    UNIQUE(region_id, name)
  );

  CREATE TABLE IF NOT EXISTS locations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    area_id INTEGER,
    name TEXT UNIQUE NOT NULL,
    type TEXT NOT NULL DEFAULT 'store',
    address TEXT,
    created_at TEXT DEFAULT (datetime('now','localtime')),
    FOREIGN KEY (area_id) REFERENCES areas(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS roles (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    key TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL,
    description TEXT,
    is_system INTEGER NOT NULL DEFAULT 0,
    can_manage_dvr INTEGER NOT NULL DEFAULT 0,
    can_manage_users INTEGER NOT NULL DEFAULT 0,
    can_manage_locations INTEGER NOT NULL DEFAULT 0,
    access_all_locations_default INTEGER NOT NULL DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now','localtime'))
  );

  CREATE TABLE IF NOT EXISTS user_scopes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    scope_type TEXT NOT NULL CHECK(scope_type IN ('region','area','location')),
    scope_id INTEGER NOT NULL,
    created_at TEXT DEFAULT (datetime('now','localtime')),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    UNIQUE(user_id, scope_type, scope_id)
  );

  CREATE TABLE IF NOT EXISTS role_scopes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    role_id INTEGER NOT NULL,
    scope_type TEXT NOT NULL CHECK(scope_type IN ('region','area','location')),
    scope_id INTEGER NOT NULL,
    created_at TEXT DEFAULT (datetime('now','localtime')),
    FOREIGN KEY (role_id) REFERENCES roles(id) ON DELETE CASCADE,
    UNIQUE(role_id, scope_type, scope_id)
  );

  CREATE INDEX IF NOT EXISTS idx_role_scopes_role ON role_scopes(role_id);

  CREATE TABLE IF NOT EXISTS activity_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER,
    action TEXT NOT NULL,
    detail TEXT,
    ip_address TEXT,
    created_at TEXT DEFAULT (datetime('now','localtime')),
    FOREIGN KEY (user_id) REFERENCES users(id)
  );
  CREATE INDEX IF NOT EXISTS idx_activity_created ON activity_logs(created_at);
`);

// =============================================
//  MIGRASI: tambah kolom baru ke database lama (aman dijalankan berkali-kali)
// =============================================
function columnExists(table, column) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all();
  return cols.some(c => c.name === column);
}

if (!columnExists('dvr_devices', 'model')) {
  db.exec(`ALTER TABLE dvr_devices ADD COLUMN model TEXT`);
}
if (!columnExists('dvr_devices', 'serial_number')) {
  db.exec(`ALTER TABLE dvr_devices ADD COLUMN serial_number TEXT`);
}
if (!columnExists('dvr_devices', 'firmware_version')) {
  db.exec(`ALTER TABLE dvr_devices ADD COLUMN firmware_version TEXT`);
}
if (!columnExists('dvr_devices', 'protocol')) {
  db.exec(`ALTER TABLE dvr_devices ADD COLUMN protocol TEXT NOT NULL DEFAULT 'isapi'`);
}
if (!columnExists('dvr_devices', 'onvif_port')) {
  db.exec(`ALTER TABLE dvr_devices ADD COLUMN onvif_port INTEGER DEFAULT 80`);
}
if (!columnExists('dvr_devices', 'installed_cameras')) {
  db.exec(`ALTER TABLE dvr_devices ADD COLUMN installed_cameras INTEGER`);
}
if (!columnExists('dvr_devices', 'notes')) {
  db.exec(`ALTER TABLE dvr_devices ADD COLUMN notes TEXT`);
}
if (!columnExists('users', 'access_all_locations')) {
  db.exec(`ALTER TABLE users ADD COLUMN access_all_locations INTEGER NOT NULL DEFAULT 0`);
}
if (!columnExists('users', 'can_manage_users')) {
  db.exec(`ALTER TABLE users ADD COLUMN can_manage_users INTEGER NOT NULL DEFAULT 0`);
}
if (!columnExists('locations', 'area_id')) {
  db.exec(`ALTER TABLE locations ADD COLUMN area_id INTEGER REFERENCES areas(id)`);
}
if (!columnExists('locations', 'type')) {
  db.exec(`ALTER TABLE locations ADD COLUMN type TEXT NOT NULL DEFAULT 'store'`);
}
if (!columnExists('dvr_devices', 'location_id')) {
  db.exec(`ALTER TABLE dvr_devices ADD COLUMN location_id INTEGER REFERENCES locations(id)`);
}
if (!columnExists('cameras', 'is_installed')) {
  db.exec(`ALTER TABLE cameras ADD COLUMN is_installed INTEGER NOT NULL DEFAULT 1`);
  // Backfill supaya tampilan DVR lama tidak berubah: pertahankan asumsi lama
  // (channel 1..installed_cameras dianggap terpasang, berurutan dari awal).
  // Setelah ini, admin bisa perbaiki channel mana yang benar-benar terpasang
  // lewat form Edit DVR (checkbox per-channel, tidak harus berurutan lagi).
  const dvrsForBackfill = db.prepare('SELECT id, channel_count, installed_cameras FROM dvr_devices').all();
  const markInstalled = db.prepare('UPDATE cameras SET is_installed = 1 WHERE dvr_id = ? AND channel_no <= ?');
  const markNotInstalled = db.prepare('UPDATE cameras SET is_installed = 0 WHERE dvr_id = ? AND channel_no > ?');
  dvrsForBackfill.forEach(dvr => {
    const bound = dvr.installed_cameras || dvr.channel_count;
    markInstalled.run(dvr.id, bound);
    markNotInstalled.run(dvr.id, bound);
  });
}
// Kamera kunci untuk layar TV lobby (/lobby) + urutan tampil.
if (!columnExists('cameras', 'is_lobby')) {
  db.exec(`ALTER TABLE cameras ADD COLUMN is_lobby INTEGER NOT NULL DEFAULT 0`);
}
if (!columnExists('cameras', 'lobby_order')) {
  db.exec(`ALTER TABLE cameras ADD COLUMN lobby_order INTEGER NOT NULL DEFAULT 0`);
}
if (!columnExists('dvr_devices', 'retention_days')) {
  db.exec(`ALTER TABLE dvr_devices ADD COLUMN retention_days INTEGER`);
}
if (!columnExists('dvr_devices', 'retention_checked_at')) {
  db.exec(`ALTER TABLE dvr_devices ADD COLUMN retention_checked_at TEXT`);
}
if (!columnExists('dvr_devices', 'recording_start_at')) {
  db.exec(`ALTER TABLE dvr_devices ADD COLUMN recording_start_at TEXT`);
}
if (!columnExists('dvr_devices', 'recording_end_at')) {
  db.exec(`ALTER TABLE dvr_devices ADD COLUMN recording_end_at TEXT`);
}
// Rentang rekaman per kamera (track = channel*100+1). Kolom di dvr_devices di atas
// tetap dipakai sebagai ringkasan DVR (rekaman terawal s/d terakhir dari semua kamera).
for (const [col, type] of [['recording_start_at', 'TEXT'], ['recording_end_at', 'TEXT'], ['retention_days', 'INTEGER'], ['retention_checked_at', 'TEXT']]) {
  if (!columnExists('cameras', col)) {
    db.exec(`ALTER TABLE cameras ADD COLUMN ${col} ${type}`);
  }
}
// Menandai sejak kapan DVR/kamera/HDD mulai bermasalah (bukan sekadar status saat ini),
// dipakai di Monitoring Masalah untuk menghitung "sudah berapa hari bermasalah".
if (!columnExists('dvr_devices', 'offline_since')) {
  db.exec(`ALTER TABLE dvr_devices ADD COLUMN offline_since TEXT`);
}
if (!columnExists('cameras', 'offline_since')) {
  db.exec(`ALTER TABLE cameras ADD COLUMN offline_since TEXT`);
}
if (!columnExists('cameras', 'thumbnail_path')) {
  db.exec(`ALTER TABLE cameras ADD COLUMN thumbnail_path TEXT`);
}
if (!columnExists('cameras', 'last_thumbnail_at')) {
  db.exec(`ALTER TABLE cameras ADD COLUMN last_thumbnail_at TEXT`);
}
if (!columnExists('dvr_storage', 'problem_since')) {
  db.exec(`ALTER TABLE dvr_storage ADD COLUMN problem_since TEXT`);
}
// Port RTSP untuk FFmpeg snapshot fallback (default 554)
if (!columnExists('dvr_devices', 'rtsp_port')) {
  db.exec(`ALTER TABLE dvr_devices ADD COLUMN rtsp_port INTEGER DEFAULT 554`);
}
// Kolom sinkronisasi waktu DVR dengan waktu server
if (!columnExists('dvr_devices', 'device_time')) {
  db.exec(`ALTER TABLE dvr_devices ADD COLUMN device_time TEXT`);
}
if (!columnExists('dvr_devices', 'time_diff_seconds')) {
  db.exec(`ALTER TABLE dvr_devices ADD COLUMN time_diff_seconds INTEGER`);
}
if (!columnExists('dvr_devices', 'time_synced_at')) {
  db.exec(`ALTER TABLE dvr_devices ADD COLUMN time_synced_at TEXT`);
}
if (!columnExists('dvr_devices', 'ntp_server')) {
  db.exec(`ALTER TABLE dvr_devices ADD COLUMN ntp_server TEXT`);
}
if (!columnExists('dvr_devices', 'time_zone')) {
  db.exec(`ALTER TABLE dvr_devices ADD COLUMN time_zone TEXT`);
}
if (!columnExists('dvr_devices', 'time_mode')) {
  db.exec(`ALTER TABLE dvr_devices ADD COLUMN time_mode TEXT`);
}
if (!columnExists('dvr_devices', 'ntp_verified_at')) {
  db.exec(`ALTER TABLE dvr_devices ADD COLUMN ntp_verified_at TEXT`);
}
// Alasan DVR terakhir gagal dicek (NULL = cek terakhir berhasil)
if (!columnExists('dvr_devices', 'last_error')) {
  db.exec(`ALTER TABLE dvr_devices ADD COLUMN last_error TEXT`);
}

// Tabel Audit Log khusus perubahan konfigurasi NTP & Time Zone DVR
db.exec(`
  CREATE TABLE IF NOT EXISTS ntp_audit_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id TEXT,
    user_id INTEGER,
    username TEXT,
    dvr_id INTEGER NOT NULL,
    dvr_name TEXT,
    ip_address TEXT,
    model TEXT,
    protocol TEXT,
    action TEXT NOT NULL,
    before_config TEXT,
    after_config TEXT,
    verified INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL,
    error_message TEXT,
    attempt_no INTEGER NOT NULL DEFAULT 1,
    created_at TEXT DEFAULT (datetime('now','localtime')),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL,
    FOREIGN KEY (dvr_id) REFERENCES dvr_devices(id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_ntp_audit_dvr ON ntp_audit_logs(dvr_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_ntp_audit_job ON ntp_audit_logs(job_id);
  CREATE INDEX IF NOT EXISTS idx_ntp_audit_created ON ntp_audit_logs(created_at);

  CREATE TABLE IF NOT EXISTS ntp_retry_queue (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id TEXT,
    dvr_id INTEGER NOT NULL UNIQUE,
    user_id INTEGER,
    username TEXT,
    target_config TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 3,
    status TEXT NOT NULL DEFAULT 'pending',
    last_error TEXT,
    next_retry_at TEXT NOT NULL,
    created_at TEXT DEFAULT (datetime('now','localtime')),
    updated_at TEXT DEFAULT (datetime('now','localtime')),
    FOREIGN KEY (dvr_id) REFERENCES dvr_devices(id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_ntp_retry_due ON ntp_retry_queue(status, next_retry_at);

  CREATE TABLE IF NOT EXISTS app_daily_bandwidth (
    day TEXT PRIMARY KEY,
    bytes_in INTEGER NOT NULL DEFAULT 0,
    bytes_out INTEGER NOT NULL DEFAULT 0,
    requests_count INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT DEFAULT (datetime('now','localtime'))
  );
`);
// Pembersihan data yatim (orphaned records) agar integritas referensial foreign key tetap terjaga
db.exec(`
  DELETE FROM camera_downtime_log WHERE NOT EXISTS (SELECT 1 FROM dvr_devices d WHERE d.id = camera_downtime_log.dvr_id) OR NOT EXISTS (SELECT 1 FROM cameras c WHERE c.id = camera_downtime_log.camera_id);
  DELETE FROM user_access WHERE (dvr_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM dvr_devices d WHERE d.id = user_access.dvr_id)) OR (camera_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM cameras c WHERE c.id = user_access.camera_id));
  DELETE FROM cameras WHERE NOT EXISTS (SELECT 1 FROM dvr_devices d WHERE d.id = cameras.dvr_id);
  DELETE FROM dvr_storage WHERE NOT EXISTS (SELECT 1 FROM dvr_devices d WHERE d.id = dvr_storage.dvr_id);
`);

// Backfill: untuk DVR/kamera yang SAAT INI sudah offline tapi belum punya offline_since (data lama
// sebelum kolom ini ada), pakai waktu sekarang sebagai estimasi awal — lebih baik daripada kosong,
// dan akan terus akurat untuk transisi status berikutnya.
db.exec(`UPDATE dvr_devices SET offline_since = datetime('now','localtime') WHERE status = 'offline' AND offline_since IS NULL`);
db.exec(`UPDATE cameras SET offline_since = datetime('now','localtime') WHERE status = 'offline' AND offline_since IS NULL`);

// Backfill: kamera yang SAAT INI sudah offline tapi belum punya baris log downtime terbuka
// (mis. baru upgrade ke fitur log ini) -- dibuatkan satu baris log terbuka pakai offline_since
// yang sudah ada, supaya "Sejak kapan mati" langsung akurat tanpa nunggu siklus ping berikutnya.
db.exec(`
  INSERT INTO camera_downtime_log (camera_id, dvr_id, channel_no, went_offline_at)
  SELECT c.id, c.dvr_id, c.channel_no, COALESCE(c.offline_since, datetime('now','localtime'))
  FROM cameras c
  JOIN dvr_devices d ON c.dvr_id = d.id
  WHERE c.status = 'offline'
  AND NOT EXISTS (
    SELECT 1 FROM camera_downtime_log l WHERE l.camera_id = c.id AND l.came_online_at IS NULL
  )
`);

// =============================================
//  DATA AWAL (hanya jika belum ada)
// =============================================
const adminExists = db.prepare("SELECT id FROM users WHERE username = 'admin'").get();

if (!adminExists) {
  const initialAdminPassword = process.env.ADMIN_INITIAL_PASSWORD || crypto.randomBytes(9).toString('base64url');
  const hashedPassword = bcrypt.hashSync(initialAdminPassword, 10);

  // Buat user admin default
  db.prepare(`
    INSERT INTO users (username, password, full_name, email, role)
    VALUES (?, ?, ?, ?, ?)
  `).run('admin', hashedPassword, 'Administrator', 'admin@perusahaan.com', 'superadmin');

  // Buat beberapa DVR contoh
  const insertDVR = db.prepare(`
    INSERT INTO dvr_devices (name, ip_address, port, username, password, location, channel_count)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  const dvrs = [
    ['DVR-001 Lantai 1', '192.168.1.101', 80, 'admin', 'admin12345', 'Gedung A - Lantai 1', 8],
    ['DVR-002 Parkir', '192.168.1.102', 80, 'admin', 'admin12345', 'Area Parkir Basement', 16],
    ['DVR-003 Lobby', '192.168.1.103', 80, 'admin', 'admin12345', 'Lobby Utama', 4],
    ['DVR-004 Lantai 2', '192.168.1.104', 80, 'admin', 'admin12345', 'Gedung A - Lantai 2', 8],
    ['DVR-005 Gudang', '192.168.1.105', 80, 'admin', 'admin12345', 'Gudang B', 4],
  ];

  const insertCamera = db.prepare(`
    INSERT INTO cameras (dvr_id, channel_no, name, location, status)
    VALUES (?, ?, ?, ?, ?)
  `);

  dvrs.forEach(dvr => {
    const result = insertDVR.run(...dvr);
    const dvrId = result.lastInsertRowid;
    const channelCount = dvr[6];
    for (let i = 1; i <= channelCount; i++) {
      insertCamera.run(dvrId, i, `Kamera ${i} - ${dvr[0]}`, dvr[5], 'online');
    }
  });

  console.log('✓ Database diinisialisasi dengan data contoh');
  console.log(process.env.ADMIN_INITIAL_PASSWORD
    ? '✓ User admin dibuat dengan password dari ADMIN_INITIAL_PASSWORD'
    : `✓ User admin dibuat. Password awal (hanya tampil sekali): ${initialAdminPassword}`);
}

// =============================================
//  MIGRASI: isi master lokasi dari data lokasi (teks bebas) yang sudah ada
//  di dvr_devices, supaya data lama otomatis tersedia sebagai master lokasi.
//  Aman dijalankan berkali-kali (INSERT OR IGNORE).
// =============================================
const existingLocations = db.prepare(
  "SELECT DISTINCT location FROM dvr_devices WHERE location IS NOT NULL AND TRIM(location) != ''"
).all();
const insertLocation = db.prepare('INSERT OR IGNORE INTO locations (name) VALUES (?)');
existingLocations.forEach(l => insertLocation.run(l.location.trim()));

// =============================================
//  MIGRASI: seed 4 role sistem (aman dijalankan berkali-kali)
// =============================================
const roleCount = db.prepare('SELECT COUNT(*) as c FROM roles').get().c;
if (roleCount === 0) {
  const insertRole = db.prepare(`
    INSERT INTO roles (key, name, description, is_system, can_manage_dvr, can_manage_users, can_manage_locations, access_all_locations_default)
    VALUES (?, ?, ?, 1, ?, ?, ?, ?)
  `);
  insertRole.run('superadmin', 'Superadmin', 'Akses penuh ke seluruh sistem', 1, 1, 1, 1);
  insertRole.run('admin', 'Admin', 'Kelola DVR, user, dan master lokasi', 1, 1, 1, 1);
  insertRole.run('operator', 'Operator', 'Lihat live + playback sesuai akses yang diberikan', 0, 0, 0, 0);
  insertRole.run('viewer', 'Viewer', 'Hanya lihat live sesuai akses yang diberikan', 0, 0, 0, 0);
}

// =============================================
//  MIGRASI: bungkus lokasi lama (area_id kosong) ke Region+Area sementara
//  supaya data lama tetap tampil di hierarki baru tanpa perlu direset.
//  Tipe (back_office/store) ditebak dari prefix nama.
// =============================================
const orphanLocations = db.prepare("SELECT id, name FROM locations WHERE area_id IS NULL").all();
if (orphanLocations.length > 0) {
  let legacyRegion = db.prepare("SELECT id FROM regions WHERE name = ?").get('Migrasi Data Lama');
  const legacyRegionId = legacyRegion
    ? legacyRegion.id
    : db.prepare('INSERT INTO regions (name) VALUES (?)').run('Migrasi Data Lama').lastInsertRowid;

  let legacyArea = db.prepare("SELECT id FROM areas WHERE region_id = ? AND name = ?").get(legacyRegionId, 'Migrasi Data Lama');
  const legacyAreaId = legacyArea
    ? legacyArea.id
    : db.prepare('INSERT INTO areas (region_id, name) VALUES (?, ?)').run(legacyRegionId, 'Migrasi Data Lama').lastInsertRowid;

  const updateLocation = db.prepare('UPDATE locations SET area_id = ?, type = ? WHERE id = ?');
  orphanLocations.forEach(loc => {
    const type = /^BO\b/i.test(loc.name) ? 'back_office' : /^Store\b/i.test(loc.name) ? 'store' : 'back_office';
    updateLocation.run(legacyAreaId, type, loc.id);
  });
}

// =============================================
//  MIGRASI: backfill dvr_devices.location_id dari teks dvr_devices.location
//  yang cocok dengan locations.name (relasi jadi FK yang solid, bukan teks).
// =============================================
const dvrsNeedingLocationId = db.prepare(
  "SELECT id, location FROM dvr_devices WHERE location_id IS NULL AND location IS NOT NULL AND TRIM(location) != ''"
).all();
const findLocationByName = db.prepare('SELECT id FROM locations WHERE name = ?');
const updateDvrLocationId = db.prepare('UPDATE dvr_devices SET location_id = ? WHERE id = ?');
dvrsNeedingLocationId.forEach(dvr => {
  const loc = findLocationByName.get(dvr.location.trim());
  if (loc) updateDvrLocationId.run(loc.id, dvr.id);
});

// =============================================
//  MIGRASI: pindahkan user_locations (fitur akses lokasi sebelumnya) ke
//  user_scopes (scope_type='location'), lalu hapus tabel lama.
// =============================================
const userLocationsTableExists = db.prepare(
  "SELECT name FROM sqlite_master WHERE type='table' AND name='user_locations'"
).get();
if (userLocationsTableExists) {
  const oldUserLocations = db.prepare('SELECT user_id, location_id FROM user_locations').all();
  const insertScope = db.prepare('INSERT OR IGNORE INTO user_scopes (user_id, scope_type, scope_id) VALUES (?, ?, ?)');
  oldUserLocations.forEach(ul => insertScope.run(ul.user_id, 'location', ul.location_id));
  db.exec('DROP TABLE user_locations');
}

// =============================================
//  MIGRASI: pastikan tabel role_scopes selalu dibuat (aman dijalankan berkali-kali)
// =============================================
db.exec(`
  CREATE TABLE IF NOT EXISTS role_scopes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    role_id INTEGER NOT NULL,
    scope_type TEXT NOT NULL CHECK(scope_type IN ('region','area','location')),
    scope_id INTEGER NOT NULL,
    created_at TEXT DEFAULT (datetime('now','localtime')),
    FOREIGN KEY (role_id) REFERENCES roles(id) ON DELETE CASCADE,
    UNIQUE(role_id, scope_type, scope_id)
  );
  CREATE INDEX IF NOT EXISTS idx_role_scopes_role ON role_scopes(role_id);
`);

module.exports = db;
