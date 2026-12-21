// Entry point: jalankan HTTP server + job terjadwal.
//   app.js             → konfigurasi Express (middleware, API, frontend)
//   jobs/scheduler.js  → auto-ping, sync waktu, retry NTP
//   lib/lobbyPoller.js → cache ringkasan untuk layar TV lobby (/lobby)
//   web/               → source frontend React (build ke web/dist)

require('./server/env'); // muat .env sebelum modul lain membaca process.env
const { createApp } = require('./server/app');
const { startScheduler } = require('./server/jobs/scheduler');
const { startLobbyPoller } = require('./server/lib/lobbyPoller');
const { attachLiveWs } = require('./server/lib/go2rtcProxy');

const PORT = process.env.PORT || 3002;

let app;
try {
  app = createApp();
} catch (err) {
  console.error(`❌ ${err.message}`);
  process.exit(1);
}

const server = app.listen(PORT, () => {
  console.log('==============================================');
  console.log(`  DVR Dashboard berjalan di port ${PORT}`);
  console.log(`  Buka: http://localhost:${PORT}`);
  console.log('  Auto-ping: tiap 5 menit · Sync waktu: tiap 10 menit');
  console.log('==============================================');
});

attachLiveWs(server); // WebSocket /api/live/ws → go2rtc (Live View MSE)

startScheduler();
startLobbyPoller();
