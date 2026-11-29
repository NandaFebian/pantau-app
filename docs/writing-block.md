# PRODUCT REQUIREMENTS DOCUMENT (PRD)
# CCTV Monitoring System – Existing Node.js Application

## 1. Project Overview

Mengembangkan aplikasi monitoring CCTV kantor berbasis web dengan mengintegrasikan sistem streaming RTSP dari DVR/NVR Hikvision dan Dahua.

Aplikasi saat ini sudah berjalan menggunakan Node.js dan SQLite, serta telah memiliki sistem login dan role user.

Pengembangan dilakukan dengan mempertahankan arsitektur aplikasi yang sudah ada, tanpa membangun ulang sistem autentikasi maupun backend utama.

Tujuan utama adalah menyediakan dashboard CCTV modern, ringan, responsif, dan dapat diakses melalui jaringan LAN maupun internet.

## 2. Existing Technology Stack

- Operating System: Debian Linux
- Backend: Node.js (existing application)
- Database: SQLite
- DVR/NVR: Hikvision dan Dahua
- Streaming Source: RTSP
- Frontend: Existing JavaScript application
- Authentication: Existing login system
- Authorization: Existing role-based access control

## 3. Proposed Technology Stack

Tambahkan teknologi berikut:

- UI Framework: Tabler UI
- Frontend Interaction: Alpine.js (opsional jika diperlukan)
- Streaming Gateway: MediaMTX
- Video Protocol: WebRTC
- Reverse Proxy: Nginx
- Streaming Player: MediaMTX WebRTC Reader
- Database: Tetap menggunakan SQLite

Jangan menggunakan React, Vue, Angular, atau framework frontend besar kecuali benar-benar diperlukan.

## 4. Main Objectives

1. Memodernisasi tampilan aplikasi CCTV.
2. Mengintegrasikan RTSP dari DVR Hikvision dan Dahua.
3. Menggunakan MediaMTX sebagai streaming gateway.
4. Mendukung monitoring lebih dari 64 channel kamera.
5. Mengimplementasikan akses kamera berdasarkan role dan permission user.
6. Mendukung akses LAN dan internet.
7. Mengoptimalkan penggunaan bandwidth dan resource server.
8. Mempertahankan seluruh fungsi aplikasi lama yang masih digunakan.

## 5. Functional Requirements

### A. Dashboard

Buat halaman dashboard dengan informasi:

- Total kamera terdaftar.
- Kamera online.
- Kamera offline.
- Jumlah stream aktif.
- Ringkasan status sistem.
- Daftar kamera berdasarkan lokasi.

Gunakan desain modern dengan dark theme.

### B. Live Camera Monitoring

Fitur yang harus tersedia:

- Menampilkan live stream CCTV menggunakan WebRTC.
- Grid kamera 2x2, 3x3, dan 4x4.
- Pagination untuk lebih dari 16 kamera.
- Lazy loading kamera.
- Fullscreen untuk setiap kamera.
- Status kamera Online / Offline.
- Indikator loading ketika stream sedang dimuat.
- Placeholder ketika kamera tidak tersedia.
- Stop stream ketika kamera tidak lagi ditampilkan.
- Pemilihan kualitas stream Main Stream dan Substream.

Gunakan Substream untuk grid monitoring dan Main Stream untuk fullscreen.

Jangan membuka seluruh stream sekaligus.

### C. Camera Management

Buat halaman pengelolaan kamera dengan fitur CRUD:

- Tambah kamera.
- Edit kamera.
- Hapus kamera.
- Aktif/nonaktifkan kamera.
- Pengaturan nama kamera.
- Pengaturan lokasi kamera.
- Pemilihan DVR/NVR.
- Pemilihan nomor channel.
- Pengaturan main stream dan substream.
- Informasi merek DVR.
- Informasi status kamera.

Mendukung dua jenis DVR:

1. Hikvision
   - Main Stream: /Streaming/Channels/101
   - Substream: /Streaming/Channels/102

2. Dahua
   - Main Stream: /cam/realmonitor?channel=1&subtype=0
   - Substream: /cam/realmonitor?channel=1&subtype=1

Catatan: Pola RTSP harus dapat disesuaikan berdasarkan model DVR/NVR.

### D. DVR/NVR Management

Buat fitur pengelolaan perangkat DVR/NVR:

- Tambah perangkat DVR.
- Edit perangkat.
- Hapus perangkat.
- Merek DVR.
- IP Address.
- RTSP Port.
- Username.
- Password.
- Jumlah channel.
- Status koneksi.

Kredensial DVR harus disimpan secara aman dan tidak pernah dikirim ke frontend.

### E. User Permission

Integrasikan dengan sistem login dan role yang sudah ada.

Ketentuan:

- Admin dapat mengakses seluruh kamera.
- Operator hanya dapat mengakses kamera yang diberikan.
- User hanya dapat melihat kamera sesuai permission.
- Admin dapat mengatur permission kamera per user.
- User tidak boleh mengakses stream secara langsung tanpa otorisasi backend.

Jangan membuat sistem login baru.

Jangan mengganti struktur tabel users dan roles yang sudah ada.

### F. Playback

Sediakan menu playback sebagai integrasi dengan fitur rekaman DVR/NVR yang sudah tersedia.

Jangan menjadikan MediaMTX sebagai pengganti sistem recording DVR.

Jika API playback DVR belum tersedia, buat placeholder atau rancangan integrasinya terlebih dahulu.

## 6. Database Requirements

Gunakan SQLite yang sudah ada.

Tambahkan tabel berikut:

### cctv_devices
- id
- name
- brand
- ip_address
- rtsp_port
- username
- encrypted_password
- channel_count
- status
- created_at
- updated_at

### cctv_cameras
- id
- device_id
- name
- location
- channel_number
- main_stream_path
- sub_stream_path
- enabled
- created_at
- updated_at

### cctv_permissions
- id
- user_id
- camera_id
- created_at

### cctv_stream_sessions
- id
- user_id
- camera_id
- stream_type
- started_at
- expires_at

Gunakan foreign key dan migration.

Sesuaikan tipe data dan relasi user dengan struktur database existing.

Jangan membuat tabel users atau roles baru.

## 7. Backend API Requirements

Tambahkan modul API CCTV pada backend existing.

Endpoint yang diperlukan:

### Dashboard
- GET /api/cctv/dashboard/stats

### DVR Management
- GET /api/cctv/devices
- POST /api/cctv/devices
- PUT /api/cctv/devices/:id
- DELETE /api/cctv/devices/:id

### Camera Management
- GET /api/cctv/cameras
- GET /api/cctv/cameras/:id
- POST /api/cctv/cameras
- PUT /api/cctv/cameras/:id
- DELETE /api/cctv/cameras/:id

### Stream
- POST /api/cctv/cameras/:id/stream-token
- GET /api/cctv/streams/active

### Permission
- GET /api/cctv/permissions
- POST /api/cctv/permissions
- DELETE /api/cctv/permissions/:id

Seluruh endpoint harus menggunakan middleware autentikasi dan authorization existing.

## 8. MediaMTX Integration

Gunakan MediaMTX sebagai streaming gateway.

Ketentuan:

- RTSP dari DVR/NVR ditarik oleh MediaMTX.
- MediaMTX menyediakan output WebRTC.
- Gunakan sourceOnDemand agar kamera tidak terus-menerus streaming ketika tidak ditonton.
- Buat path streaming berdasarkan kamera.
- Setiap kamera memiliki path main stream dan substream.
- Maksimal jumlah viewer per kamera dapat dikonfigurasi.
- Gunakan external HTTP authentication dari MediaMTX ke Node.js.
- Node.js memvalidasi token dan hak akses kamera.
- Jangan mengekspos RTSP port ke internet.
- Konfigurasi MediaMTX harus dapat dihasilkan berdasarkan data DVR dan kamera di SQLite.

Penerapan perubahan konfigurasi MediaMTX harus tervalidasi dan tidak mengganggu stream kamera lain.

## 9. Frontend Requirements

Gunakan Tabler UI untuk tampilan dashboard.

Desain yang diharapkan:

- Dark theme.
- Sidebar navigasi.
- Navbar.
- Dashboard cards.
- Camera grid.
- Camera status indicator.
- Responsive layout.
- Modal tambah/edit kamera.
- Tabel pengelolaan DVR.
- Tabel permission user.

Menu utama:

1. Dashboard
2. Live Monitoring
3. Camera Management
4. DVR/NVR Management
5. User Permissions
6. Playback
7. Settings

Gunakan JavaScript existing untuk integrasi API dan WebRTC.

Jangan mengubah keseluruhan frontend lama jika tidak diperlukan.

## 10. Network & Deployment

Deployment menggunakan satu server Debian Linux.

Komponen:

- Node.js existing application.
- MediaMTX.
- Nginx.
- SQLite.
- HTTPS.

Contoh port:

- 443 TCP: HTTPS.
- 8189 UDP: WebRTC media.
- 3000 TCP: Node.js internal.
- 8554 TCP: RTSP internal.
- 8889 TCP: MediaMTX WebRTC internal.

Port internal tidak boleh diekspos langsung ke internet.

Akses LAN dan internet harus menggunakan domain aplikasi yang sama.

Gunakan DNS internal untuk mengarahkan domain ke IP lokal server.

Konfigurasi NAT dan WebRTC ICE harus mendukung akses dari luar jaringan kantor.

Tambahkan TURN server jika koneksi UDP langsung tidak memungkinkan.

## 11. Performance Requirements

Karena jumlah kamera lebih dari 64:

- Gunakan lazy loading.
- Maksimal 16 kamera dalam satu tampilan grid.
- Gunakan pagination.
- Gunakan substream untuk grid.
- Gunakan main stream untuk fullscreen.
- Hentikan stream yang tidak sedang digunakan.
- Hindari transcoding jika tidak diperlukan.
- Gunakan H.264 untuk kompatibilitas browser.
- Hindari membuka koneksi RTSP baru untuk setiap viewer.
- Monitor CPU, RAM, bandwidth, dan jumlah active streams.

MediaMTX harus bertindak sebagai streaming gateway, bukan recording server.

## 12. Security Requirements

- Pertahankan autentikasi existing.
- Integrasikan authorization berdasarkan role dan permission.
- Enkripsi password DVR saat disimpan.
- Jangan menampilkan kredensial RTSP pada frontend.
- Jangan mengirim RTSP URL ke browser.
- Gunakan HTTPS.
- Gunakan token streaming berumur terbatas.
- Batasi akses endpoint internal MediaMTX.
- Batasi akses RTSP hanya dari server streaming.
- Terapkan validasi input pada semua API.
- Terapkan audit log untuk perubahan konfigurasi kamera dan permission.

## 13. Development Phases

### Phase 1 — Database & Backend Integration
- Analisis struktur project existing.
- Analisis database SQLite.
- Analisis middleware autentikasi dan role.
- Tambahkan migration CCTV.
- Implementasikan API kamera dan DVR.

### Phase 2 — MediaMTX Integration
- Install MediaMTX pada Debian.
- Integrasikan Hikvision.
- Integrasikan Dahua.
- Buat konfigurasi path otomatis.
- Integrasikan HTTP authentication.
- Tes satu kamera untuk masing-masing merek.

### Phase 3 — Frontend
- Integrasikan Tabler UI.
- Buat dashboard.
- Buat camera grid.
- Integrasikan WebRTC player.
- Buat camera management.
- Buat permission management.

### Phase 4 — Deployment & Optimization
- Konfigurasi Nginx.
- Konfigurasi HTTPS.
- Konfigurasi WebRTC ICE.
- Tes akses LAN.
- Tes akses internet.
- Tes 16 kamera secara bersamaan.
- Tes beberapa user bersamaan.
- Optimasi resource server.

## 14. Acceptance Criteria

Project dinyatakan berhasil apabila:

1. Aplikasi lama tetap berjalan normal.
2. Login dan role existing tidak mengalami perubahan.
3. Kamera Hikvision berhasil menampilkan live stream.
4. Kamera Dahua berhasil menampilkan live stream.
5. Kamera dapat dikelola melalui dashboard.
6. Permission kamera berjalan sesuai user.
7. User tanpa izin tidak dapat mengakses stream.
8. Dashboard dapat menampilkan minimal 16 kamera dalam satu grid.
9. Sistem mendukung lebih dari 64 kamera terdaftar.
10. Substream dan main stream dapat digunakan sesuai kebutuhan.
11. Akses LAN dan internet berhasil.
12. Stream berhenti ketika tidak lagi digunakan.
13. Kredensial RTSP tidak terlihat di browser.
14. Sistem tetap dapat menggunakan recording DVR/NVR yang sudah ada.

## 15. Instructions for AI Coding Agent

Sebelum melakukan perubahan kode:

1. Pelajari seluruh struktur project existing.
2. Identifikasi entry point Node.js.
3. Identifikasi koneksi SQLite dan pola migration.
4. Identifikasi middleware login dan authorization.
5. Identifikasi struktur tabel users dan roles.
6. Identifikasi pola routing dan frontend existing.

Setelah analisis:

- Gunakan kembali komponen existing.
- Jangan membuat sistem login baru.
- Jangan mengganti database.
- Jangan menghapus fitur existing.
- Jangan melakukan rewrite seluruh aplikasi.
- Gunakan modular architecture.
- Buat migration yang aman dan dapat di-rollback.
- Implementasikan fitur secara bertahap.
- Jangan menganggap kode contoh sebagai kode existing.
- Jangan mengasumsikan nama tabel atau properti user sebelum memeriksa project.
- Jangan mengarang konfigurasi DVR yang belum diketahui.
- Dokumentasikan semua konfigurasi environment.
- Pastikan setiap tahap dapat dijalankan dan diuji sebelum melanjutkan.

**Prioritas utama: integrasi yang aman, mempertahankan aplikasi existing, streaming stabil, dan dashboard CCTV yang ringan.**