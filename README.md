# Pantau
# DVR Monitor

Dashboard web untuk memantau ratusan DVR Hikvision dan kamera CCTV-nya dari satu tempat. Dashboard ini menampilkan status online/offline, kondisi HDD, rentang rekaman, sinkronisasi jam, dan live view. Akses tiap user dibatasi per region, area, atau lokasi.

Backend: Node.js + Express + SQLite. Frontend: React 19 + TypeScript (Vite, Tailwind v4, TanStack Query).

---

## Fitur

**Pemantauan**
- **Dashboard**: ringkasan DVR dan kamera online/offline, HDD bermasalah, DVR offline (diurutkan dari dampak terbesar), bandwidth, dan log aktivitas terbaru.
- **Tabel DVR**: daftar DVR per lokasi dengan filter wilayah, status kamera per channel, HDD, selisih jam, dan rentang rekaman.
- **Galeri Kamera** dan **Live View**: snapshot dan stream kamera. Stream dari RTSP memakai FFmpeg bila tersedia.
- **Log Kamera Mati**: riwayat kamera mati dan nyala, lengkap dengan catatan penyebab dari tim support.

**Operasi DVR**
- Ping satu atau semua DVR. Ping otomatis berjalan tiap 5 menit.
- Sinkronisasi jam dan push konfigurasi NTP / zona waktu secara massal. Ada antrian retry otomatis untuk DVR yang sedang offline, dan audit log setiap perubahan.
- **Cek rekaman**: kalender per kamera yang menandai tanggal yang punya rekaman. Rentang rekaman terawal sampai terakhir disimpan per kamera dan per DVR.
- Kelola akun login yang tersimpan di DVR (ISAPI `Security/users`).
- Import DVR massal dari CSV.

**Administrasi**
- **User**, **Role**, **Hak Akses**, dan **Lokasi** (hierarki Region → Area → Lokasi).
- **Layout CCTV (PDF)**: denah CCTV yang diambil dari NAS QNAP.
- **Access Control**: aktivitas keluar-masuk, pengguna, kartu, dan semua data status perangkat Hikvision access control. Hanya untuk `superadmin`.
- **MeshCentral**: link di sidebar, hanya untuk `superadmin`.

**Layar TV lobby**
- Halaman `/lobby` untuk TV kantor: ringkasan status semua DVR dan kamera kunci yang berganti otomatis. Tanpa login, memakai key. Lihat [Layar TV lobby](#layar-tv-lobby).

**Protokol DVR:** ISAPI (Hikvision), PSIA (firmware Hikvision lama), dan ONVIF (status dasar saja; riwayat rekaman tidak didukung).

---

## Kebutuhan

- Node.js **v20+** (LTS).
- Server berada di jaringan yang bisa menjangkau IP DVR (HTTP port DVR, dan RTSP 554 untuk live view).
- Opsional: **FFmpeg** di `PATH` untuk snapshot dan live view lewat RTSP.

---

## Instalasi

```bash
git clone https://github.com/NandaFebian/pantau-app.git
cd pantau-app

npm install            # dependency backend
npm run web:install    # dependency frontend
npm run build          # build frontend ke web/dist

cp .env.example .env   # lalu isi JWT_SECRET (lihat Konfigurasi)
npm start
```

Buka `http://localhost:3002` (atau port sesuai `PORT`).

**Login pertama:** user `admin` dengan password dari `ADMIN_INITIAL_PASSWORD`. Kalau variabel itu kosong, server membuat password acak dan menampilkannya sekali di log saat database pertama kali dibuat.

> ⚠️ Segera ganti password `admin` setelah login pertama.

Akun yang masih memakai password bawaan versi lama wajib membuat password baru saat login.

### Mode pengembangan

```bash
npm run dev        # terminal 1: backend dengan auto-reload (nodemon), port 3002
npm run web:dev    # terminal 2: Vite di http://localhost:5173, /api di-proxy ke 3002
npm run typecheck  # cek tipe TypeScript frontend
```

Saat dijalankan, server ikut menjalankan job terjadwal yang menghubungi DVR asli (ping, sinkronisasi jam). Untuk percobaan yang tidak boleh menyentuh data produksi, arahkan `DB_PATH` ke salinan database.

---

## Deploy & update

Alur yang dipakai: ubah dan uji di lokal → push ke GitHub → pull di server.

Di server:

```bash
git pull
npm install && npm run web:install   # bila ada dependency baru
npm run build                        # bila ada perubahan di web/
pm2 restart dvr-dashboard            # atau cara restart yang dipakai
```

Migrasi database berjalan otomatis saat server start (`server/database.js`).

Setelah `web/` diperbarui, minta semua user memuat ulang tab yang masih terbuka (F5), karena tab itu masih memakai halaman versi lama.

Contoh menjalankan server dengan PM2 agar ikut menyala setelah reboot:

```bash
npm install -g pm2
pm2 start server.js --name dvr-dashboard
pm2 startup && pm2 save
```

---

## Konfigurasi

Semua konfigurasi ada di `.env`. Template lengkap ada di [`.env.example`](.env.example). Variabel yang sudah diset oleh environment sistem (PM2, systemd) tidak ditimpa oleh `.env`.

| Variabel | Default | Keterangan |
|---|---|---|
| `JWT_SECRET` | acak tiap start | **Wajib di produksi.** Tanpa nilai ini semua user ter-logout setiap restart. Buat dengan `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`. |
| `NODE_ENV` | – | Bila `production`, server menolak start tanpa `JWT_SECRET`. |
| `PORT` | `3002` | Port HTTP. |
| `ADMIN_INITIAL_PASSWORD` | acak, tampil di log | Password awal `admin`, hanya dipakai saat database pertama kali dibuat. |
| `DB_PATH` | `dvr_monitor.db` di root | Lokasi file SQLite. |
| `THUMBNAIL_MAX_AGE_DAYS` | `30` | Snapshot yang lebih tua dari N hari diambil ulang. `0` = tidak berdasarkan umur. |
| `THUMBNAIL_DIR` | `public/thumbnails` | Folder snapshot kamera. |
| `LOG_RETENTION_DAYS` | `180` | Umur maksimal log aktivitas, audit NTP, dan riwayat downtime yang sudah selesai. `0` = simpan selamanya. |
| `BACKUP_KEEP` | `7` | Jumlah backup harian database yang disimpan. `0` = backup nonaktif. |
| `BACKUP_DIR` | `backups/` | Lokasi backup harian. |
| `ACS_HOST`, `ACS_PORT`, `ACS_USER`, `ACS_PASS`, `ACS_TZ` | – | Perangkat Hikvision access control untuk menu Access Control. `ACS_TZ` default `+08:00`. |
| `LOBBY_ALLOWED_IPS` | – | Daftar IP TV (pisah koma) yang boleh membuka `/lobby` tanpa key. |
| `LOBBY_TOKEN` | – | Key `/lobby` untuk perangkat di luar `LOBBY_ALLOWED_IPS`. Bila ini dan `LOBBY_ALLOWED_IPS` kosong, API lobby nonaktif (503). |
| `LOBBY_POLL_MS` | `30000` | Interval pembaruan cache ringkasan lobby (minimum 5000). |
| `LOBBY_MAX_STREAMS` | `16` | Batas stream kamera lobby bersamaan. Kuotanya terpisah dari 12 stream Live View. |
| `STREAM_BASE_URL` | – | URL go2rtc untuk kamera lobby. Kosong = stream MJPEG bawaan (FFmpeg). |
| `GO2RTC_URL` | – | API go2rtc di `127.0.0.1` untuk Live View mode Stream (MSE). Kosong = MJPEG bawaan. Lihat [Live View dengan go2rtc](#live-view-dengan-go2rtc). |
| `QNAP_PROTOCOL`, `QNAP_HOST`, `QNAP_FTP_PORT`, `QNAP_FTP_ROOT`, `QNAP_USER`, `QNAP_PASS` | – | Koneksi NAS untuk Layout CCTV. Kosongkan bila tidak dipakai. |

> 🔒 Jangan commit `.env`, file `*.db`, folder thumbnail, atau backup. Semuanya sudah ada di `.gitignore`.

---

## Role & hak akses

Izin diatur di halaman **Role**. Setiap role punya izin: kelola DVR, kelola user, kelola lokasi, dan akses semua lokasi. `superadmin` dan `admin` selalu punya semua izin.

Data yang terlihat oleh user dibatasi oleh **scope lokasi**:

1. **Scope per user** (halaman Hak Akses), berupa region, area, atau lokasi tertentu. Bila diisi, scope ini **menggantikan** scope role.
2. **Scope role**, dipakai sebagai default bila user belum punya scope sendiri.
3. **Akses semua lokasi**, dari role atau dari user, membuka semua DVR.

Scope berlaku di semua endpoint DVR: daftar, statistik dashboard, kamera, live view, cek rekaman, NTP, dan log downtime. DVR di luar scope dibalas `404`. Aturannya ada di `server/lib/scope.js` (`dvrScopeFilter`, `canAccessDvr`).

---

## Layar TV lobby

Halaman `/lobby` menampilkan ringkasan untuk TV kantor: kamera online, DVR bermasalah, HDD error, dan bandwidth server dashboard. Bila ada kamera kunci, halaman bergantian menampilkan ringkasan (20 dtk) dan grid kamera (30 dtk). Data dibaca dari cache di server, jadi TV tidak pernah menghubungi DVR secara langsung.

1. Atur akses di `.env`, lalu restart server. Pilih salah satu atau keduanya:
   - **IP TV (paling sederhana):** `LOBBY_ALLOWED_IPS=192.168.1.50`. TV dengan IP ini membuka `/lobby` tanpa key. Pastikan IP TV tetap (IP statis atau DHCP reservation).
   - **Key:** isi `LOBBY_TOKEN` dengan key acak, untuk perangkat yang IP-nya berubah-ubah:
     ```bash
     node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"
     ```
     Buka `/lobby?key=<LOBBY_TOKEN>` sekali. Key disimpan di browser itu dan dihapus dari address bar, jadi berikutnya cukup `/lobby`.
2. Pilih kamera kunci: buka **Tabel DVR → Edit DVR**, lalu klik ikon TV di channel yang ingin tampil. Angka di sebelahnya menentukan urutan.
3. Buka di TV: `http://<server>:<port>/lobby`

Chrome mode kiosk (layar penuh, tanpa kursor dan bilah alamat):
```bash
chrome --kiosk --autoplay-policy=no-user-gesture-required "http://server/lobby"
```

Kamera lobby memakai stream MJPEG bawaan dengan kuota sendiri (`LOBBY_MAX_STREAMS`, default 16), jadi tidak mengurangi 12 slot Live View. Untuk banyak kamera, pasang [go2rtc](https://github.com/AlexxIT/go2rtc), isi `STREAM_BASE_URL`, lalu beri nama stream `dvr<dvrId>_ch<channel>` di `go2rtc.yaml` (contoh: [`go2rtc.example.yaml`](go2rtc.example.yaml)).

> 🔒 Semua perangkat yang memakai IP di `LOBBY_ALLOWED_IPS` bisa membuka lobby, jadi daftarkan hanya IP TV. Anggap key sebagai rahasia dan ganti `LOBBY_TOKEN` bila bocor. Browser yang sudah menyimpan key lama perlu dibuka sekali lagi dengan `?key=` yang baru.

---

## Live View dengan go2rtc

Mode **Stream** di Live View bawaannya memakai MJPEG dari FFmpeg: boros bandwidth (±2–4 Mbps per kamera) dan dibatasi 6 koneksi per browser. Dengan [go2rtc](https://github.com/AlexxIT/go2rtc), video H.264 dari DVR diteruskan apa adanya ke browser lewat MSE, jadi lebih hemat bandwidth dan CPU. Satu tarikan RTSP dipakai bersama oleh semua penonton kamera yang sama.

```
Browser ──WS /api/live/ws──► Pantau (cek login + scope DVR) ──► go2rtc 127.0.0.1:1984 ──RTSP sub-stream──► DVR
```

Stream tidak perlu ditulis di `go2rtc.yaml`. Pantau mendaftarkan `dvr<id>_ch<channel>` otomatis saat kamera dibuka, dan password DVR tidak pernah dikirim ke browser. Kamera yang gagal (codec H.265, go2rtc mati, sub-stream tidak ada) otomatis kembali ke MJPEG.

> ⚠️ go2rtc tidak punya login, dan API-nya bisa menjalankan perintah di server. Selalu pakai [`go2rtc.example.yaml`](go2rtc.example.yaml), yang membuat semua listener hanya di `127.0.0.1` atau mematikannya. Jangan buka port 1984 / 8554 / 8555 ke jaringan.

**Server Debian**

```bash
sudo useradd --system --no-create-home --shell /usr/sbin/nologin go2rtc
sudo mkdir -p /opt/go2rtc
sudo curl -L -o /opt/go2rtc/go2rtc https://github.com/AlexxIT/go2rtc/releases/download/v1.11.0/go2rtc_linux_amd64
sudo chmod +x /opt/go2rtc/go2rtc
sudo cp go2rtc.example.yaml /opt/go2rtc/go2rtc.yaml
sudo chown -R go2rtc: /opt/go2rtc
```

`/etc/systemd/system/go2rtc.service`:

```ini
[Unit]
Description=go2rtc (Live View Pantau)
After=network-online.target

[Service]
User=go2rtc
ExecStart=/opt/go2rtc/go2rtc -config /opt/go2rtc/go2rtc.yaml
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now go2rtc
ss -ltnp | grep go2rtc          # harus hanya 127.0.0.1:1984 dan 127.0.0.1:8555
```

Lalu isi `GO2RTC_URL=http://127.0.0.1:1984` di `.env` Pantau dan `sudo systemctl restart pantau`.

Bila Pantau di belakang reverse proxy (nginx), teruskan header WebSocket untuk `/api/live/ws` (`proxy_set_header Upgrade $http_upgrade; proxy_set_header Connection "upgrade";`).

**Lokal (Windows)**

Unduh `go2rtc_win64.zip` dari [rilis go2rtc](https://github.com/AlexxIT/go2rtc/releases), ekstrak ke folder `.go2rtc/` (sudah di-gitignore), salin `go2rtc.example.yaml` ke `.go2rtc/go2rtc.yaml`, lalu:

```powershell
.go2rtc\go2rtc_windows_amd64.exe -config .go2rtc\go2rtc.yaml
```

Isi `GO2RTC_URL=http://127.0.0.1:1984` di `.env` dan restart server. Di mode dev (`npm run dev`), Vite sudah meneruskan WebSocket `/api` ke backend.

## Job terjadwal

Diatur di `server/jobs/scheduler.js`:

| Jadwal | Job |
|---|---|
| tiap 5 menit | Ping semua DVR, update status kamera dan HDD |
| tiap 10 menit | Sinkronisasi jam DVR |
| tiap 1 menit | Proses antrian retry NTP |
| tiap jam (menit 17) | Bersihkan thumbnail |
| 02:30 setiap hari | Perawatan database: hapus log lama, backup |
| tiap `LOBBY_POLL_MS` (30 dtk) | Cache ringkasan layar lobby (`server/lib/lobbyPoller.js`); hanya DVR yang punya kamera lobby yang dicek langsung (1 request status, tanpa menulis ke database). Tidak jalan bila `LOBBY_TOKEN` dan `LOBBY_ALLOWED_IPS` kosong |

---

## Struktur folder

```
pantau-app/
├── server.js               Entry point: HTTP server + scheduler
├── server/
│   ├── app.js              Konfigurasi Express, mount route /api/*, sajikan web/dist
│   ├── database.js         Skema & migrasi SQLite
│   ├── env.js              Pemuat .env
│   ├── middleware/         Auth JWT, cek izin, kompresi
│   ├── routes/             auth, dvr, acs, users, access, roles, regions, areas, locations, qnap
│   ├── lib/                scope (RBAC), dvrTimeSync, qnapClient, bandwidthTracker, paths
│   └── jobs/               scheduler, dbMaintenance, thumbnailCleanup
├── web/src/
│   ├── features/           Satu folder per halaman (dashboard, dvr, gallery, live, …)
│   ├── components/         Layout, komponen kamera, UI primitif
│   ├── lib/                Klien API, tipe, query hooks, formatter
│   └── auth/               Sesi login & izin
├── scripts/                import-dvr.js, cleanup-thumbnails.js
├── public/thumbnails/      Snapshot kamera (dibuat otomatis)
└── docs/                   Panduan pengguna (.docx)
```

---

## Utilitas

```bash
node scripts/import-dvr.js daftar-dvr.csv --dry-run   # import DVR massal dari CSV
npm run cleanup:thumbnails -- --dry-run               # bersihkan thumbnail manual
```

Template CSV bisa diunduh dari tombol **Import CSV** di Tabel DVR.

---

## Troubleshooting

**DVR offline atau "tidak ada respons"**
- Pastikan IP DVR bisa dijangkau dari **server**, bukan hanya dari komputer Anda.
- Buka `http://IP_DVR:PORT` dari jaringan server dan pastikan halaman login DVR muncul.
- Pesan "login ditolak (401/403)" berarti username atau password DVR di dashboard salah.

**Rentang rekaman tidak sesuai dengan web DVR**
- Buka kalender rekaman (tombol tanggal di kolom Rekaman), lalu pilih **Perbarui rentang**.
- DVR yang lambat bisa timeout saat pencarian rekaman. Coba lagi saat beban DVR rendah.

**Semua user ter-logout setiap restart**
- `JWT_SECRET` belum diisi di `.env`.

**Database rusak**
- Hentikan server, salin backup terbaru dari `BACKUP_DIR` ke `DB_PATH`, lalu start ulang. Jangan menghapus database: semua data DVR, user, dan riwayat akan hilang.
