// Poller untuk layar TV lobby (/lobby).
// - Ringkasan semua DVR dibangun dari database (sudah diperbarui auto-ping tiap 5 menit),
//   jadi TV tidak pernah memicu request ke DVR.
// - Hanya DVR yang punya kamera lobby (cameras.is_lobby = 1) yang dicek aktif tiap putaran,
//   paralel (Promise.allSettled) dengan timeout per DVR. Cek ini hanya 1 request status
//   (checkDVRStatus) dan hasilnya disimpan di memori — tidak menulis status/kamera/downtime
//   ke database, jadi data web utama tetap hanya diperbarui auto-ping.
// - Berjalan dengan setTimeout berantai: putaran berikutnya baru dijadwalkan setelah
//   putaran sekarang selesai, jadi tidak pernah tumpang-tindih.
const db = require('../database');
const { getTotalBytes } = require('./bandwidthTracker');

const DEFAULT_POLL_MS = 30_000;
const CHECK_TIMEOUT_MS = 8_000;

const state = { summary: null, updatedAt: null, lastError: null };

// DVR yang cek aktif terakhirnya gagal / menjawab offline → ditampilkan offline di lobby saja.
// Timeout bukan bukti offline (DVR lambat via WAN), jadi tidak mengubah set ini.
const forcedOffline = new Set();
// DVR yang cek aktifnya masih berjalan (mis. lewat timeout) → tidak dicek ulang dulu.
const inFlight = new Set();

let bwPrev = null; // { bytes, at }
let timer = null;
let running = false;

const VALID_IP = `d.ip_address IS NOT NULL AND d.ip_address LIKE '%.%' AND d.ip_address != '0.0.0.0'`;

/** Throughput server dashboard (Mbps) sejak pemanggilan sebelumnya. */
function sampleBandwidthMbps() {
  const now = { bytes: getTotalBytes(), at: Date.now() };
  const prev = bwPrev;
  bwPrev = now;
  if (!prev || now.at <= prev.at) return 0;
  const mbps = ((now.bytes - prev.bytes) * 8) / 1e6 / ((now.at - prev.at) / 1000);
  return Math.max(0, Math.round(mbps * 100) / 100);
}

const STATUS_RANK = { offline: 0, warning: 1, ok: 2 };

/** Ringkasan semua DVR aktif (IP valid) murni dari database + overlay forcedOffline. */
function buildSummary() {
  const rows = db.prepare(`
    SELECT d.id, d.name, d.status,
      (SELECT COUNT(*) FROM cameras c WHERE c.dvr_id = d.id AND c.is_installed = 1) AS cams_total,
      (SELECT COUNT(*) FROM cameras c WHERE c.dvr_id = d.id AND c.is_installed = 1 AND c.status = 'online') AS cams_online,
      (SELECT COUNT(*) FROM dvr_storage s WHERE s.dvr_id = d.id AND s.status NOT IN ('ok', 'notexist')) AS hdd_errors
    FROM dvr_devices d
    WHERE d.is_active = 1 AND ${VALID_IP}
  `).all();

  const hddIssues = db.prepare(`
    SELECT d.name AS dvr, s.hdd_no AS slot, s.status
    FROM dvr_storage s JOIN dvr_devices d ON d.id = s.dvr_id
    WHERE d.is_active = 1 AND ${VALID_IP} AND s.status NOT IN ('ok', 'notexist')
    ORDER BY d.name, s.hdd_no
  `).all();

  let camsOnline = 0;
  let camsTotal = 0;
  const dvrs = rows.map((r) => {
    const offline = r.status === 'offline' || forcedOffline.has(r.id);
    const camerasOnline = offline ? 0 : r.cams_online;
    camsOnline += camerasOnline;
    camsTotal += r.cams_total;
    let status = 'ok';
    if (offline) status = 'offline';
    else if (r.status !== 'online' || camerasOnline < r.cams_total || r.hdd_errors > 0) status = 'warning';
    return { id: r.id, name: r.name, status, camerasOnline, camerasTotal: r.cams_total };
  });
  dvrs.sort((a, b) => STATUS_RANK[a.status] - STATUS_RANK[b.status] || a.name.localeCompare(b.name));

  let status = 'ok';
  if (dvrs.some((d) => d.status === 'offline') || hddIssues.length > 0) status = 'critical';
  else if (camsOnline < camsTotal || dvrs.some((d) => d.status !== 'ok')) status = 'warning';

  return {
    status,
    cameras: { online: camsOnline, total: camsTotal },
    dvrs,
    hddIssues,
    bandwidthMbps: 0,
    updatedAt: new Date().toISOString(),
    lastError: null,
  };
}

function withTimeout(promise, ms) {
  let t;
  const timeout = new Promise((_, reject) => {
    t = setTimeout(() => reject(new Error(`timeout ${ms} ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(t));
}

/** Cek aktif DVR yang punya kamera lobby. Tidak pernah melempar. */
async function checkLobbyDvrs(check, timeoutMs) {
  const dvrs = db.prepare(`
    SELECT d.* FROM dvr_devices d
    WHERE d.is_active = 1 AND EXISTS (SELECT 1 FROM cameras c WHERE c.dvr_id = d.id AND c.is_lobby = 1 AND c.is_installed = 1)
  `).all();

  // DVR yang tidak lagi punya kamera lobby kembali memakai status DB.
  const lobbyIds = new Set(dvrs.map((d) => d.id));
  for (const id of forcedOffline) if (!lobbyIds.has(id)) forcedOffline.delete(id);

  await Promise.allSettled(dvrs.filter((d) => !inFlight.has(d.id)).map(async (dvr) => {
    inFlight.add(dvr.id);
    const p = Promise.resolve().then(() => check(dvr));
    // Hasil dipakai saat cek benar-benar selesai (bisa setelah timeout putaran ini).
    p.then(
      (r) => {
        inFlight.delete(dvr.id);
        if (r && r.online) forcedOffline.delete(dvr.id);
        else forcedOffline.add(dvr.id);
      },
      () => { inFlight.delete(dvr.id); forcedOffline.add(dvr.id); },
    );
    try {
      await withTimeout(p, timeoutMs);
    } catch {
      // Timeout / error sudah ditangani di atas; jangan gagalkan putaran.
    }
  }));
}

/** Satu putaran poller. Tidak pernah melempar; kegagalan dicatat di lastError. */
async function pollOnce({ check = defaultCheck, timeoutMs = CHECK_TIMEOUT_MS } = {}) {
  try {
    await checkLobbyDvrs(check, timeoutMs);
    const summary = buildSummary();
    summary.bandwidthMbps = sampleBandwidthMbps();
    state.summary = summary;
    state.updatedAt = summary.updatedAt;
    state.lastError = null;
  } catch (err) {
    state.lastError = err.message || String(err);
    console.error('[Lobby] Gagal memperbarui ringkasan:', state.lastError);
  }
}

function defaultCheck(dvr) {
  // require di sini supaya modul ini bisa di-load tanpa ikut memuat route DVR.
  return require('../routes/dvr').checkDVRStatus(dvr);
}

function getLobbyState() {
  return state;
}

/** Mulai poller. Tidak jalan (return false) bila LOBBY_TOKEN dan LOBBY_ALLOWED_IPS kosong — fitur lobby nonaktif. */
function startLobbyPoller({ pollMs = Number(process.env.LOBBY_POLL_MS) || DEFAULT_POLL_MS, check } = {}) {
  if (!process.env.LOBBY_TOKEN && !(process.env.LOBBY_ALLOWED_IPS || '').trim()) return false;
  if (running) return true;
  running = true;
  const loop = async () => {
    await pollOnce({ check });
    if (!running) return;
    timer = setTimeout(loop, pollMs);
    if (timer.unref) timer.unref();
  };
  loop();
  return true;
}

function stopLobbyPoller() {
  running = false;
  if (timer) clearTimeout(timer);
  timer = null;
}

module.exports = { buildSummary, pollOnce, getLobbyState, startLobbyPoller, stopLobbyPoller };
