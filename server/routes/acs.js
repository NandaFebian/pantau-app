// Pemantauan perangkat Hikvision Access Control (face/card terminal) lewat ISAPI.
// Hanya superadmin: data berisi nama karyawan, nomor kartu, dan riwayat keluar-masuk.
// Konfigurasi di .env: ACS_HOST, ACS_PORT, ACS_USER, ACS_PASS, ACS_TZ.
const express = require('express');
const crypto = require('crypto');
const { authenticateToken, requireRole } = require('../middleware/auth');
const { isapiRequest } = require('./dvr');

const router = express.Router();
router.use(authenticateToken, requireRole('superadmin'));

function device() {
  return {
    ip_address: process.env.ACS_HOST || '',
    port: parseInt(process.env.ACS_PORT, 10) || 80,
    username: process.env.ACS_USER || '',
    password: process.env.ACS_PASS || '',
  };
}
// Zona waktu yang dikirim ke perangkat saat mencari event (default WITA).
const TZ = () => process.env.ACS_TZ || '+08:00';

function requireConfig(req, res, next) {
  const d = device();
  if (!d.ip_address || !d.username) {
    return res.status(503).json({ error: 'Access control belum dikonfigurasi: isi ACS_HOST, ACS_USER, ACS_PASS di .env server lalu restart' });
  }
  next();
}
router.use(requireConfig);

function deviceError(err) {
  const status = err.response?.status;
  if (status === 401 || status === 403) return `Login ke perangkat ditolak (${status}). Cek ACS_USER/ACS_PASS.`;
  if (status === 404 || status === 501) return `Perangkat tidak mendukung data ini (${status}).`;
  if (err.code === 'ECONNABORTED' || /timeout/i.test(err.message)) return 'Perangkat tidak merespons (timeout).';
  if (err.code) return `Tidak bisa terhubung ke perangkat (${err.code}).`;
  return err.message;
}

const parseJson = (raw) => (typeof raw === 'string' ? JSON.parse(raw) : raw);

async function getJson(path) {
  return parseJson(await isapiRequest(device(), path, 10000, 'GET'));
}
async function postJson(path, body) {
  return parseJson(await isapiRequest(device(), path, 15000, 'POST', JSON.stringify(body)));
}

// XML ISAPI -> objek datar { tag: nilai }. Tag kembar diberi akhiran #2, #3, ...
function xmlToFlat(xml) {
  const out = {};
  const re = /<([A-Za-z][\w.-]*)(?:\s[^>]*)?>([^<]*)<\/\1>/g;
  let m;
  while ((m = re.exec(String(xml))) !== null) {
    let key = m[1];
    for (let i = 2; key in out; i++) key = `${m[1]}#${i}`;
    out[key] = m[2].trim();
  }
  return out;
}
async function getXml(path) {
  return xmlToFlat(await isapiRequest(device(), path, 10000, 'GET'));
}

// GET /api/acs/overview — semua data status/konfigurasi yang bisa dibaca. Tiap bagian berdiri
// sendiri: bagian yang tidak didukung firmware tampil sebagai error tanpa menggagalkan yang lain.
const SECTIONS = [
  { key: 'deviceInfo', title: 'Informasi perangkat', load: () => getXml('/ISAPI/System/deviceInfo') },
  { key: 'time', title: 'Waktu perangkat', load: () => getXml('/ISAPI/System/time') },
  { key: 'workStatus', title: 'Status pintu & perangkat', load: () => getJson('/ISAPI/AccessControl/AcsWorkStatus?format=json') },
  { key: 'userCount', title: 'Jumlah pengguna', load: () => getJson('/ISAPI/AccessControl/UserInfo/Count?format=json') },
  { key: 'cardCount', title: 'Jumlah kartu', load: () => getJson('/ISAPI/AccessControl/CardInfo/Count?format=json') },
  { key: 'faceCount', title: 'Jumlah data wajah', load: () => getJson('/ISAPI/Intelligent/FDLib/Count?format=json') },
  { key: 'acsCfg', title: 'Konfigurasi access control', load: () => getJson('/ISAPI/AccessControl/AcsCfg?format=json') },
  { key: 'door', title: 'Parameter pintu 1', load: () => getJson('/ISAPI/AccessControl/Door/param/1?format=json') },
  { key: 'network', title: 'Jaringan', load: () => getXml('/ISAPI/System/Network/interfaces') },
  { key: 'storage', title: 'Penyimpanan', load: () => getXml('/ISAPI/ContentMgmt/Storage') },
  { key: 'capabilities', title: 'Kemampuan access control', load: () => getJson('/ISAPI/AccessControl/capabilities?format=json') },
];

router.get('/overview', async (req, res) => {
  const d = device();
  const sections = await Promise.all(
    SECTIONS.map(async (s) => {
      try {
        return { key: s.key, title: s.title, data: await s.load(), error: null };
      } catch (err) {
        return { key: s.key, title: s.title, data: null, error: deviceError(err) };
      }
    }),
  );
  res.json({ host: `${d.ip_address}:${d.port}`, checked_at: new Date().toISOString(), sections });
});

const clampInt = (v, def, min, max) => Math.min(max, Math.max(min, parseInt(v, 10) || def));
const dateOk = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '');

// GET /api/acs/events?from=YYYY-MM-DD&to=YYYY-MM-DD&page=0&size=30 — riwayat event, terbaru dulu.
// Perangkat mengembalikan event dari yang terlama, jadi total dihitung dulu lalu diambil dari ujung.
router.get('/events', async (req, res) => {
  const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
  const from = dateOk(req.query.from) ? req.query.from : today;
  const to = dateOk(req.query.to) ? req.query.to : from;
  const size = clampInt(req.query.size, 30, 1, 30); // banyak firmware membatasi maxResults 30
  const page = clampInt(req.query.page, 0, 0, 100000);

  const cond = (position, maxResults) => ({
    AcsEventCond: {
      searchID: crypto.randomUUID(),
      searchResultPosition: position,
      maxResults,
      major: 0,
      minor: 0,
      startTime: `${from}T00:00:00${TZ()}`,
      endTime: `${to}T23:59:59${TZ()}`,
    },
  });

  try {
    const head = await postJson('/ISAPI/AccessControl/AcsEvent?format=json', cond(0, 1));
    const total = head?.AcsEvent?.totalMatches || 0;
    const start = Math.max(0, total - (page + 1) * size);
    const count = Math.max(0, Math.min(size, total - page * size));
    let events = [];
    if (count > 0) {
      const r = await postJson('/ISAPI/AccessControl/AcsEvent?format=json', cond(start, count));
      events = (r?.AcsEvent?.InfoList || []).sort((a, b) => String(b.time).localeCompare(String(a.time)));
    }
    res.json({ from, to, total, page, size, events });
  } catch (err) {
    res.status(502).json({ error: deviceError(err) });
  }
});

// Pencarian berhalaman untuk UserInfo / CardInfo.
async function searchList(res, path, condKey, resultKey, listKey, req) {
  const size = clampInt(req.query.size, 30, 1, 30);
  const page = clampInt(req.query.page, 0, 0, 100000);
  try {
    const r = await postJson(path, {
      [condKey]: { searchID: crypto.randomUUID(), searchResultPosition: page * size, maxResults: size },
    });
    const block = r?.[resultKey] || {};
    res.json({ total: block.totalMatches || 0, page, size, items: block[listKey] || [] });
  } catch (err) {
    res.status(502).json({ error: deviceError(err) });
  }
}

// GET /api/acs/users?page=0 — daftar pengguna terdaftar di perangkat
router.get('/users', (req, res) =>
  searchList(res, '/ISAPI/AccessControl/UserInfo/Search?format=json', 'UserInfoSearchCond', 'UserInfoSearch', 'UserInfo', req),
);

// GET /api/acs/cards?page=0 — daftar kartu terdaftar di perangkat
router.get('/cards', (req, res) =>
  searchList(res, '/ISAPI/AccessControl/CardInfo/Search?format=json', 'CardInfoSearchCond', 'CardInfoSearch', 'CardInfo', req),
);

module.exports = router;
