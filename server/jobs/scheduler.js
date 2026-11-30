// Job terjadwal: auto-ping DVR, sinkronisasi waktu, retry antrian NTP, pembersihan thumbnail, dan perawatan database.
// Setiap job punya penjaga "sedang berjalan" supaya tidak menumpuk kalau
// eksekusi sebelumnya belum selesai (misal banyak DVR lambat / timeout).

const cron = require('node-cron');
const dvrRoutes = require('../routes/dvr');
const { cleanupThumbnails, formatResult } = require('./thumbnailCleanup');
const { runDbMaintenance } = require('./dbMaintenance');

const ts = () => new Date().toLocaleString('id-ID');

/** Bungkus job async dengan guard anti-tumpang-tindih + logging durasi. */
function guarded(name, fn, { quiet = false } = {}) {
  let running = false;
  const run = async () => {
    if (running) {
      if (!quiet) console.log(`[${name}] Lewati jadwal — proses sebelumnya masih berjalan.`);
      return;
    }
    running = true;
    const start = Date.now();
    try {
      const msg = await fn();
      if (msg) console.log(`[${name}] ${msg} (${((Date.now() - start) / 1000).toFixed(1)} dtk)`);
    } catch (err) {
      console.error(`[${name}] Gagal:`, err.message);
    } finally {
      running = false;
    }
  };
  return run;
}

function startScheduler() {
  // Cek semua DVR tiap 5 menit. syncTime=false: jam ditangani job khusus di bawah.
  const autoPing = guarded('Auto-Ping', async () => {
    console.log(`[Auto-Ping] Mulai cek semua DVR... (${ts()})`);
    const r = await dvrRoutes.pingAllDevices(false);
    return `Selesai: ${r.total} DVR dicek`;
  });

  // Sinkronkan jam DVR online tiap 10 menit.
  const syncTime = guarded('Sync-Time', async () => {
    console.log(`[Sync-Time] Mulai sinkronisasi waktu semua DVR... (${ts()})`);
    const r = await dvrRoutes.syncTimeAllDevices();
    return `Selesai: ${r.success}/${r.total} DVR disinkronkan (${r.failed} gagal, ${r.skipped} offline)`;
  });

  // Coba ulang push NTP ke DVR offline tiap 1 menit.
  const ntpRetry = guarded(
    'NTP-Retry',
    async () => {
      const r = await dvrRoutes.processNtpRetryQueue();
      return r.processed > 0 ? `Diproses: ${r.processed} (berhasil: ${r.succeeded}, gagal/tunda: ${r.failed})` : null;
    },
    { quiet: true },
  );

  // Bersihkan thumbnail yatim/kedaluwarsa & sisa file temp FFmpeg tiap jam (menit ke-17,
  // supaya tidak bentrok dengan auto-ping). Pembersihan pertama 1 menit setelah start.
  const thumbCleanup = guarded('Thumb-Cleanup', async () => formatResult(cleanupThumbnails()), { quiet: true });

  cron.schedule('*/5 * * * *', autoPing);
  cron.schedule('*/10 * * * *', syncTime);
  cron.schedule('* * * * *', ntpRetry);
  // Retensi log + backup database setiap hari pukul 02:30.
  const dbMaintenance = guarded('DB-Maintenance', runDbMaintenance);

  cron.schedule('17 * * * *', thumbCleanup);
  cron.schedule('30 2 * * *', dbMaintenance);
  setTimeout(thumbCleanup, 60_000);

  // Ping awal 3 detik setelah start supaya data langsung fresh (termasuk sync waktu).
  setTimeout(
    guarded('Auto-Ping', async () => {
      console.log('[Auto-Ping] Menjalankan pengecekan awal saat startup...');
      const r = await dvrRoutes.pingAllDevices();
      return `Pengecekan awal selesai: ${r.total} DVR dicek`;
    }),
    3000,
  );
}

module.exports = { startScheduler };
