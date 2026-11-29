# Analisis PRD & Implementation Plan — CCTV Monitoring System

> **Status:** Menunggu persetujuan sebelum mengubah kode apapun.

---

## 1. Struktur Folder & Entry Point

```
dvr-dashboard/
├── server.js                ← Entry point Node.js (PORT 3002)
├── database.js              ← Inisialisasi SQLite + semua migration
├── package.json
│
├── middleware/
│   └── auth.js              ← JWT verify, requireRole(), requirePermission()
│
├── lib/
│   └── scope.js             ← Logic scope lokasi (region/area/location) per user/role
│
├── routes/
│   ├── auth.js              ← POST /api/auth/login, GET /api/auth/me
│   ├── dvr.js               ← Semua endpoint DVR & kamera (1564 baris)
│   ├── users.js             ← CRUD user
│   ├── roles.js             ← CRUD role + role_scopes
│   ├── access.js            ← Hak akses per-user ke DVR
│   ├── locations.js         ← Master lokasi
│   ├── regions.js           ← Master wilayah
│   └── areas.js             ← Master area
│
└── public/
    ├── index.html           ← SPA utama (~4220 baris, semua JS inline)
    ├── live.html            ← Halaman live view alternatif
    ├── css/                 ← (kosong saat ini)
    ├── js/                  ← (kosong saat ini)
    └── thumbnails/          ← Snapshot JPG/SVG per kamera (cam_{dvrId}_{ch}.jpg)
```

**Entry point:** `server.js` → `node server.js` / `npm start`, port **3002** (env `PORT`).

---

## 2. Sistem Autentikasi & Role

### Autentikasi
- **JWT** via `jsonwebtoken`, secret dari env `JWT_SECRET` (default dev-only key)
- Token di-sign saat login: `{ id, username, role }`, expire **7 hari**
- Token dikirim sebagai `Authorization: Bearer <token>` atau query param `?token=`
- Middleware: `authenticateToken()` di `middleware/auth.js` → set `req.user`

### Role System
- Role disimpan di tabel `roles` (key TEXT UNIQUE: `superadmin`, `admin`, `operator`, `viewer`)
- Kolom permissions di tabel `roles`:
  - `can_manage_dvr`, `can_manage_users`, `can_manage_locations`
  - `access_all_locations_default`
- Override per-user di tabel `users`:
  - `access_all_locations`, `can_manage_users`
- Middleware `requireRole(...roles)` → cek `req.user.role`
- Middleware `requirePermission(permKey)` → cek via `lib/scope.getEffectivePermissions()`

### Scope Lokasi
- `user_scopes` (region/area/location per user) + `role_scopes` (per role)
- `lib/scope.getUserScope(userId)` → merge keduanya
- DVR filter: query ke `/api/dvr` sudah filter berdasarkan scope via `inClause()`

---

## 3. Struktur Database SQLite

**File:** `dvr_monitor.db` (WAL mode, FK ON)

| Tabel | Fungsi |
|-------|--------|
| `users` | id, username, password (bcrypt), full_name, email, **role** (TEXT FK ke roles.key), is_active, access_all_locations, can_manage_users |
| `roles` | id, key, name, can_manage_dvr, can_manage_users, can_manage_locations, access_all_locations_default |
| `dvr_devices` | id, name, ip_address, **port** (HTTP), username, password (plain!), location, channel_count, installed_cameras, status, model, protocol (`auto`/`isapi`/`onvif`), onvif_port, **location_id** (FK locations) |
| `cameras` | id, dvr_id, channel_no, name, location, status, is_installed, thumbnail_path, last_thumbnail_at, offline_since |
| `camera_downtime_log` | Log mati-nyala kamera per insiden |
| `user_access` | dvr_id/camera_id per user (can_view, can_playback, can_ptz) |
| `user_scopes` | Scope region/area/location per user |
| `role_scopes` | Scope region/area/location per role |
| `regions` → `areas` → `locations` | Hierarki wilayah |
| `dvr_storage` | Info HDD per DVR |
| `activity_logs` | Audit log aksi user |

> [!IMPORTANT]
> Password DVR di `dvr_devices.password` saat ini disimpan **plain text**. PRD mensyaratkan enkripsi — ini perlu diubah saat implementasi cctv_devices, tapi **tidak boleh menyentuh `dvr_devices` yang sudah ada** (kompatibilitas).

---

## 4. Routing API

```
server.js mounts:
  POST/GET  /api/auth/*          → routes/auth.js
  *         /api/dvr/*           → routes/dvr.js
  *         /api/users/*         → routes/users.js
  *         /api/access/*        → routes/access.js
  *         /api/locations/*     → routes/locations.js
  *         /api/regions/*       → routes/regions.js
  *         /api/areas/*         → routes/areas.js
  *         /api/roles/*         → routes/roles.js
  GET       /api/health          → inline
  GET       *                    → public/index.html (SPA fallback)
```

**Endpoint DVR existing (routes/dvr.js):**
- `GET  /api/dvr` — daftar DVR (scope-filtered)
- `GET  /api/dvr/stats` — statistik (total, online, offline, kamera)
- `GET  /api/dvr/all-cameras` — semua kamera dengan thumbnail (scope-filtered)
- `GET  /api/dvr/regions` — wilayah untuk dropdown
- `POST /api/dvr` — tambah DVR (admin+)
- `PUT  /api/dvr/:id` — edit DVR
- `DELETE /api/dvr/:id` — hapus DVR (superadmin)
- `POST /api/dvr/:id/ping` — cek koneksi + ambil info ISAPI
- `POST /api/dvr/ping-all` — ping semua (auto-cron 5 menit)
- `GET  /api/dvr/:id/cameras` — daftar kamera 1 DVR
- `GET  /api/dvr/:id/cameras/:ch/thumbnail` — stream gambar snapshot
- `POST /api/dvr/:id/cameras/:ch/refresh-thumbnail` — ambil snapshot baru

---

## 5. Struktur Frontend Existing

- **Single Page Application** di `public/index.html` (~4220 baris, inline `<style>` + `<script>`)
- **Tidak ada framework** (vanilla JS), state dikelola manual
- **CSS Variables**: `--accent`, `--surface`, `--surface2`, `--border`, `--text`, `--muted`, dll.
- **Token**: disimpan di `localStorage` sebagai `dvr_token`

**Halaman (pages) yang sudah ada:**
| Page ID | Fungsi |
|---------|--------|
| `page-dashboard` | Statistik DVR, kartu masalah |
| `page-dvr` | Tabel DVR + expand kamera per DVR |
| `page-dvr-gallery` | Galeri thumbnail kamera (grouped region→DVR) |
| `page-live` | Live view (frame refresh, bukan stream) |
| `page-log` | Activity log |
| `page-cam-downtime` | Log mati kamera |
| `page-access` | Hak akses user |
| `page-users` | Manajemen user |
| `page-roles` | Manajemen role + scope |
| `page-locations` | Master wilayah/area/lokasi |

**Helper functions penting:**
- `api(path, opts)` — wrapper fetch dengan token header
- `authenticateToken` via `GET /api/auth/me` di startup
- `showPage(page)` — navigasi antar halaman
- `toast(msg, type)` — notifikasi

**Live View saat ini:** Bukan streaming RTSP. Pakai `<img>` yang di-refresh berkala dari endpoint `/api/dvr/:id/cameras/:ch/live-frame` (ISAPI snapshot dari DVR langsung, ~1–2 fps).

---

## 6. Dependency Terpasang

| Package | Versi | Fungsi |
|---------|-------|--------|
| `express` | ^4.18.2 | Web framework |
| `better-sqlite3` | ^13.2.0 | SQLite sync driver |
| `jsonwebtoken` | ^9.0.2 | JWT auth |
| `bcryptjs` | ^2.4.3 | Hash password |
| `axios` | ^1.6.7 | HTTP ke DVR (ISAPI) |
| `cors` | ^2.8.5 | CORS middleware |
| `express-rate-limit` | ^7.2.0 | Rate limiting login |
| `node-cron` | ^3.0.3 | Auto-ping terjadwal |
| `onvif` | ^0.7.1 | ONVIF discovery (parsial) |

**Belum ada:** `crypto` (built-in Node), MediaMTX (binary terpisah), Nginx (sistem).

---

## 7. Implementation Plan — Phase 1

> Hanya Phase 1 yang direncanakan untuk persetujuan sekarang (backend + DB).
> Phase 2 (MediaMTX), 3 (Tabler UI), dan 4 (Nginx/Deploy) dibahas setelah Phase 1 selesai.

### A. File yang Akan Ditambahkan

```
routes/
└── cctv.js              ← Semua endpoint /api/cctv/*  (BARU)

lib/
└── cctv-crypto.js       ← Enkripsi/dekripsi password DVR CCTV (BARU)

migrations/
└── 001_cctv_tables.js   ← Script migration yang bisa di-rollback (BARU)
```

### B. File yang Akan Diubah

| File | Perubahan |
|------|-----------|
| `server.js` | Mount `cctvRoutes` di `/api/cctv` |
| `database.js` | Tambah blok migration CCTV (4 tabel baru) |

**Tidak ada perubahan pada:**
- `middleware/auth.js` — dipakai ulang as-is
- `lib/scope.js` — dipakai ulang as-is
- `routes/dvr.js`, `routes/users.js`, dll. — tidak disentuh
- `public/index.html` — belum disentuh di Phase 1
- Tabel `users`, `roles`, `dvr_devices`, `cameras` — tidak diubah

### C. Migration Database (4 tabel baru)

#### `cctv_devices` — DVR/NVR untuk CCTV stream
```sql
CREATE TABLE IF NOT EXISTS cctv_devices (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  name             TEXT NOT NULL,
  brand            TEXT NOT NULL DEFAULT 'hikvision',  -- 'hikvision' | 'dahua'
  ip_address       TEXT NOT NULL,
  rtsp_port        INTEGER NOT NULL DEFAULT 554,
  http_port        INTEGER NOT NULL DEFAULT 80,
  username         TEXT NOT NULL,
  encrypted_password TEXT NOT NULL,                    -- AES-256-GCM, bukan plain
  channel_count    INTEGER NOT NULL DEFAULT 16,
  main_stream_tpl  TEXT,                               -- override path template
  sub_stream_tpl   TEXT,
  status           TEXT NOT NULL DEFAULT 'unknown',
  last_checked_at  TEXT,
  notes            TEXT,
  created_at       TEXT DEFAULT (datetime('now','localtime')),
  updated_at       TEXT DEFAULT (datetime('now','localtime'))
);
```

#### `cctv_cameras` — Kamera individual
```sql
CREATE TABLE IF NOT EXISTS cctv_cameras (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id        INTEGER NOT NULL REFERENCES cctv_devices(id) ON DELETE CASCADE,
  name             TEXT NOT NULL,
  location         TEXT,
  channel_number   INTEGER NOT NULL,
  main_stream_path TEXT,   -- diisi otomatis dari brand jika kosong
  sub_stream_path  TEXT,
  enabled          INTEGER NOT NULL DEFAULT 1,
  created_at       TEXT DEFAULT (datetime('now','localtime')),
  updated_at       TEXT DEFAULT (datetime('now','localtime')),
  UNIQUE(device_id, channel_number)
);
```

#### `cctv_permissions` — Hak akses kamera per user
```sql
CREATE TABLE IF NOT EXISTS cctv_permissions (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  camera_id  INTEGER NOT NULL REFERENCES cctv_cameras(id) ON DELETE CASCADE,
  created_at TEXT DEFAULT (datetime('now','localtime')),
  UNIQUE(user_id, camera_id)
);
```

#### `cctv_stream_sessions` — Token streaming aktif
```sql
CREATE TABLE IF NOT EXISTS cctv_stream_sessions (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  camera_id   INTEGER NOT NULL REFERENCES cctv_cameras(id) ON DELETE CASCADE,
  stream_type TEXT NOT NULL DEFAULT 'sub',  -- 'main' | 'sub'
  token       TEXT NOT NULL UNIQUE,          -- random token untuk auth ke MediaMTX
  started_at  TEXT DEFAULT (datetime('now','localtime')),
  expires_at  TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_cctv_sessions_token ON cctv_stream_sessions(token);
CREATE INDEX IF NOT EXISTS idx_cctv_sessions_expires ON cctv_stream_sessions(expires_at);
```

### D. Endpoint API Baru (`routes/cctv.js`)

Semua endpoint menggunakan `authenticateToken` existing.

```
Dashboard:
  GET  /api/cctv/dashboard/stats

DVR Management (admin+):
  GET    /api/cctv/devices
  POST   /api/cctv/devices
  PUT    /api/cctv/devices/:id
  DELETE /api/cctv/devices/:id

Camera Management:
  GET    /api/cctv/cameras          ← filtered by permission
  GET    /api/cctv/cameras/:id
  POST   /api/cctv/cameras          ← admin+
  PUT    /api/cctv/cameras/:id      ← admin+
  DELETE /api/cctv/cameras/:id      ← admin+

Stream:
  POST /api/cctv/cameras/:id/stream-token   ← generate token, simpan ke session
  GET  /api/cctv/streams/active             ← admin: lihat active sessions
  POST /api/cctv/auth/validate-stream       ← MediaMTX HTTP auth hook

Permission:
  GET    /api/cctv/permissions
  POST   /api/cctv/permissions
  DELETE /api/cctv/permissions/:id
```

### E. Enkripsi Password DVR (`lib/cctv-crypto.js`)

- Gunakan `crypto` (built-in Node) — AES-256-GCM
- Key dari env `CCTV_ENCRYPT_KEY` (wajib diset di produksi, 32 char)
- Fungsi: `encrypt(plain) → "iv:tag:ciphertext"`, `decrypt(stored) → plain`
- Password **tidak pernah** dikirim ke frontend
- RTSP URL dibangun di backend saja, tidak di-expose ke browser

---

## 8. Potensi Konflik & Mitigasi

| Potensi Konflik | Mitigasi |
|----------------|----------|
| Namespace API `/api/cctv/*` belum dipakai → **aman** | Tidak ada konflik |
| Tabel `cctv_*` belum ada → **aman** | `CREATE TABLE IF NOT EXISTS` |
| `dvr_devices` existing sudah punya `password` plain text | Tabel CCTV baru **terpisah**, tidak mengubah `dvr_devices` |
| `users` & `roles` tidak diubah | FK hanya reference `users(id)` — tidak ubah struktur |
| Port 3002 sudah dipakai | CCTV routes di-mount di server yang sama |
| `server.js` sudah ada guard check `typeof mod !== 'function'` | `cctv.js` harus `module.exports = router` |
| Auto-ping cron di `server.js` memanggil `dvrRoutes.pingAllDevices()` | Tidak terpengaruh penambahan route baru |
| `public/index.html` SPA — route `GET *` mengirim index.html | `/api/cctv/*` di-mount **sebelum** catch-all `GET *` |

---

## 9. Yang Tidak Akan Dilakukan

- ❌ Tidak membuat sistem login baru
- ❌ Tidak mengubah tabel `users`, `roles`, `dvr_devices`, `cameras`
- ❌ Tidak menghapus/mengubah endpoint `/api/dvr/*` yang ada
- ❌ Tidak mengganti SQLite dengan DB lain
- ❌ Tidak menggunakan React/Vue/Angular
- ❌ Tidak mengirim RTSP URL atau kredensial DVR ke browser
- ❌ Tidak install MediaMTX di Phase 1 (Phase 2)
- ❌ Tidak mengubah `public/index.html` di Phase 1 (Phase 3)

---

## 10. Urutan Implementasi Phase 1

```
1. lib/cctv-crypto.js          — enkripsi password
2. database.js                 — tambah 4 tabel CCTV di blok migration
3. routes/cctv.js              — semua endpoint (devices, cameras, permissions, stream-token)
4. server.js                   — mount app.use('/api/cctv', cctvRoutes)
5. Test manual via curl/Postman
```

**Estimasi:** 4 file diubah/ditambah, tidak ada perubahan breaking.

---

> [!NOTE]
> Setelah Phase 1 disetujui dan selesai, baru dilanjutkan ke:
> - **Phase 2**: Instalasi & konfigurasi MediaMTX di Debian, integrasi HTTP auth hook
> - **Phase 3**: Tambah halaman CCTV di `public/index.html` dengan Tabler UI CSS (CDN)
> - **Phase 4**: Nginx reverse proxy, HTTPS, WebRTC ICE config, TURN server
