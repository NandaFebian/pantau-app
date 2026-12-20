# Lobby TV (`/lobby`) — Design

## Intent
Layar TV di lobby kantor yang menampilkan kondisi CCTV seluruh jaringan (±531 DVR) secara
otomatis, tanpa login, supaya masalah langsung terlihat tanpa membuka dashboard. Web monitoring
utama tidak boleh berubah perilaku.

## Goals
- Route `/lobby` tanpa sidebar/login, dibuka dengan `?key=` (LOBBY_TOKEN).
- Rotasi slide: Ringkasan → Kamera Kunci → ulangi.
- TV tidak pernah memicu request langsung ke DVR untuk ringkasan; endpoint hanya membaca cache.

## Non-goals / anti-goals
- Tidak menambah dependency (tidak ada Redis, go2rtc opsional dan tidak dibundel).
- Tidak mengubah endpoint/halaman yang sudah ada (selain refactor internal tanpa perubahan perilaku).
- Anti-goal: membanjiri 531 DVR dengan request tiap 30 detik.

## Approaches
1. **Poller aktif ke semua DVR tiap 30 dtk** (`Promise.allSettled`) — ditolak: ±531 koneksi ISAPI
   sekaligus, tidak selesai dalam 30 dtk, bentrok dengan auto-ping.
2. **Poller membaca DB + cek aktif hanya DVR kamera kunci** — DIPILIH. Auto-ping (tiap 5 menit,
   konkurensi 15) sudah menyimpan status DVR/kamera/HDD ke SQLite. Poller lobby tiap
   `LOBBY_POLL_MS` (default 30000) membangun ringkasan dari DB ke cache memori, dan secara aktif
   mengecek (`pingSingleDevice`, `Promise.allSettled`, timeout 8 dtk, tanpa tumpang-tindih per DVR)
   hanya DVR yang punya kamera kunci.
3. **Endpoint menghitung ringkasan langsung dari DB per request** — ditolak: tidak sesuai
   permintaan (cache + poller) dan setiap TV menambah query berat.

## Design
### Backend
- `server/lib/lobbyPoller.js`: `setTimeout` berantai, tidak pernah crash (try/catch), cache
  `{ summary, updatedAt, lastError }`. Status per DVR: `offline` (status offline),
  `warning` (unknown / ada kamera terpasang offline / ada HDD bermasalah), `ok`. DVR dengan IP
  kosong/`0.0.0.0` tidak dihitung (belum dikonfigurasi — sama seperti prioritas 4 di auto-ping).
  HDD bermasalah = `dvr_storage.status NOT IN ('ok','notexist')` (aturan yang sama dengan auto-ping).
  Status global: `critical` jika ada DVR offline atau HDD bermasalah, `warning` jika ada kamera
  offline, selain itu `ok`.
- Bandwidth: throughput server dashboard (Mbps) = selisih total byte dari `bandwidthTracker`
  dibagi selang waktu poll. Satu-satunya data bandwidth yang ada; diberi label "Traffic server".
- `server/routes/lobby.js` di `/api/lobby`: middleware key (`x-lobby-key` / `?key=`, sha256 +
  `crypto.timingSafeEqual`), whitelist IP opsional `LOBBY_ALLOWED_IPS` (prefix `::ffff:` dibuang,
  `trust proxy` tidak diubah), `Cache-Control: no-store`, hanya GET:
  - `GET /summary` — dari cache.
  - `GET /config` — `{ rotation: { summarySec: 20, camerasSec: 30 }, streamBaseUrl, cameras }`.
  - `GET /stream/:cameraId` — hanya kamera `is_lobby = 1`; memakai ulang handler MJPEG FFmpeg
    yang sama dengan web utama (diekstrak jadi fungsi, perilaku route lama tetap).
- DB: kolom `cameras.is_lobby INTEGER NOT NULL DEFAULT 0`, `cameras.lobby_order INTEGER NOT NULL DEFAULT 0`.
- `PUT /api/dvr/:id/cameras/:channelNo/lobby` (izin sama dengan edit nama kamera, scope via
  `router.param`) untuk toggle; endpoint edit nama tidak diubah.

### Frontend
- `/lobby` ditangani di `App` sebelum `Gate` (tidak butuh login). Fetch memakai `fetch` biasa
  dengan header `x-lobby-key` (bukan `api()`, supaya JWT tidak terkirim dan tidak memicu logout).
- `LobbyPage`: config sekali (retry 10 dtk), summary tiap 15 dtk, rotasi dengan durasi dari
  config, stream tetap ter-mount (opacity), reload tiap 6 jam, semua timer dibersihkan.
- Stream: `<img>` MJPEG (`/api/lobby/stream/:id?key=`), reconnect tiap 25 menit (server memutus
  stream di 30 menit), placeholder "Kamera offline" + retry saat error. Jika `STREAM_BASE_URL`
  diisi → iframe go2rtc `{base}/stream.html?src=dvr{dvrId}_ch{ch}&mode=webrtc,mse`.
- Toggle "Lobby" + urutan per channel di modal Edit DVR; disimpan setelah DVR tersimpan.
- Gaya TV: gelap, `clamp()`/`vw`, tanpa scrollbar & cursor, fade antar slide.

### Lainnya
- `.env.example`: LOBBY_TOKEN, LOBBY_ALLOWED_IPS, LOBBY_POLL_MS, STREAM_BASE_URL.
- `go2rtc.example.yaml` (sub-stream Hikvision `/Streaming/Channels/102`, Dahua `subtype=1`).
- README: membuat token, URL TV, Chrome kiosk.

## Known limits (builder's calls)
- Kamera kunci memakai slot stream bersama (maks 12) dengan operator.
- Dengan 531 DVR hampir selalu ada yang offline → status sering `critical`; sesuai aturan yang diminta.
- Verifikasi: hanya `typecheck`/`build` tersedia (tidak ada lint/test); backend diuji dengan skrip smoke lokal.
