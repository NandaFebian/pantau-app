# 📹 DVR Monitor Dashboard

Dashboard monitoring DVR Hikvision — kelola 300+ perangkat dari satu tampilan.

---

## ✅ Fitur

- **Dashboard** — statistik DVR online/offline, kamera aktif, log aktivitas terbaru
- **Manajemen DVR** — tambah, edit, hapus DVR; ping cek koneksi ke ISAPI Hikvision
- **Manajemen User** — tambah user, atur role (Viewer / Operator / Admin / Superadmin)
- **Hak Akses** — tentukan user mana yang boleh akses DVR mana, dengan izin: View Live, Playback, PTZ
- **Log Aktivitas** — rekam semua aksi login, tambah user, perubahan akses

---

## 🚀 Cara Instalasi

### 1. Install Node.js
Unduh dari: https://nodejs.org (pilih versi LTS, minimal v20)

### 2. Install dependencies (backend + frontend)
```bash
cd dvr-dashboard
npm install
npm run web:install
```

### 3. Build frontend
```bash
npm run build
```
Jalankan ulang setiap ada perubahan di folder `web/`. Hasil build ada di `web/dist` (tidak masuk git).

### 4. Siapkan konfigurasi
```bash
cp .env.example .env   # lalu isi JWT_SECRET dll. (lihat bagian Konfigurasi)
```

### 5. Jalankan server
```bash
npm start
```
Buka **http://localhost:3002**. UI lama masih tersedia di **/legacy/** selama masa transisi.

### Mode pengembangan frontend
```bash
npm start          # terminal 1 — backend di port 3002
npm run web:dev    # terminal 2 — Vite di http://localhost:5173 (hot reload, /api di-proxy ke 3002)
```

**Login default:**
- Username: `admin`
- Password: `admin123`

> ⚠️ **Ganti password admin setelah login pertama!**

---

## 📁 Struktur Folder

```
dvr-dashboard/
├── server.js              — Entry point: HTTP server + job terjadwal
├── dvr_monitor.db         — Database SQLite (dibuat otomatis; env DB_PATH untuk lokasi lain)
├── server/                — Backend (Express)
│   ├── app.js             — Konfigurasi Express (middleware, route API, penyajian frontend)
│   ├── database.js        — Setup & migrasi SQLite
│   ├── jobs/scheduler.js  — Auto-ping 5 mnt, sync waktu 10 mnt, retry NTP 1 mnt
│   ├── middleware/        — JWT auth & izin, gzip (aman untuk stream MJPEG)
│   ├── routes/            — Endpoint REST /api/* (auth, dvr, users, access, roles, lokasi, qnap)
│   └── lib/               — Klien ISAPI/ONVIF, sinkron waktu, QNAP, bandwidth, scope
├── web/                   — Frontend React 19 + TypeScript (Vite, Tailwind v4, TanStack Query)
│   └── src/
│       ├── features/      — Satu folder per halaman (dashboard, dvr, gallery, live, …)
│       ├── components/    — Komponen bersama (layout, kamera, UI primitif)
│       ├── lib/           — Klien API, tipe data, query hooks, formatter
│       └── auth/          — Sesi login & izin
├── public/                — UI lama (/legacy) + thumbnails/ snapshot kamera
├── scripts/               — Utilitas CLI (import-dvr.js, generator config MediaMTX)
├── config/                — Konfigurasi MediaMTX & nginx
├── data/                  — File data DVR (CSV/XLSX) & template import
├── docs/                  — Panduan pengguna, PRD, catatan
└── archive/               — Backup lama (DB & kode sebelum refactor), tidak dipakai aplikasi
```

**Import DVR massal dari CSV:** `node scripts/import-dvr.js data/DVR.csv --dry-run`

**Pembersihan thumbnail:** berjalan otomatis tiap jam (file kamera yang sudah dihapus, placeholder lama, snapshot > `THUMBNAIL_MAX_AGE_DAYS`, sisa file temp FFmpeg). Manual: `npm run cleanup:thumbnails -- --dry-run`

---

## 🔐 Role & Hak Akses

| Role        | Dashboard | Lihat DVR | Kelola DVR | Kelola User | Atur Akses |
|-------------|-----------|-----------|------------|-------------|------------|
| Viewer      | ✓         | ✓ (terbatas) | ✗       | ✗           | ✗          |
| Operator    | ✓         | ✓         | ✗          | ✗           | ✗          |
| Admin       | ✓         | ✓         | ✓          | ✓           | ✓          |
| Superadmin  | ✓         | ✓         | ✓          | ✓           | ✓          |

---

## 🔌 Koneksi ke DVR Hikvision

Dashboard ini terhubung ke DVR Hikvision via **ISAPI** (HTTP REST API bawaan Hikvision).

Pastikan:
1. DVR dan server ada di jaringan yang sama (LAN)
2. HTTP access di DVR diaktifkan (port 80 atau sesuai setting)
3. Username & password DVR diisi dengan benar saat menambah DVR
4. Coba tombol **🔄 Ping** untuk verifikasi koneksi

---

## ⚙️ Konfigurasi

Semua konfigurasi & rahasia diatur lewat file **`.env`** (tidak masuk git). Template lengkap ada di [`.env.example`](.env.example).

```bash
cp .env.example .env
# buat JWT_SECRET acak:
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
```

| Variabel | Keterangan |
|---|---|
| `JWT_SECRET` | **Wajib di produksi.** Secret token login. Jika kosong (mode dev), dibuat acak tiap start → semua user ter-logout saat restart. |
| `NODE_ENV` | Set `production` agar server menolak start tanpa `JWT_SECRET`. |
| `PORT` | Port HTTP (default `3002`). |
| `ADMIN_INITIAL_PASSWORD` | Password awal user `admin`, hanya saat database pertama dibuat (default `admin123`). |
| `DB_PATH` | Lokasi file SQLite (default `dvr_monitor.db` di root). |
| `QNAP_HOST`, `QNAP_USER`, `QNAP_PASS`, … | Koneksi NAS QNAP untuk fitur Layout PDF. Kosong = fitur nonaktif. |
| `THUMBNAIL_MAX_AGE_DAYS` | Snapshot kamera lebih tua dari N hari dihapus & diambil ulang saat dilihat (default `30`, `0` = nonaktif). |
| `THUMBNAIL_DIR` | Lokasi folder thumbnail (default `public/thumbnails`). |
| `CCTV_ENCRYPT_KEY` | Kunci 32 karakter untuk enkripsi password kamera (fitur streaming MediaMTX). |

Variabel yang sudah diset di environment sistem (PM2, systemd, Docker) tidak ditimpa oleh `.env`.

> 🔒 Jangan pernah commit `.env`, file database (`*.db`), maupun folder `data/` dan `archive/` — semuanya sudah ada di `.gitignore`.

---

## 🔄 Jalankan Otomatis (opsional)

Agar server jalan otomatis saat komputer restart, gunakan **PM2**:
```bash
npm install -g pm2
pm2 start server.js --name dvr-dashboard
pm2 startup
pm2 save
```

---

## 📞 Troubleshooting

**"Cannot connect to DVR"**
- Cek IP address DVR bisa di-ping dari server
- Pastikan port HTTP DVR terbuka (coba akses `http://IP_DVR` di browser)
- Cek username/password DVR sudah benar

**"Module not found"**
- Jalankan `npm install` ulang

**Database error**
- Hapus file `dvr_monitor.db` (di root project) dan restart server (data akan di-reset)
