const express = require('express');
const axios = require('axios');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const http = require('http');
const net = require('net');
const { execFile } = require('child_process');
const os = require('os');
const { Cam } = require('onvif');
const db = require('../database');
const { authenticateToken, requireRole, requirePermission } = require('../middleware/auth');
const { getUserScope, isLocationInScope, dvrScopeFilter, canAccessDvr } = require('../lib/scope');
const dvrTimeSync = require('../lib/dvrTimeSync');

// Password DVR tidak boleh keluar ke client — form edit mengirim password kosong = pakai yang lama.
function publicDvr(row) {
  if (!row) return row;
  const { password, ...rest } = row;
  return rest;
}

// Kode error jaringan yang berarti host sama sekali tidak menjawab.
// ECONNREFUSED tidak termasuk: host hidup, hanya port-nya tertutup.
const UNREACHABLE_CODES = new Set(['ECONNABORTED', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'EHOSTDOWN', 'ENOTFOUND', 'EAI_AGAIN']);

// Ubah error axios/ONVIF jadi alasan singkat untuk ditampilkan di dashboard.
// unreachable = host tidak menjawab -> protokol lain juga pasti gagal, tidak perlu dicoba.
function describeDvrError(err, protocol) {
  const tag = protocol.toUpperCase();
  const status = err.response?.status;
  if (status === 401 || status === 403) return { error: `${tag}: login ditolak (${status}) — cek username/password`, unreachable: false };
  if (status === 404) return { error: `${tag}: endpoint tidak ada (404) — DVR mungkin tidak mendukung ${tag}`, unreachable: false };
  if (status) return { error: `${tag}: DVR membalas HTTP ${status}`, unreachable: false };
  const code = err.code || '';
  if (UNREACHABLE_CODES.has(code) || /timeout|timed out/i.test(err.message || '')) {
    return { error: `${tag}: tidak ada respons (${code || 'timeout'}) — cek jaringan/IP`, unreachable: true };
  }
  if (code === 'ECONNREFUSED') return { error: `${tag}: port ditolak (ECONNREFUSED) — cek port DVR`, unreachable: false };
  return { error: `${tag}: ${err.message || 'gagal'}`, unreachable: false };
}

const dvrHttpAgent = new http.Agent({ keepAlive: false, maxSockets: 100 });

// =============================================
//  FFMPEG RTSP SNAPSHOT FALLBACK
// =============================================
// Cache status FFmpeg agar tidak perlu cek berkali-kali
let _ffmpegAvailable = null;

/**
 * Cek apakah FFmpeg terinstall di sistem.
 * Hasilnya di-cache setelah pengecekan pertama.
 */
async function isFfmpegAvailable() {
  if (_ffmpegAvailable !== null) return _ffmpegAvailable;
  return new Promise((resolve) => {
    execFile('ffmpeg', ['-version'], { timeout: 5000 }, (err) => {
      _ffmpegAvailable = !err;
      if (_ffmpegAvailable) {
        console.log('[FFmpeg] FFmpeg terdeteksi, RTSP snapshot fallback aktif');
      } else {
        console.log('[FFmpeg] FFmpeg tidak ditemukan, RTSP snapshot fallback dinonaktifkan');
      }
      resolve(_ffmpegAvailable);
    });
  });
}

/**
 * Bangun daftar RTSP URL kandidat berdasarkan protocol/brand DVR.
 * Hikvision: rtsp://user:pass@ip:port/Streaming/Channels/{ch}02
 * Dahua:     rtsp://user:pass@ip:port/cam/realmonitor?channel={ch}&subtype=1
 */
function buildRtspUrls(dvr, channelNo) {
  const user = encodeURIComponent(dvr.username || 'admin');
  const pass = encodeURIComponent(dvr.password || '');
  const ip = dvr.ip_address;
  const rtspPort = dvr.rtsp_port || 554;
  const ch = parseInt(channelNo);

  const hikvisionUrls = [
    `rtsp://${user}:${pass}@${ip}:${rtspPort}/Streaming/Channels/${ch}02`,       // substream (ringan)
    `rtsp://${user}:${pass}@${ip}:${rtspPort}/Streaming/Channels/${ch}01`,       // mainstream
    `rtsp://${user}:${pass}@${ip}:${rtspPort}/Streaming/Channels/${ch + 100}02`, // NVR IP cam substream
  ];

  const dahuaUrls = [
    `rtsp://${user}:${pass}@${ip}:${rtspPort}/cam/realmonitor?channel=${ch}&subtype=1`, // substream
    `rtsp://${user}:${pass}@${ip}:${rtspPort}/cam/realmonitor?channel=${ch}&subtype=0`, // mainstream
  ];

  // Generic ONVIF-style URLs (beberapa merek OEM)
  const genericUrls = [
    `rtsp://${user}:${pass}@${ip}:${rtspPort}/stream${ch}`,
    `rtsp://${user}:${pass}@${ip}:${rtspPort}/ch${ch}/sub`,
    `rtsp://${user}:${pass}@${ip}:${rtspPort}/ch${ch}/main`,
  ];

  // Urutan percobaan berdasarkan protocol
  if (dvr.protocol === 'isapi') {
    return [...hikvisionUrls, ...dahuaUrls];
  } else if (dvr.protocol === 'psia') {
    return [...hikvisionUrls, ...dahuaUrls, ...genericUrls];
  } else if (dvr.protocol === 'onvif') {
    return [...dahuaUrls, ...hikvisionUrls, ...genericUrls];
  }
  // auto — coba Hikvision dulu (paling umum), lalu Dahua, lalu generic
  return [...hikvisionUrls, ...dahuaUrls, ...genericUrls];
}

/**
 * Ambil 1 frame dari RTSP stream menggunakan FFmpeg.
 * Menulis ke temp file lalu baca sebagai buffer.
 * @returns {{ success: boolean, data?: Buffer, contentType?: string, error?: string, method?: string }}
 */
async function ffmpegRtspSnapshot(dvr, channelNo, timeoutMs = 10000) {
  const available = await isFfmpegAvailable();
  if (!available) {
    return { success: false, error: 'FFmpeg tidak terinstall' };
  }

  const urls = buildRtspUrls(dvr, channelNo);
  const tmpDir = os.tmpdir();

  for (const rtspUrl of urls) {
    // Buat nama file unik per percobaan
    const tmpFile = path.join(tmpDir, `dvr_snap_${dvr.id}_ch${channelNo}_${Date.now()}.jpg`);

    try {
      const result = await new Promise((resolve, reject) => {
        const args = [
          '-rtsp_transport', 'tcp',       // TCP lebih stabil dari UDP untuk snapshot
          '-y',                            // Overwrite output
          '-timeout', '5000000',           // RTSP timeout 5 detik (dalam microseconds)
          '-i', rtspUrl,                   // Input RTSP stream
          '-vframes', '1',                 // Ambil 1 frame saja
          '-q:v', '2',                     // Kualitas JPEG (2 = tinggi)
          '-f', 'image2',                  // Format output
          tmpFile                          // Output file
        ];

        const proc = execFile('ffmpeg', args, {
          timeout: timeoutMs,
          maxBuffer: 10 * 1024 * 1024, // 10MB max
          windowsHide: true,
        }, (err, stdout, stderr) => {
          if (err) {
            // Bersihkan file temp jika gagal
            try { fs.unlinkSync(tmpFile); } catch (_) { }
            return reject(err);
          }
          resolve(tmpFile);
        });
      });

      // Baca file hasil snapshot
      if (fs.existsSync(result)) {
        const buffer = fs.readFileSync(result);
        // Hapus file temp
        try { fs.unlinkSync(result); } catch (_) { }

        // Validasi bahwa file adalah JPEG yang valid (minimal > 200 bytes)
        if (buffer && buffer.length > 200) {
          const isJpeg = buffer[0] === 0xFF && buffer[1] === 0xD8;
          if (isJpeg) {
            // Buat versi URL tanpa password untuk logging
            const safeUrl = rtspUrl.replace(/\/\/[^@]+@/, '//***:***@');
            console.log(`[FFmpeg] Snapshot berhasil: DVR ${dvr.id} CH${channelNo} via ${safeUrl}`);
            return { success: true, data: buffer, contentType: 'image/jpeg', method: 'ffmpeg-rtsp' };
          }
        }
        // File terlalu kecil atau bukan JPEG — coba URL berikutnya
      }
    } catch (e) {
      // Timeout atau FFmpeg error — coba URL berikutnya
      continue;
    }
  }

  return { success: false, error: 'FFmpeg RTSP gagal untuk semua URL kandidat' };
}

const router = express.Router();

// RBAC per region/area/lokasi: setiap route dengan :id (= id DVR) hanya boleh diakses
// bila DVR tersebut ada dalam scope user. Berlaku untuk semua handler /:id/... di file ini.
// Express 4 menjalankan `router.param` SEBELUM middleware route (authenticateToken), jadi
// autentikasi dilakukan di sini dulu. Semua route :id memang wajib login.
router.param('id', (req, res, next, id) => {
  authenticateToken(req, res, () => {
    if (!canAccessDvr(req.user.id, parseInt(id, 10))) {
      return res.status(404).json({ error: 'DVR tidak ditemukan' });
    }
    next();
  });
});

const { THUMBNAIL_DIR } = require('../lib/paths');
if (!fs.existsSync(THUMBNAIL_DIR)) {
  try {
    fs.mkdirSync(THUMBNAIL_DIR, { recursive: true });
  } catch (err) {
    console.error('Gagal membuat direktori thumbnails:', err.message);
  }
}

// =============================================
//  HELPER REQUEST UNIVERSAL: Basic Auth -> fallback Digest Auth
// =============================================
// Beberapa DVR (terutama merek turunan/OEM seperti Infinity) mewajibkan
// Digest Authentication, bukan Basic Auth biasa. Implementasi manual ini
// meniru persis alur curl --digest: request pertama dapat 401 + challenge,
// lalu hitung response digest dan request ulang dengan header Authorization.

function parseDigestChallenge(wwwAuthHeader) {
  const challenge = {};
  const regex = /(\w+)=("([^"]*)"|[^,]*)/g;
  let match;
  while ((match = regex.exec(wwwAuthHeader)) !== null) {
    challenge[match[1]] = match[3] !== undefined ? match[3] : match[2];
  }
  return challenge;
}

function buildDigestHeader(username, password, method, uri, challenge) {
  const nc = '00000001';
  const cnonce = crypto.randomBytes(16).toString('hex');
  const ha1 = crypto.createHash('md5').update(`${username}:${challenge.realm}:${password}`).digest('hex');
  const ha2 = crypto.createHash('md5').update(`${method}:${uri}`).digest('hex');

  let response;
  let qopPart = '';
  if (challenge.qop) {
    response = crypto.createHash('md5').update(`${ha1}:${challenge.nonce}:${nc}:${cnonce}:${challenge.qop}:${ha2}`).digest('hex');
    qopPart = `, qop=${challenge.qop}, nc=${nc}, cnonce="${cnonce}"`;
  } else {
    response = crypto.createHash('md5').update(`${ha1}:${challenge.nonce}:${ha2}`).digest('hex');
  }

  let header = `Digest username="${username}", realm="${challenge.realm}", nonce="${challenge.nonce}", uri="${uri}", response="${response}"${qopPart}`;
  if (challenge.opaque) header += `, opaque="${challenge.opaque}"`;
  if (challenge.algorithm) header += `, algorithm=${challenge.algorithm}`;
  return header;
}

async function isapiRequest(dvr, path, timeoutMs = 8000, method = 'GET', body = null) {
  const url = `http://${dvr.ip_address}:${dvr.port}${path}`;
  const axiosBaseConfig = {
    method,
    url,
    timeout: timeoutMs,
    insecureHTTPParser: true,
    headers: { 'Accept': 'application/xml', ...(body ? { 'Content-Type': 'application/xml' } : {}) },
    responseType: 'text',
    data: body || undefined
  };

  // 1. Coba Basic Auth dulu (lebih cepat, DVR Hikvision asli umumnya support ini)
  try {
    const response = await axios({
      ...axiosBaseConfig,
      auth: { username: dvr.username, password: dvr.password },
      validateStatus: (s) => s >= 200 && s < 300 // selain 2xx dianggap gagal -> masuk catch
    });
    return response.data;
  } catch (err) {
    const status = err.response?.status;
    if (status !== 401 && status !== 403) throw err; // gagal beneran (network/timeout/dll)
  }

  // 2. Basic ditolak -> ambil WWW-Authenticate header dulu via request tanpa auth
  const challengeResponse = await axios({
    method: 'GET', // request challenge selalu pakai GET, lebih ringan & cukup untuk dapat header-nya
    url,
    timeout: timeoutMs,
    insecureHTTPParser: true,
    validateStatus: () => true // jangan throw, kita memang ekspektasi 401 di sini
  });

  const wwwAuth = challengeResponse.headers['www-authenticate'];
  if (!wwwAuth || !wwwAuth.toLowerCase().includes('digest')) {
    throw new Error(`DVR tidak memberikan digest challenge yang valid (status: ${challengeResponse.status})`);
  }

  const challenge = parseDigestChallenge(wwwAuth);
  const digestHeader = buildDigestHeader(dvr.username, dvr.password, method, path, challenge);

  const finalResponse = await axios({
    ...axiosBaseConfig,
    headers: { ...axiosBaseConfig.headers, 'Authorization': digestHeader }
  });

  return finalResponse.data;
}

// =============================================
//  PROTOKOL: HIKVISION ISAPI
// =============================================

// Helper: cek status DVR via Hikvision ISAPI + ambil model/serial number
async function checkDVRStatusISAPI(dvr) {
  try {
    const xml = await isapiRequest(dvr, '/ISAPI/System/deviceInfo', 8000);
    const deviceInfo = {
      model: extractXmlValue(xml, 'model'),
      serial_number: extractXmlValue(xml, 'serialNumber'),
      firmware_version: extractXmlValue(xml, 'firmwareVersion')
    };
    return { online: true, info: deviceInfo };
  } catch (err) {
    return { online: false, ...describeDvrError(err, 'isapi') };
  }
}

// =============================================
//  PROTOKOL: PSIA (Infinity seri lama, Hikvision DVR pre-2014)
//  Pakai Basic Auth, path /PSIA/... bukan /ISAPI/...
// =============================================

async function psiaRequest(dvr, path, timeoutMs = 8000) {
  const url = `http://${dvr.ip_address}:${dvr.port}${path}`;
  const response = await axios.get(url, {
    auth: { username: dvr.username, password: dvr.password },
    timeout: timeoutMs,
    insecureHTTPParser: true,
    headers: { 'Accept': 'application/xml' },
    responseType: 'text'
  });
  return response.data;
}

// Helper: fallback ambil snapshot langsung via TCP socket mentah
// Sangat berguna untuk DVR lawas/OEM yang mengirim HTTP header non-standar (misal tanpa \r)
function rawTcpImageRequest(dvr, path, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: dvr.ip_address, port: dvr.port || 80 }, () => {
      const auth = Buffer.from(`${dvr.username}:${dvr.password}`).toString('base64');
      const req = `GET ${path} HTTP/1.0\r\nHost: ${dvr.ip_address}\r\nAuthorization: Basic ${auth}\r\nConnection: close\r\n\r\n`;
      socket.write(req);
    });
    socket.setTimeout(timeoutMs);
    let chunks = [];
    socket.on('data', chunk => chunks.push(chunk));
    socket.on('end', () => {
      const buf = Buffer.concat(chunks);
      let idx = buf.indexOf(Buffer.from('\r\n\r\n'));
      let offset = 4;
      if (idx === -1) {
        idx = buf.indexOf(Buffer.from('\n\n'));
        offset = 2;
      }
      if (idx !== -1) {
        const body = buf.slice(idx + offset);
        if (body.length > 200 && ((body[0] === 0xFF && body[1] === 0xD8) || (body[0] === 0x89 && body[1] === 0x50))) {
          return resolve(body);
        }
      }
      reject(new Error('Invalid image buffer from raw TCP'));
    });
    socket.on('timeout', () => { socket.destroy(); reject(new Error('Raw TCP timeout')); });
    socket.on('error', err => reject(err));
  });
}

// Helper: ambil snapshot gambar via Hikvision ISAPI (binary Buffer, support Digest Auth)
async function isapiImageRequest(dvr, path, timeoutMs = 5000) {
  const url = `http://${dvr.ip_address}:${dvr.port}${path}`;
  const axiosBaseConfig = {
    method: 'GET',
    url,
    timeout: timeoutMs,
    insecureHTTPParser: true,
    headers: { 'Accept': 'image/jpeg,image/*,*/*' },
    responseType: 'arraybuffer'
  };

  // 1. Coba Basic Auth dulu
  try {
    const response = await axios({
      ...axiosBaseConfig,
      auth: { username: dvr.username, password: dvr.password },
      validateStatus: (s) => s >= 200 && s < 300
    });
    return Buffer.from(response.data);
  } catch (err) {
    const status = err.response?.status;
    if (status !== 401 && status !== 403) {
      // Jika error karena parsing HTTP parser, coba raw TCP fallback
      try {
        return await rawTcpImageRequest(dvr, path, timeoutMs);
      } catch (tcpErr) {
        throw err;
      }
    }
  }

  // 2. Digest Auth fallback
  try {
    const challengeResponse = await axios({
      method: 'GET',
      url,
      timeout: timeoutMs,
      insecureHTTPParser: true,
      validateStatus: () => true
    });

    const wwwAuth = challengeResponse.headers['www-authenticate'];
    if (!wwwAuth || !wwwAuth.toLowerCase().includes('digest')) {
      throw new Error(`DVR tidak memberikan challenge digest yang valid (status: ${challengeResponse.status})`);
    }

    const challenge = parseDigestChallenge(wwwAuth);
    const digestHeader = buildDigestHeader(dvr.username, dvr.password, 'GET', path, challenge);

    const finalResponse = await axios({
      ...axiosBaseConfig,
      headers: { ...axiosBaseConfig.headers, 'Authorization': digestHeader }
    });

    if (finalResponse.status >= 200 && finalResponse.status < 300) {
      return Buffer.from(finalResponse.data);
    }
  } catch (digestErr) {
    // Coba raw TCP fallback sebagai opsi terakhir
    try {
      return await rawTcpImageRequest(dvr, path, timeoutMs);
    } catch (_) { }
    throw digestErr;
  }

  throw new Error('Gagal mengambil snapshot');
}

// Helper: ambil snapshot gambar via PSIA (binary Buffer)
async function psiaImageRequest(dvr, path, timeoutMs = 5000) {
  const url = `http://${dvr.ip_address}:${dvr.port}${path}`;
  try {
    const response = await axios.get(url, {
      auth: { username: dvr.username, password: dvr.password },
      timeout: timeoutMs,
      insecureHTTPParser: true,
      headers: { 'Accept': 'image/jpeg,image/*,*/*' },
      responseType: 'arraybuffer',
      validateStatus: (s) => s >= 200 && s < 300
    });
    return Buffer.from(response.data);
  } catch (err) {
    const status = err.response?.status;
    if (status !== 401 && status !== 403) {
      // Parser error atau non-auth error -> coba raw TCP
      try {
        return await rawTcpImageRequest(dvr, path, timeoutMs);
      } catch (tcpErr) {
        throw err;
      }
    }

    // 401/403 -> coba Digest Auth fallback
    try {
      const challengeResponse = await axios({
        method: 'GET',
        url,
        timeout: timeoutMs,
        insecureHTTPParser: true,
        validateStatus: () => true
      });
      const wwwAuth = challengeResponse.headers['www-authenticate'];
      if (wwwAuth && wwwAuth.toLowerCase().includes('digest')) {
        const challenge = parseDigestChallenge(wwwAuth);
        const digestHeader = buildDigestHeader(dvr.username, dvr.password, 'GET', path, challenge);
        const finalResponse = await axios.get(url, {
          timeout: timeoutMs,
          insecureHTTPParser: true,
          headers: { 'Accept': 'image/jpeg,image/*,*/*', 'Authorization': digestHeader },
          responseType: 'arraybuffer',
          validateStatus: (s) => s >= 200 && s < 300
        });
        return Buffer.from(finalResponse.data);
      }
    } catch (e) { }

    // Fallback terakhir: raw TCP
    return await rawTcpImageRequest(dvr, path, timeoutMs);
  }
}

async function checkDVRStatusPSIA(dvr) {
  try {
    const xml = await psiaRequest(dvr, '/PSIA/System/deviceInfo', 8000);
    const deviceInfo = {
      model: extractXmlValue(xml, 'model'),
      serial_number: extractXmlValue(xml, 'serialNumber'),
      firmware_version: extractXmlValue(xml, 'firmwareVersion')
    };
    return { online: true, info: deviceInfo };
  } catch (err) {
    return { online: false, ...describeDvrError(err, 'psia') };
  }
}

async function checkChannelsStatusPSIA(dvr) {
  try {
    const xml = await psiaRequest(dvr, '/PSIA/System/Video/inputs/channels', 8000);
    const channelBlocks = xml.match(/<VideoInputChannel[\s\S]*?<\/VideoInputChannel>/g) || [];

    const channels = channelBlocks.map((block, idx) => {
      const id = extractXmlValue(block, 'id') || String(idx + 1);
      const name = extractXmlValue(block, 'name') || `Camera ${String(idx + 1).padStart(2, '0')}`;
      return { channel_no: parseInt(id), name, online: true };
    });

    return { success: true, channels };
  } catch (err) {
    return { success: false, error: err.message, channels: [] };
  }
}

// Helper: konek ke device ONVIF, dibungkus jadi Promise
function connectOnvif(dvr) {
  return new Promise((resolve, reject) => {
    const cam = new Cam({
      hostname: dvr.ip_address,
      port: dvr.onvif_port || 80,
      username: dvr.username,
      password: dvr.password,
      timeout: 8000
    }, function (err) {
      if (err) return reject(err);
      resolve(cam);
    });
  });
}

// Helper: cek status DVR/NVR via ONVIF (online/offline + jumlah channel video)
async function checkDVRStatusONVIF(dvr) {
  try {
    const cam = await connectOnvif(dvr);

    const deviceInfo = await new Promise((resolve) => {
      cam.getDeviceInformation((err, info) => resolve(err ? {} : info));
    });

    return {
      online: true,
      info: {
        model: deviceInfo.model || null,
        serial_number: deviceInfo.serialNumber || null,
        firmware_version: deviceInfo.firmwareVersion || null
      },
      cam
    };
  } catch (err) {
    return { online: false, ...describeDvrError(err, 'onvif') };
  }
}

// Helper: ambil jumlah channel/profile video via ONVIF
// (ONVIF tidak punya konsep "video loss per channel" universal seperti ISAPI,
//  jadi yang dicek adalah jumlah video source / profile yang dilaporkan device)
async function checkChannelsONVIF(cam) {
  try {
    const profiles = await new Promise((resolve, reject) => {
      cam.getProfiles((err, profiles) => err ? reject(err) : resolve(profiles));
    });
    // Setiap profile biasanya mewakili satu channel/sumber video
    const channels = profiles.map((p, idx) => ({
      channel_no: idx + 1,
      name: p.name || `Kamera ${idx + 1}`,
      online: true // ONVIF basic tidak expose status sinyal per channel; jika profile ada, dianggap aktif
    }));
    return { success: true, channels };
  } catch (err) {
    return { success: false, error: err.message, channels: [] };
  }
}

// Helper: cek status harddisk via Hikvision ISAPI
async function checkStorageStatus(dvr) {
  try {
    const xml = await isapiRequest(dvr, '/ISAPI/ContentMgmt/Storage', 8000);
    const hddBlocks = xml.match(/<hdd[\s\S]*?<\/hdd>/g) || [];

    const disks = hddBlocks.map((block, idx) => {
      const id = extractXmlValue(block, 'id') || String(idx + 1);
      const capacity = extractXmlValue(block, 'capacity');
      const freeSpace = extractXmlValue(block, 'freeSpace');
      const status = extractXmlValue(block, 'status');
      const property = extractXmlValue(block, 'property');

      return {
        hdd_no: parseInt(id),
        capacity_mb: capacity ? parseInt(capacity) : null,
        free_space_mb: freeSpace ? parseInt(freeSpace) : null,
        status: status || 'unknown',
        property: property || ''
      };
    });

    return { success: true, disks };
  } catch (err) {
    return { success: false, error: err.message, disks: [] };
  }
}

// Storage via PSIA (Infinity seri lama) — struktur XML sama, hanya path & auth berbeda
async function checkStorageStatusPSIA(dvr) {
  try {
    const xml = await psiaRequest(dvr, '/PSIA/Custom/SelfExt/ContentMgmt/Storage', 8000);
    const hddBlocks = xml.match(/<hdd[\s\S]*?<\/hdd>/g) || [];

    const disks = hddBlocks.map((block, idx) => {
      const id = extractXmlValue(block, 'id') || String(idx + 1);
      const capacity = extractXmlValue(block, 'capacity');
      const freeSpace = extractXmlValue(block, 'freeSpace');
      const status = extractXmlValue(block, 'status');
      const property = extractXmlValue(block, 'property');

      // PSIA: status 'notexist' = HDD tidak terpasang, skip dari tampilan
      if (status === 'notexist') return null;

      return {
        hdd_no: parseInt(id),
        capacity_mb: capacity ? parseInt(capacity) : null,
        free_space_mb: freeSpace ? parseInt(freeSpace) : null,
        status: status || 'unknown',
        property: property || ''
      };
    }).filter(Boolean); // hapus entry null (HDD notexist)

    return { success: true, disks };
  } catch (err) {
    return { success: false, error: err.message, disks: [] };
  }
}

// =============================================
//  MANAJEMEN USER DI DALAM DVR (ISAPI Security/users)
// =============================================
// PERINGATAN: fungsi-fungsi ini melakukan perubahan PERMANEN ke konfigurasi
// asli DVR fisik (bukan database dashboard kita). Gunakan dengan hati-hati.

// Ambil daftar semua user yang terdaftar di satu DVR
async function getDvrUsers(dvr) {
  try {
    const xml = await isapiRequest(dvr, '/ISAPI/Security/users', 8000);
    const userBlocks = xml.match(/<User>[\s\S]*?<\/User>/g) || [];

    const users = userBlocks.map((block) => ({
      id: extractXmlValue(block, 'id'),
      userName: extractXmlValue(block, 'userName'),
      userLevel: extractXmlValue(block, 'userLevel'), // Administrator, Operator, User
      userType: extractXmlValue(block, 'userType') // typeAdmin, typeNormal, dll (tergantung firmware)
    }));

    return { success: true, users };
  } catch (err) {
    return { success: false, error: err.message, users: [] };
  }
}

// Tambah user baru ke DVR. userLevel: 'Administrator' | 'Operator' | 'Viewer'
async function addDvrUser(dvr, { userName, password, userLevel }) {
  const xmlBody = `<?xml version="1.0" encoding="UTF-8"?>
<User version="1.0" xmlns="http://www.hikvision.com/ver20/XMLSchema">
<userName>${escapeXml(userName)}</userName>
<password>${escapeXml(password)}</password>
<userLevel>${escapeXml(userLevel || 'Operator')}</userLevel>
</User>`;

  const xml = await isapiRequest(dvr, '/ISAPI/Security/users', 10000, 'POST', xmlBody);
  return { success: true, raw: xml };
}

// Hapus user dari DVR berdasarkan ID user di DVR tersebut (bukan ID di database kita)
async function deleteDvrUser(dvr, dvrUserId) {
  const xml = await isapiRequest(dvr, `/ISAPI/Security/users/${dvrUserId}`, 10000, 'DELETE');
  return { success: true, raw: xml };
}

// Escape karakter spesial XML supaya tidak merusak struktur request (mencegah XML injection)
function escapeXml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

// Parse XML sederhana tanpa library tambahan (cukup untuk ISAPI Hikvision)
function extractXmlValue(xml, tag) {
  const match = xml.match(new RegExp(`<${tag}>(.*?)</${tag}>`, 's'));
  return match ? match[1].trim() : null;
}

// Helper: cek status video-loss tiap channel via Hikvision ISAPI
// Endpoint ini mengembalikan status sinyal video per channel input (true = video loss / tidak ada gambar)
async function checkChannelsStatusISAPI(dvr) {
  try {
    const xml = await isapiRequest(dvr, '/ISAPI/System/Video/inputs/channels', 8000);
    // Pisahkan per blok <VideoInputChannel>...</VideoInputChannel>
    const channelBlocks = xml.match(/<VideoInputChannel[\s\S]*?<\/VideoInputChannel>/g) || [];

    const channels = channelBlocks.map((block, idx) => {
      const id = extractXmlValue(block, 'id') || extractXmlValue(block, 'inputPort') || String(idx + 1);
      const name = extractXmlValue(block, 'name');
      // Logika deteksi sinyal video, urutan prioritas:
      // 1. Field videoLoss eksplisit (true/false) jika firmware menyediakannya
      // 2. Tag resDesc jika ada: "NO VIDEO" / "NOVIDEO" / kosong = tidak ada sinyal; selain itu (mis. "PAL", "NTSC", "1920x1080") = ada sinyal
      // 3. Jika firmware tidak menyediakan videoLoss maupun resDesc (mis. DV-2108 V3.0.1), cek videoInputEnabled (default true selama DVR online)
      const videoLoss = extractXmlValue(block, 'videoLoss');
      const resDesc = extractXmlValue(block, 'resDesc');
      const videoInputEnabled = extractXmlValue(block, 'videoInputEnabled');
      const noVideoValues = ['NOVIDEO', ''];

      let hasSignal;
      let signalKnown = true;
      if (videoLoss) {
        hasSignal = videoLoss === 'false';
      } else if (resDesc !== null) {
        const resDescNormalized = resDesc.trim().toUpperCase().replace(/\s+/g, '');
        hasSignal = !noVideoValues.includes(resDescNormalized);
      } else {
        hasSignal = videoInputEnabled !== 'false';
        signalKnown = false;
      }

      return { channel_no: parseInt(id), name, online: hasSignal, signalKnown };
    });

    // Firmware tanpa videoLoss/resDesc: ambil status sinyal asli dari workingstatus.
    // Kalau endpoint ini juga tidak ada, tetap pakai tebakan videoInputEnabled di atas.
    if (channels.some((c) => !c.signalKnown)) {
      const signals = await fetchChannelSignalsISAPI(dvr);
      for (const ch of channels) {
        if (!ch.signalKnown && signals.has(ch.channel_no)) ch.online = signals.get(ch.channel_no);
      }
    }

    return { success: true, channels };
  } catch (err) {
    return { success: false, error: err.message, channels: [] };
  }
}

// Helper: status sinyal per channel dari /ISAPI/System/workingstatus (blok <ChanStatus>).
// signal 0 = normal, selain itu = sinyal hilang. Map kosong kalau endpoint tidak didukung.
async function fetchChannelSignalsISAPI(dvr) {
  const signals = new Map();
  try {
    const xml = await isapiRequest(dvr, '/ISAPI/System/workingstatus', 8000);
    for (const block of xml.match(/<ChanStatus[\s>][\s\S]*?<\/ChanStatus>/g) || []) {
      const chanNo = parseInt(extractXmlValue(block, 'chanNo'));
      const signal = extractXmlValue(block, 'signal');
      if (!Number.isNaN(chanNo) && signal !== null) signals.set(chanNo, signal === '0');
    }
  } catch (err) {
    console.warn(`[Channel] workingstatus tidak tersedia di DVR ${dvr.id}:`, err.message);
  }
  return signals;
}

// =============================================
//  DISPATCHER: pilih fungsi sesuai protokol DVR (dengan auto-detect)
// =============================================

// Cek status online/offline + info device.
// Kalau dvr.protocol = 'auto', sistem coba ISAPI dulu (lebih akurat untuk video-loss & HDD),
// kalau gagal baru coba ONVIF. Protokol yang berhasil akan disimpan permanen ke database
// supaya ping berikutnya tidak perlu coba dua-duanya lagi (lebih cepat).
const STATUS_CHECKERS = { isapi: checkDVRStatusISAPI, psia: checkDVRStatusPSIA, onvif: checkDVRStatusONVIF };

async function checkDVRStatus(dvr) {
  const preferred = STATUS_CHECKERS[dvr.protocol] ? dvr.protocol : null;
  const order = preferred
    ? [preferred, ...Object.keys(STATUS_CHECKERS).filter((p) => p !== preferred)]
    : Object.keys(STATUS_CHECKERS);

  let firstFailure = null;
  for (const proto of order) {
    const result = await STATUS_CHECKERS[proto](dvr);
    if (result.online) {
      if (proto === dvr.protocol) return result;
      // Protokol yang berhasil disimpan permanen supaya ping berikutnya langsung pakai ini
      db.prepare('UPDATE dvr_devices SET protocol = ? WHERE id = ?').run(proto, dvr.id);
      if (preferred) console.log(`[Ping-DVR] DVR ${dvr.id} (${dvr.name}): ${preferred} gagal, beralih ke ${proto}`);
      return { ...result, detectedProtocol: proto };
    }
    firstFailure = firstFailure || result;
    // Protokol sudah diset & host tidak menjawab sama sekali: protokol lain juga pasti gagal,
    // jangan buang 2x timeout lagi (penting saat ping massal ratusan DVR offline).
    if (preferred && result.unreachable) break;
  }
  // Laporkan error protokol utama: itu yang paling relevan untuk diperbaiki
  return firstFailure;
}

async function checkChannelsStatusDispatch(dvr, onvifCam) {
  if (dvr.protocol === 'onvif') return await checkChannelsONVIF(onvifCam);
  if (dvr.protocol === 'psia') return await checkChannelsStatusPSIA(dvr);
  return await checkChannelsStatusISAPI(dvr); // isapi & default
}

async function checkStorageStatusDispatch(dvr) {
  if (dvr.protocol === 'onvif') return { success: false, disks: [] };
  if (dvr.protocol === 'psia') return await checkStorageStatusPSIA(dvr);
  return await checkStorageStatus(dvr); // isapi & default
}

// =============================================
//  SINKRONISASI WAKTU DVR DENGAN SERVER / NTP
//  (Menggunakan modul terpusat lib/dvrTimeSync.js)
// =============================================
const {
  getReferenceTime,
  checkDVRTime,
  pushAndVerifyDvrTimeConfig
} = dvrTimeSync;

async function setDVRTimeToServer(dvr, context = {}) {
  const res = await pushAndVerifyDvrTimeConfig(dvr, {}, context);
  if (res.success) {
    return {
      success: true,
      syncedTime: res.after?.localTime || new Date().toISOString(),
      mode: res.after?.timeMode || 'NTP',
      ntpServer: res.after?.ntpServer || dvrTimeSync.DEFAULT_NTP_CONFIG.ntpServer,
      verified: res.verified,
      protocol: res.protocol,
      diffSeconds: res.diffSeconds
    };
  }
  return {
    success: false,
    offline: res.offline,
    verified: res.verified,
    error: res.error || 'Gagal sinkronisasi waktu DVR'
  };
}

// Catat riwayat mati/nyala kamera ke camera_downtime_log. Dipanggil SEBELUM status baru
// benar-benar ditulis ke tabel `cameras`, supaya bisa dibandingkan dengan status lama:
//  - online/unknown -> offline : buka baris log baru (went_offline_at = sekarang)
//  - offline -> online         : tutup baris log yang masih terbuka (came_online_at = sekarang)
// updates: array of { channel_no, newStatus }
function logCameraStatusTransitions(dvrId, updates) {
  if (!updates || !updates.length) return;
  const existingCams = db.prepare('SELECT id, channel_no, status FROM cameras WHERE dvr_id = ?').all(dvrId);
  const camByChannel = new Map(existingCams.map(c => [c.channel_no, c]));

  const openDowntime = db.prepare(`
    INSERT INTO camera_downtime_log (camera_id, dvr_id, channel_no, went_offline_at)
    VALUES (?, ?, ?, datetime('now','localtime'))
  `);
  const closeDowntime = db.prepare(`
    UPDATE camera_downtime_log SET came_online_at = datetime('now','localtime')
    WHERE camera_id = ? AND came_online_at IS NULL
  `);

  const tx = db.transaction((list) => {
    for (const u of list) {
      const cam = camByChannel.get(u.channel_no);
      if (!cam) continue; // kamera baru, belum ada riwayat status sebelumnya -- lewati
      const wasOffline = cam.status === 'offline';
      const isNowOffline = u.newStatus === 'offline';
      if (!wasOffline && isNowOffline) {
        try {
          openDowntime.run(cam.id, dvrId, u.channel_no);
        } catch (err) {
          console.warn(`[DowntimeLog] Gagal mencatat downtime cam ${cam.id}:`, err.message);
        }
      } else if (wasOffline && !isNowOffline) {
        try {
          closeDowntime.run(cam.id);
        } catch (err) {
          console.warn(`[DowntimeLog] Gagal menutup downtime cam ${cam.id}:`, err.message);
        }
      }
    }
  });
  try {
    tx(updates);
  } catch (err) {
    console.warn('[DowntimeLog] Gagal menyimpan log downtime kamera:', err.message);
  }
}

// GET /api/dvr/camera-downtime — riwayat mati/nyala kamera (opsional filter)
// Query: ?status=open|all (default: all), ?dvr_id=, ?camera_id=, ?limit= (default 200)
router.get('/camera-downtime', authenticateToken, (req, res) => {
  const { status, dvr_id, camera_id } = req.query;
  const limit = Math.min(parseInt(req.query.limit) || 200, 1000);

  const sf = dvrScopeFilter(req.user.id);
  const conditions = [sf.sql];
  const params = [...sf.params];
  if (status === 'open') conditions.push('l.came_online_at IS NULL');
  if (dvr_id) { conditions.push('l.dvr_id = ?'); params.push(parseInt(dvr_id)); }
  if (camera_id) { conditions.push('l.camera_id = ?'); params.push(parseInt(camera_id)); }
  const whereClause = 'WHERE ' + conditions.join(' AND ');

  const sql = `
    SELECT l.id, l.camera_id, l.dvr_id, l.channel_no,
           l.went_offline_at, l.came_online_at, l.note, l.note_at,
           u.username as note_by_username,
           d.name as dvr_name, d.location as dvr_location,
           c.name as cam_name
    FROM camera_downtime_log l
    INNER JOIN dvr_devices d ON d.id = l.dvr_id
    INNER JOIN cameras c ON c.id = l.camera_id
    LEFT JOIN users u ON u.id = l.note_by
    ${whereClause}
    ORDER BY l.went_offline_at DESC
    LIMIT ?
  `;
  params.push(limit);

  const logs = db.prepare(sql).all(...params);
  res.json(logs);
});

// PUT /api/dvr/camera-downtime/:logId/note — isi/ubah catatan penyebab kamera mati (tim support)
router.put('/camera-downtime/:logId/note', authenticateToken, (req, res) => {
  const { note } = req.body;
  const log = db.prepare('SELECT * FROM camera_downtime_log WHERE id = ?').get(req.params.logId);
  if (!log || !canAccessDvr(req.user.id, log.dvr_id)) return res.status(404).json({ error: 'Riwayat tidak ditemukan' });

  db.prepare(`
    UPDATE camera_downtime_log SET note = ?, note_by = ?, note_at = datetime('now','localtime')
    WHERE id = ?
  `).run((note || '').trim() || null, req.user.id, req.params.logId);

  db.prepare("INSERT INTO activity_logs (user_id, action, detail) VALUES (?, ?, ?)")
    .run(req.user.id, 'NOTE_CAMERA_DOWNTIME', `Catatan kamera Ch${log.channel_no} (log #${log.id}): ${(note || '').trim().substring(0, 200)}`);

  res.json({ message: 'Catatan berhasil disimpan' });
});

// GET /api/dvr — daftar semua DVR (opsional filter ?region_id=)
router.get('/', authenticateToken, (req, res) => {
  const regionId = req.query.region_id ? parseInt(req.query.region_id) : null;
  const sf = dvrScopeFilter(req.user.id);

  // Join ke locations -> areas -> regions supaya tiap DVR tahu Region-nya (untuk filter & tampilan)
  const joins = `
    FROM dvr_devices d
    LEFT JOIN locations loc ON loc.id = d.location_id
    LEFT JOIN areas ar ON ar.id = loc.area_id
    LEFT JOIN regions r ON r.id = ar.region_id
  `;

  const conditions = ['d.is_active = 1', sf.sql];
  const params = [...sf.params];

  if (regionId) {
    conditions.push('r.id = ?');
    params.push(regionId);
  }

  const sql = `
    SELECT d.*,
      r.id as region_id, r.name as region_name,
      (SELECT COUNT(*) FROM cameras WHERE dvr_id = d.id AND is_installed = 1) as camera_count,
      (SELECT COUNT(*) FROM cameras WHERE dvr_id = d.id AND is_installed = 1 AND status = 'online') as online_cameras
    ${joins}
    WHERE ${conditions.join(' AND ')}
    ORDER BY d.name
  `;

  const devices = db.prepare(sql).all(...params);
  res.json(devices.map(publicDvr));
});

// GET /api/dvr/storage-all — storage semua DVR dalam satu request: { [dvr_id]: [disk, ...] }
// Dipakai halaman Tabel DVR supaya tidak perlu 1 request per DVR.
router.get('/storage-all', authenticateToken, (req, res) => {
  const sf = dvrScopeFilter(req.user.id);
  const rows = db.prepare(`
    SELECT s.* FROM dvr_storage s INNER JOIN dvr_devices d ON d.id = s.dvr_id
    WHERE ${sf.sql} ORDER BY s.dvr_id, s.hdd_no
  `).all(...sf.params);
  const byDvr = {};
  for (const row of rows) (byDvr[row.dvr_id] ||= []).push(row);
  res.json(byDvr);
});

// GET /api/dvr/regions — daftar Region untuk dropdown filter di halaman DVR & Kamera
router.get('/regions', authenticateToken, (req, res) => {
  const regions = db.prepare('SELECT id, name FROM regions ORDER BY name').all();
  res.json(regions);
});

// GET /api/dvr/stats — statistik ringkas
router.get('/stats', authenticateToken, (req, res) => {
  // Semua angka & detail dibatasi ke DVR dalam scope user (alias `d` di tiap query).
  const sf = dvrScopeFilter(req.user.id);
  const sp = sf.params;

  const total = db.prepare(`SELECT COUNT(*) as c FROM dvr_devices d WHERE d.is_active = 1 AND ${sf.sql}`).get(...sp).c;
  const online = db.prepare(`SELECT COUNT(*) as c FROM dvr_devices d WHERE d.is_active = 1 AND d.status = 'online' AND ${sf.sql}`).get(...sp).c;
  const offline = db.prepare(`SELECT COUNT(*) as c FROM dvr_devices d WHERE d.is_active = 1 AND d.status = 'offline' AND ${sf.sql}`).get(...sp).c;

  // Jumlah kamera terpasang = hitung langsung dari channel yang ditandai is_installed=1
  const totalCameras = db.prepare(`
    SELECT COUNT(*) as c FROM cameras c
    INNER JOIN dvr_devices d ON d.id = c.dvr_id
    WHERE d.is_active = 1 AND c.is_installed = 1 AND ${sf.sql}
  `).get(...sp).c || 0;

  // Kamera online: hitung dari tabel cameras (status per channel dari hasil ping)
  const onlineCameras = db.prepare(`
    SELECT COUNT(*) as c FROM cameras c
    INNER JOIN dvr_devices d ON d.id = c.dvr_id
    WHERE d.is_active = 1 AND c.status = 'online' AND c.is_installed = 1 AND ${sf.sql}
  `).get(...sp).c || 0;

  // Perhitungan terpisah kamera offline:
  // 1. Kamera offline pada DVR yang online (kamera rusak fisik/loss signal/kabel putus)
  const offlineCamerasOnOnlineDVR = db.prepare(`
    SELECT COUNT(*) as c FROM cameras c
    INNER JOIN dvr_devices d ON d.id = c.dvr_id
    WHERE d.is_active = 1 AND d.status = 'online' AND c.status = 'offline' AND c.is_installed = 1 AND ${sf.sql}
  `).get(...sp).c || 0;

  // 2. Kamera offline karena perangkat DVR-nya mati/offline (dampak dvr down)
  const offlineCamerasOnOfflineDVR = db.prepare(`
    SELECT COUNT(*) as c FROM cameras c
    INNER JOIN dvr_devices d ON d.id = c.dvr_id
    WHERE d.is_active = 1 AND d.status = 'offline' AND c.is_installed = 1 AND ${sf.sql}
  `).get(...sp).c || 0;

  const totalOfflineCameras = offlineCamerasOnOnlineDVR + offlineCamerasOnOfflineDVR;

  const totalUsers = db.prepare('SELECT COUNT(*) as c FROM users WHERE is_active = 1').get().c;
  // Log aktivitas memuat nama DVR dari region mana pun, jadi user ber-scope hanya melihat log miliknya sendiri.
  const recentLogs = db.prepare(`
    SELECT l.*, u.username FROM activity_logs l
    LEFT JOIN users u ON u.id = l.user_id
    ${sf.all ? '' : 'WHERE l.user_id = ?'}
    ORDER BY l.created_at DESC LIMIT 10
  `).all(...(sf.all ? [] : [req.user.id]));

  // Detail khusus seluruh DVR Offline untuk section DVR Offline
  // Urutkan dari yang error paling berdampak: IP real dulu (bukan 0.0.0.0), punya HDD error / kamera terdampak terbanyak, paling lama offline
  const offlineDvrDetails = db.prepare(`
    SELECT d.id, d.name, d.ip_address, d.port, d.location, d.last_check, d.offline_since, d.notes,
           COALESCE(r.name, 'Tanpa Wilayah') as region_name,
           COALESCE(loc.name, '-') as location_name,
           (SELECT COUNT(*) FROM cameras c WHERE c.dvr_id = d.id AND c.is_installed = 1) as total_cameras,
           (SELECT COUNT(*) FROM dvr_storage s WHERE s.dvr_id = d.id AND s.status NOT IN ('ok', 'notexist')) as hdd_errors
    FROM dvr_devices d
    LEFT JOIN locations loc ON loc.id = d.location_id
    LEFT JOIN areas ar ON ar.id = loc.area_id
    LEFT JOIN regions r ON r.id = ar.region_id
    WHERE d.is_active = 1 AND d.status = 'offline' AND ${sf.sql}
    ORDER BY
      (CASE WHEN d.ip_address IS NOT NULL AND d.ip_address != '' AND d.ip_address != '0.0.0.0' THEN 0 ELSE 1 END) ASC,
      hdd_errors DESC,
      total_cameras DESC,
      COALESCE(d.offline_since, d.last_check, '9999-12-31') ASC,
      d.name ASC
  `).all(...sp);

  // Detail seluruh kamera offline per DVR (dengan info status DVR)
  const offlineCameraDetails = db.prepare(`
    SELECT d.id as dvr_id, d.name as dvr_name, d.location as dvr_location, d.status as dvr_status,
           c.channel_no, c.name as cam_name, c.id as camera_id,
           l.id as downtime_log_id, l.went_offline_at, l.note, l.note_at, u.username as note_by_username
    FROM cameras c
    INNER JOIN dvr_devices d ON d.id = c.dvr_id
    LEFT JOIN camera_downtime_log l ON l.camera_id = c.id AND l.came_online_at IS NULL
    LEFT JOIN users u ON u.id = l.note_by
    WHERE d.is_active = 1 AND c.status = 'offline' AND c.is_installed = 1 AND ${sf.sql}
    ORDER BY (CASE WHEN d.status = 'online' THEN 0 ELSE 1 END), d.name, c.channel_no
  `).all(...sp);

  // HDD bermasalah: status selain 'ok' dan selain 'notexist' (tidak terpasang)
  const problemHddDetails = db.prepare(`
    SELECT d.id as dvr_id, d.name as dvr_name, d.location as dvr_location, d.status as dvr_status,
           s.hdd_no, s.capacity_mb, s.free_space_mb, s.status, s.property,
           s.updated_at
    FROM dvr_storage s
    INNER JOIN dvr_devices d ON d.id = s.dvr_id
    WHERE d.is_active = 1 AND ${sf.sql}
    AND s.status NOT IN ('ok', 'notexist')
    ORDER BY (CASE WHEN d.status = 'offline' THEN 0 ELSE 1 END), (CASE WHEN s.status = 'error' THEN 0 ELSE 1 END), d.name, s.hdd_no
  `).all(...sp);

  res.json({
    total,
    online,
    offline,
    totalCameras,
    onlineCameras,
    offlineCamerasOnOnlineDVR,
    offlineCamerasOnOfflineDVR,
    totalOfflineCameras,
    totalUsers,
    recentLogs,
    offlineDvrDetails,
    offlineCameraDetails,
    problemHddDetails
  });
});

// GET /api/dvr/all-cameras — daftar semua kamera terpasang untuk Galeri Kamera
router.get('/all-cameras', authenticateToken, (req, res) => {
  const regionId = req.query.region_id ? parseInt(req.query.region_id) : null;
  const dvrId = req.query.dvr_id ? parseInt(req.query.dvr_id) : null;
  const statusFilter = req.query.status; // 'online' | 'offline' | 'all'
  const q = req.query.q ? req.query.q.trim().toLowerCase() : '';

  const sf = dvrScopeFilter(req.user.id);

  const joins = `
    FROM cameras c
    INNER JOIN dvr_devices d ON d.id = c.dvr_id
    LEFT JOIN locations loc ON loc.id = d.location_id
    LEFT JOIN areas ar ON ar.id = loc.area_id
    LEFT JOIN regions r ON r.id = ar.region_id
  `;

  const conditions = ['d.is_active = 1', 'c.is_installed = 1', sf.sql];
  const params = [...sf.params];

  if (regionId) {
    conditions.push('r.id = ?');
    params.push(regionId);
  }
  if (dvrId) {
    conditions.push('d.id = ?');
    params.push(dvrId);
  }
  if (statusFilter === 'online') {
    conditions.push("c.status = 'online' AND d.status = 'online'");
  } else if (statusFilter === 'offline') {
    conditions.push("(c.status = 'offline' OR d.status = 'offline')");
  }

  const whereClause = 'WHERE ' + conditions.join(' AND ');
  const sql = `
    SELECT c.*,
           d.name as dvr_name, d.location as dvr_location, d.ip_address as dvr_ip,
           d.port as dvr_port, d.status as dvr_status, d.protocol as dvr_protocol,
           d.device_time as dvr_device_time, d.time_diff_seconds as dvr_time_diff_seconds, d.time_synced_at as dvr_time_synced_at,
           r.id as region_id, r.name as region_name,
           loc.name as location_name
    ${joins}
    ${whereClause}
    ORDER BY d.name, c.channel_no
  `;

  let cameras = db.prepare(sql).all(...params);

  if (q) {
    cameras = cameras.filter(c =>
      (c.name || '').toLowerCase().includes(q) ||
      (c.dvr_name || '').toLowerCase().includes(q) ||
      (c.dvr_ip || '').includes(q) ||
      (c.location || '').toLowerCase().includes(q) ||
      (c.dvr_location || '').toLowerCase().includes(q) ||
      String(c.channel_no).includes(q)
    );
  }

  cameras = cameras.map(c => ({
    ...c,
    thumbnail_url: c.thumbnail_path
      ? `${c.thumbnail_path}?t=${encodeURIComponent(c.last_thumbnail_at || '')}`
      : `/api/dvr/${c.dvr_id}/cameras/${c.channel_no}/thumbnail`
  }));

  res.json(cameras);
});

// POST /api/dvr/import-batch — import DVR secara massal dari JSON (di-parse dari CSV di frontend)
router.post('/import-batch', authenticateToken, requirePermission('canManageDvr'), (req, res) => {
  const { rows } = req.body; // Array of DVR objects dari CSV
  if (!Array.isArray(rows) || rows.length === 0) {
    return res.status(400).json({ error: 'Data tidak boleh kosong. Pastikan format CSV sudah benar.' });
  }
  if (rows.length > 500) {
    return res.status(400).json({ error: 'Maksimal 500 DVR per import batch.' });
  }

  const scope = getUserScope(req.user.id);
  const isAdmin = req.user.role === 'superadmin' || req.user.role === 'admin' || scope.all;

  const results = [];

  const insertDvr = db.prepare(`
    INSERT INTO dvr_devices (name, ip_address, port, username, password, location, location_id, channel_count, protocol, onvif_port, rtsp_port, notes)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertCamera = db.prepare(`
    INSERT INTO cameras (dvr_id, channel_no, name, location, status, is_installed)
    VALUES (?, ?, ?, ?, 'unknown', 1)
  `);

  const importBatch = db.transaction(() => {
    for (const [idx, row] of rows.entries()) {
      const rowNum = idx + 2; // baris ke-N di CSV (baris 1 = header)
      const name = (row.name || '').trim();
      const ip = (row.ip_address || '').trim();

      if (!name || !ip) {
        results.push({ row: rowNum, name, ip, status: 'skip', reason: 'Nama atau IP address kosong' });
        continue;
      }

      // Resolve location
      let finalLocationId = null;
      let finalLocationName = '';
      if (row.location_id && !isNaN(parseInt(row.location_id))) {
        finalLocationId = parseInt(row.location_id);
        const locRow = db.prepare('SELECT id, name FROM locations WHERE id = ?').get(finalLocationId);
        if (locRow) finalLocationName = locRow.name;
      } else if (row.location) {
        const locRow = db.prepare('SELECT id, name FROM locations WHERE LOWER(TRIM(name)) = LOWER(TRIM(?)) LIMIT 1').get(row.location.trim());
        if (locRow) { finalLocationId = locRow.id; finalLocationName = locRow.name; }
        else finalLocationName = row.location.trim();
      }

      // Validasi scope
      if (!isAdmin) {
        if (!finalLocationId) {
          results.push({ row: rowNum, name, ip, status: 'skip', reason: 'Lokasi wajib diisi sesuai daerah yang diizinkan' });
          continue;
        }
        if (!isLocationInScope(scope, finalLocationId)) {
          results.push({ row: rowNum, name, ip, status: 'skip', reason: 'Lokasi di luar daerah yang diizinkan untuk akun Anda' });
          continue;
        }
      }

      // Cek duplikat IP
      const existing = db.prepare('SELECT id FROM dvr_devices WHERE ip_address = ?').get(ip);
      if (existing) {
        results.push({ row: rowNum, name, ip, status: 'skip', reason: `IP sudah terdaftar (DVR ID: ${existing.id})` });
        continue;
      }

      try {
        const port = parseInt(row.port) || 80;
        const chCount = parseInt(row.channel_count) || 8;
        const protocol = ['isapi', 'psia', 'onvif', 'auto'].includes(row.protocol) ? row.protocol : 'auto';
        const onvifPort = parseInt(row.onvif_port) || 80;
        const rtspPort = parseInt(row.rtsp_port) || 554;
        const username = (row.username || 'admin').trim();
        const password = (row.password || 'admin12345').trim();
        const notes = (row.notes || '').trim() || null;

        const ins = insertDvr.run(name, ip, port, username, password,
          finalLocationName, finalLocationId, chCount, protocol, onvifPort, rtspPort, notes);
        const dvrId = ins.lastInsertRowid;

        for (let i = 1; i <= chCount; i++) {
          insertCamera.run(dvrId, i, `Kamera ${i}`, finalLocationName);
        }

        db.prepare("INSERT INTO activity_logs (user_id, action, detail) VALUES (?, ?, ?)")
          .run(req.user.id, 'IMPORT_DVR', `Import Batch: ${name} (${ip}) [${protocol}]`);

        results.push({ row: rowNum, name, ip, status: 'ok', id: dvrId });
      } catch (e) {
        results.push({ row: rowNum, name, ip, status: 'error', reason: e.message });
      }
    }
  });

  try {
    importBatch();
    const ok = results.filter(r => r.status === 'ok').length;
    const skip = results.filter(r => r.status === 'skip').length;
    const err = results.filter(r => r.status === 'error').length;
    res.json({
      message: `Import selesai: ${ok} berhasil, ${skip} dilewati, ${err} error dari ${rows.length} baris data.`,
      ok, skip, error: err, total: rows.length, results
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// GET /api/dvr/import-template — download template CSV
router.get('/import-template', authenticateToken, (req, res) => {
  const locations = db.prepare('SELECT id, name FROM locations ORDER BY name').all();
  const locList = locations.map(l => `${l.id}=${l.name}`).join('; ');

  const header = 'name,ip_address,port,username,password,location,channel_count,protocol,rtsp_port,notes';
  const example1 = '"DVR Toko Lombok 01","192.168.1.100",80,"admin","admin12345","Store Lombok",8,"auto",554,"DVR utama toko"';
  const example2 = '"DVR Toko Bali 01","192.168.2.50",80,"admin","password123","Store Bali",16,"isapi",554,""';
  const comment = `# Kolom wajib: name dan ip_address. Lokasi harus sesuai nama di sistem: ${locList}`;
  const comment2 = `# protocol: auto | isapi | psia | onvif. channel_count default 8.`;

  const csvContent = [comment, comment2, header, example1, example2].join('\n');

  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="template_import_dvr.csv"');
  res.send('\uFEFF' + csvContent); // BOM agar Excel buka dengan encoding UTF-8
});

// POST /api/dvr — tambah DVR baru
router.post('/', authenticateToken, requirePermission('canManageDvr'), (req, res) => {
  const { name, ip_address, port, username, password, location, location_id, channel_count, installed_cameras, installed_channels, camera_names, protocol, onvif_port, rtsp_port, notes } = req.body;
  if (!name || !ip_address) return res.status(400).json({ error: 'Nama dan IP address wajib diisi' });

  try {
    let finalLocationId = location_id ? parseInt(location_id) : null;
    let finalLocationName = location ? location.trim() : '';

    if (!finalLocationId && finalLocationName) {
      const locRow = db.prepare('SELECT id, name FROM locations WHERE LOWER(TRIM(name)) = LOWER(TRIM(?)) LIMIT 1').get(finalLocationName);
      if (locRow) {
        finalLocationId = locRow.id;
        finalLocationName = locRow.name;
      }
    } else if (finalLocationId && !finalLocationName) {
      const locRow = db.prepare('SELECT id, name FROM locations WHERE id = ?').get(finalLocationId);
      if (locRow) {
        finalLocationName = locRow.name;
      }
    }

    // Validasi scope lokasi user jika bukan superadmin / admin / scope.all
    const scope = getUserScope(req.user.id);
    const isAdmin = req.user.role === 'superadmin' || req.user.role === 'admin' || scope.all;
    if (!isAdmin) {
      if (!finalLocationId) {
        return res.status(400).json({ error: 'Lokasi wajib dipilih dari daerah yang diizinkan untuk role Anda' });
      }
      if (!isLocationInScope(scope, finalLocationId)) {
        return res.status(403).json({ error: 'Anda tidak memiliki izin untuk menambah DVR di lokasi/daerah ini' });
      }
    }

    const chCount = channel_count || 8;
    // installed_channels: daftar nomor channel yang benar-benar ada kamera fisiknya (dari checkbox di form).
    // Kalau tidak dikirim (mis. dari klien lama), anggap semua channel terpasang seperti perilaku sebelumnya.
    const installedSet = Array.isArray(installed_channels) && installed_channels.length > 0
      ? new Set(installed_channels.map(n => parseInt(n)))
      : new Set(Array.from({ length: chCount }, (_, i) => i + 1));

    const result = db.prepare(`
      INSERT INTO dvr_devices (name, ip_address, port, username, password, location, location_id, channel_count, installed_cameras, protocol, onvif_port, rtsp_port, notes)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(name, ip_address, port || 80, username || 'admin', password || 'admin12345', finalLocationName || '', finalLocationId,
      chCount, installedSet.size === chCount ? null : installedSet.size, protocol || 'auto', onvif_port || 80, rtsp_port || 554, notes || null);

    const dvrId = result.lastInsertRowid;

    // Buat entri kamera untuk semua channel (kapasitas fisik DVR), tapi tandai is_installed
    // cuma untuk channel yang dicentang di form -- channel yang tidak dicentang tetap tercatat
    // (misal untuk keperluan monitoring slot kosong) tapi tidak dihitung sebagai "kamera aktif".
    const insertCamera = db.prepare(`
      INSERT INTO cameras (dvr_id, channel_no, name, location, status, is_installed)
      VALUES (?, ?, ?, ?, 'unknown', ?)
    `);
    for (let i = 1; i <= chCount; i++) {
      const camName = (camera_names && camera_names[i] && typeof camera_names[i] === 'string' && camera_names[i].trim())
        ? camera_names[i].trim()
        : `Kamera ${i}`;
      insertCamera.run(dvrId, i, camName, finalLocationName || '', installedSet.has(i) ? 1 : 0);
    }

    db.prepare("INSERT INTO activity_logs (user_id, action, detail) VALUES (?, ?, ?)")
      .run(req.user.id, 'ADD_DVR', `Tambah DVR: ${name} (${ip_address}) [${protocol || 'auto'}]`);

    res.status(201).json({ id: dvrId, message: 'DVR berhasil ditambahkan' });
  } catch (err) {
    if (err.message.includes('UNIQUE')) return res.status(400).json({ error: 'IP address sudah digunakan' });
    res.status(500).json({ error: err.message });
  }
});

// PUT /api/dvr/:id — edit DVR
router.put('/:id', authenticateToken, requirePermission('canManageDvr'), (req, res) => {
  const { name, ip_address, port, username, password, location, location_id, channel_count, installed_cameras, installed_channels, camera_names, protocol, onvif_port, rtsp_port, notes } = req.body;
  const dvr = db.prepare('SELECT * FROM dvr_devices WHERE id = ?').get(req.params.id);
  if (!dvr) return res.status(404).json({ error: 'DVR tidak ditemukan' });

  const scope = getUserScope(req.user.id);
  const isAdmin = req.user.role === 'superadmin' || req.user.role === 'admin' || scope.all;
  if (!isAdmin && dvr.location_id && !isLocationInScope(scope, dvr.location_id)) {
    return res.status(403).json({ error: 'Anda tidak memiliki akses untuk mengubah DVR di daerah ini' });
  }

  let finalLocationId = location_id !== undefined ? (location_id ? parseInt(location_id) : null) : dvr.location_id;
  let finalLocationName = location !== undefined ? (location ? location.trim() : '') : dvr.location;

  if (location !== undefined && location_id === undefined && finalLocationName) {
    const locRow = db.prepare('SELECT id, name FROM locations WHERE LOWER(TRIM(name)) = LOWER(TRIM(?)) LIMIT 1').get(finalLocationName);
    if (locRow) {
      finalLocationId = locRow.id;
      finalLocationName = locRow.name;
    }
  }

  if (!isAdmin && finalLocationId && !isLocationInScope(scope, finalLocationId)) {
    return res.status(403).json({ error: 'Anda tidak memiliki izin memindahkan DVR ke lokasi/daerah ini' });
  }

  const chCount = channel_count || dvr.channel_count;

  // Tentukan nilai installed_cameras (kolom lama, tetap dipakai buat tampilan ringkas) dari
  // installed_channels kalau form mengirimnya (checkbox per-channel); kalau tidak, pakai perilaku lama.
  let installedCamerasValue;
  let installedSet = null;
  if (Array.isArray(installed_channels)) {
    installedSet = new Set(installed_channels.map(n => parseInt(n)));
    installedCamerasValue = installedSet.size === chCount ? null : installedSet.size;
  } else {
    installedCamerasValue = installed_cameras !== undefined ? (installed_cameras === null || installed_cameras === '' ? null : installed_cameras) : dvr.installed_cameras;
  }

  db.prepare(`
    UPDATE dvr_devices SET name=?, ip_address=?, port=?, username=?, password=?, location=?, location_id=?, channel_count=?, installed_cameras=?, protocol=?, onvif_port=?, rtsp_port=?, notes=?
    WHERE id=?
  `).run(name || dvr.name, ip_address || dvr.ip_address, port || dvr.port,
    username || dvr.username, password || dvr.password,
    finalLocationName, finalLocationId, chCount,
    installedCamerasValue,
    protocol || dvr.protocol, onvif_port || dvr.onvif_port,
    rtsp_port || dvr.rtsp_port || 554,
    notes !== undefined ? (notes || null) : dvr.notes,
    req.params.id);

  // Hapus channel sisa jika channel_count diperkecil (mis. 32 -> 8)
  db.prepare('DELETE FROM cameras WHERE dvr_id = ? AND channel_no > ?').run(req.params.id, chCount);

  // Sinkronkan is_installed per channel kamera sesuai checkbox yang dicentang di form.
  // Channel yang belum punya baris kamera (mis. channel_count baru ditambah) dibuat di sini
  // dengan status centang dari form, supaya tidak muncul sebagai "terpasang" lewat ping berikutnya.
  if (installedSet) {
    const setInstalled = db.prepare('UPDATE cameras SET is_installed = ? WHERE dvr_id = ? AND channel_no = ?');
    const insertCam = db.prepare(`INSERT INTO cameras (dvr_id, channel_no, name, location, status, is_installed) VALUES (?, ?, ?, ?, 'unknown', ?)`);
    const locName = db.prepare('SELECT location FROM dvr_devices WHERE id = ?').get(req.params.id)?.location || '';
    for (let i = 1; i <= chCount; i++) {
      const flag = installedSet.has(i) ? 1 : 0;
      if (setInstalled.run(flag, req.params.id, i).changes === 0) {
        insertCam.run(req.params.id, i, `Kamera ${i}`, locName, flag);
      }
    }
  }

  // Sinkronkan nama kamera jika dikirim dari form
  if (camera_names && typeof camera_names === 'object') {
    const updateCamName = db.prepare('UPDATE cameras SET name = ? WHERE dvr_id = ? AND channel_no = ?');
    for (const [ch, cName] of Object.entries(camera_names)) {
      if (cName && typeof cName === 'string' && cName.trim()) {
        updateCamName.run(cName.trim(), req.params.id, parseInt(ch));
      }
    }
  }

  res.json({ message: 'DVR berhasil diperbarui' });
});

// DELETE /api/dvr/:id — hapus DVR (soft delete)
router.delete('/:id', authenticateToken, requireRole('superadmin'), (req, res) => {
  db.prepare('UPDATE dvr_devices SET is_active = 0 WHERE id = ?').run(req.params.id);
  db.prepare("INSERT INTO activity_logs (user_id, action, detail) VALUES (?, ?, ?)")
    .run(req.user.id, 'DELETE_DVR', `Hapus DVR ID: ${req.params.id}`);
  res.json({ message: 'DVR berhasil dihapus' });
});

// Helper: simpan info device (model/SN/firmware) dan storage HDD ke database
function saveDeviceInfoAndStorage(dvr, deviceInfo, storageDisks) {
  if (deviceInfo && (deviceInfo.model || deviceInfo.serial_number)) {
    try {
      db.prepare(`UPDATE dvr_devices SET model = ?, serial_number = ?, firmware_version = ? WHERE id = ?`)
        .run(deviceInfo.model, deviceInfo.serial_number, deviceInfo.firmware_version, dvr.id);
    } catch (err) {
      console.warn(`[DeviceInfo] Gagal update device info DVR ${dvr.id}:`, err.message);
    }
  }
  if (storageDisks && storageDisks.length > 0) {
    const upsert = db.prepare(`
      INSERT INTO dvr_storage (dvr_id, hdd_no, capacity_mb, free_space_mb, status, property)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(dvr_id, hdd_no) DO UPDATE SET
        capacity_mb=excluded.capacity_mb, free_space_mb=excluded.free_space_mb,
        status=excluded.status, property=excluded.property, updated_at=datetime('now','localtime')
    `);
    try {
      const saveMany = db.transaction((disks) => {
        for (const d of disks) {
          upsert.run(dvr.id, d.hdd_no, d.capacity_mb, d.free_space_mb, d.status, d.property);
        }
      });
      saveMany(storageDisks);
    } catch (err) {
      console.warn(`[Storage] Gagal update storage DVR ${dvr.id}:`, err.message);
    }
  }
}

// POST /api/dvr/:id/ping — cek status koneksi ke DVR + status tiap channel kamera + info device + HDD + Sinkronisasi Waktu
router.post('/:id/ping', authenticateToken, async (req, res) => {
  const dvr = db.prepare('SELECT * FROM dvr_devices WHERE id = ?').get(req.params.id);
  if (!dvr) return res.status(404).json({ error: 'DVR tidak ditemukan' });

  const result = await checkDVRStatus(dvr);
  const status = result.online ? 'online' : 'offline';

  // Kalau protokol baru saja terdeteksi otomatis, update objek dvr di memory
  // supaya pemanggilan dispatch berikutnya (channel, storage) pakai protokol yang benar
  if (result.detectedProtocol) {
    dvr.protocol = result.detectedProtocol;
  }

  db.prepare("UPDATE dvr_devices SET status = ?, last_error = ?, last_check = datetime('now','localtime') WHERE id = ?")
    .run(status, result.online ? null : (result.error || 'Gagal terhubung'), dvr.id);

  let channelsChecked = 0;
  let timeResult = null;

  if (result.online) {
    // Cek waktu jam DVR vs waktu server
    try {
      timeResult = await checkDVRTime(dvr);
      if (timeResult) {
        db.prepare(`
          UPDATE dvr_devices 
          SET device_time = ?, time_diff_seconds = ?, time_synced_at = datetime('now','localtime') 
          WHERE id = ?
        `).run(timeResult.localTime, timeResult.diffSeconds, dvr.id);
      }
    } catch (tErr) {
      console.warn(`[DVR Time] Gagal cek waktu DVR ${dvr.id}:`, tErr.message);
    }

    const channelResult = await checkChannelsStatusDispatch(dvr, result.cam);
    if (channelResult.success && channelResult.channels.length > 0) {
      // Catat transisi mati/nyala SEBELUM status baru ditulis, supaya bisa dibanding dengan status lama
      logCameraStatusTransitions(dvr.id, channelResult.channels.map(ch => ({ channel_no: ch.channel_no, newStatus: ch.online ? 'online' : 'offline' })));

      // Sinkronkan jumlah channel: tambahkan kamera baru jika DVR punya channel yang belum terdaftar
      const existingChannels = db.prepare('SELECT channel_no FROM cameras WHERE dvr_id = ?').all(dvr.id).map(c => c.channel_no);
      // Channel baru hasil deteksi belum pernah dicentang admin di form Edit DVR -> belum terpasang.
      const insertCam = db.prepare(`INSERT INTO cameras (dvr_id, channel_no, name, location, status, is_installed) VALUES (?, ?, ?, ?, ?, 0)`);
      const updateCam = db.prepare(`UPDATE cameras SET status = ? WHERE dvr_id = ? AND channel_no = ?`);

      const syncChannels = db.transaction((channels) => {
        for (const ch of channels) {
          const status = ch.online ? 'online' : 'offline';
          if (existingChannels.includes(ch.channel_no)) {
            updateCam.run(status, dvr.id, ch.channel_no);
          } else {
            insertCam.run(dvr.id, ch.channel_no, ch.name || `Kamera ${ch.channel_no}`, dvr.location, status);
          }
        }
      });
      syncChannels(channelResult.channels);

      // Update channel_count agar sesuai jumlah real & bersihkan channel berlebih
      if (channelResult.channels.length !== dvr.channel_count) {
        db.prepare('UPDATE dvr_devices SET channel_count = ? WHERE id = ?').run(channelResult.channels.length, dvr.id);
        const reported = channelResult.channels.map(c => c.channel_no);
        db.prepare(`DELETE FROM cameras WHERE dvr_id = ? AND channel_no NOT IN (${reported.map(() => '?').join(',')})`).run(dvr.id, ...reported);
      }
      channelsChecked = channelResult.channels.length;
    } else {
      // Endpoint channel tidak didukung firmware ini — fallback: anggap semua kamera ikut status DVR
      const chans = db.prepare('SELECT channel_no FROM cameras WHERE dvr_id = ?').all(dvr.id);
      logCameraStatusTransitions(dvr.id, chans.map(c => ({ channel_no: c.channel_no, newStatus: 'online' })));
      db.prepare(`UPDATE cameras SET status = 'online' WHERE dvr_id = ?`).run(dvr.id);
    }

    // Ambil & simpan info model/SN/firmware serta status HDD
    const storageResult = await checkStorageStatusDispatch(dvr);
    saveDeviceInfoAndStorage(dvr, result.info, storageResult.disks);
  } else {
    // DVR offline -> semua kamera otomatis offline
    const chans = db.prepare('SELECT channel_no FROM cameras WHERE dvr_id = ?').all(dvr.id);
    logCameraStatusTransitions(dvr.id, chans.map(c => ({ channel_no: c.channel_no, newStatus: 'offline' })));
    db.prepare(`UPDATE cameras SET status = 'offline' WHERE dvr_id = ?`).run(dvr.id);
  }

  const updatedDvr = db.prepare('SELECT * FROM dvr_devices WHERE id = ?').get(dvr.id);
  const disks = db.prepare('SELECT * FROM dvr_storage WHERE dvr_id = ?').all(dvr.id);

  res.json({ ...result, status, channelsChecked, dvr: publicDvr(updatedDvr), disks, timeSync: timeResult });
});

// POST /api/dvr/:id/sync-time — push konfigurasi NTP & TimeZone (GMT+8, DST off, NTP enabled) + verifikasi
router.post('/:id/sync-time', authenticateToken, async (req, res) => {
  const dvr = db.prepare('SELECT * FROM dvr_devices WHERE id = ?').get(req.params.id);
  if (!dvr) return res.status(404).json({ error: 'DVR tidak ditemukan' });

  const syncRes = await pushAndVerifyDvrTimeConfig(dvr, {}, {
    action: 'SINGLE_NTP_PUSH',
    userId: req.user?.id || null,
    username: req.user?.username || 'system'
  });

  if (!syncRes.success) {
    if (syncRes.offline) {
      dvrTimeSync.enqueueNtpRetry(dvr.id, null, req.user?.id, req.user?.username, dvrTimeSync.DEFAULT_NTP_CONFIG, syncRes.error, 3);
    }
    return res.status(400).json({
      error: `Gagal sinkronkan waktu: ${syncRes.error}`,
      offline: syncRes.offline,
      queuedForRetry: Boolean(syncRes.offline),
      verified: syncRes.verified
    });
  }

  const updatedDvr = db.prepare('SELECT * FROM dvr_devices WHERE id = ?').get(dvr.id);
  res.json({
    success: true,
    verified: syncRes.verified,
    protocol: syncRes.protocol,
    brand: syncRes.brand,
    message: 'Konfigurasi NTP (time.rcoid.com) & Time Zone GMT+8 berhasil dipush dan diverifikasi',
    dvr: publicDvr(updatedDvr),
    timeSync: {
      localTime: syncRes.after?.localTime,
      diffSeconds: syncRes.diffSeconds ?? 0,
      timeZone: syncRes.after?.timeZone,
      timeMode: syncRes.after?.timeMode,
      ntpServer: syncRes.after?.ntpServer
    }
  });
});

// Helper concurrency pool bersama untuk ping massal dan sync waktu massal
async function runWithConcurrency(items, concurrency, fn) {
  let index = 0;
  async function worker() {
    while (index < items.length) {
      const curIdx = index++;
      await fn(items[curIdx], curIdx);
    }
  }
  const workerCount = Math.min(concurrency, items.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
}

let syncTimeState = {
  isRunning: false,
  total: 0,
  completed: 0,
  success: 0,
  failed: 0
};

// =============================================
//  SYNC WAKTU SEMUA DVR (paralel, prioritas yang error/selisih besar)
// =============================================
async function syncTimeAllDevices() {
  if (syncTimeState.isRunning) {
    console.log('[Sync-Time] Proses sync waktu sudah berjalan, abaikan duplikat.');
    return { total: syncTimeState.total, success: syncTimeState.success, failed: syncTimeState.failed, skipped: 0, alreadyRunning: true };
  }

  // Prioritaskan DVR yang selisih waktunya besar (> 5 menit / > 15 detik) atau belum pernah dicek
  const devices = db.prepare(`
    SELECT * FROM dvr_devices
    WHERE is_active = 1 AND status = 'online'
      AND ip_address IS NOT NULL AND ip_address != '' AND ip_address != '0.0.0.0'
    ORDER BY
      CASE
        WHEN time_diff_seconds IS NULL THEN 0
        WHEN ABS(time_diff_seconds) > 300 THEN 1
        WHEN ABS(time_diff_seconds) > 15 THEN 2
        ELSE 3
      END,
      ABS(COALESCE(time_diff_seconds, 999999)) DESC,
      id ASC
  `).all();

  syncTimeState = {
    isRunning: true,
    total: devices.length,
    completed: 0,
    success: 0,
    failed: 0
  };
  const results = [];

  try {
    await runWithConcurrency(devices, 15, async (dvr) => {
      try {
        const syncRes = await setDVRTimeToServer(dvr);
        if (syncRes.success) {
          const timeResult = await checkDVRTime(dvr);
          if (timeResult) {
            db.prepare(`
              UPDATE dvr_devices
              SET device_time = ?, time_diff_seconds = ?, time_synced_at = datetime('now','localtime')
              WHERE id = ?
            `).run(timeResult.localTime, timeResult.diffSeconds, dvr.id);
            results.push({ id: dvr.id, name: dvr.name, success: true, mode: syncRes.mode, diff: timeResult.diffSeconds });
          } else {
            db.prepare(`
              UPDATE dvr_devices
              SET device_time = ?, time_diff_seconds = 0, time_synced_at = datetime('now','localtime')
              WHERE id = ?
            `).run(syncRes.syncedTime, dvr.id);
            results.push({ id: dvr.id, name: dvr.name, success: true, mode: syncRes.mode, diff: 0 });
          }
          syncTimeState.success++;
        } else {
          syncTimeState.failed++;
          results.push({ id: dvr.id, name: dvr.name, success: false, error: syncRes.error });
        }
      } catch (err) {
        syncTimeState.failed++;
        results.push({ id: dvr.id, name: dvr.name, success: false, error: err.message });
        console.warn(`[Sync-Time] Gagal sync DVR ${dvr.id} (${dvr.name}):`, err.message);
      } finally {
        syncTimeState.completed++;
      }
    });
  } finally {
    syncTimeState.isRunning = false;
  }

  const skipped = db.prepare(`SELECT count(*) as c FROM dvr_devices WHERE is_active=1 AND status != 'online'`).get().c;
  console.log(`[Sync-Time] Selesai: ${syncTimeState.success} berhasil, ${syncTimeState.failed} gagal, ${skipped} DVR offline dilewati.`);
  return { total: devices.length, success: syncTimeState.success, failed: syncTimeState.failed, skipped, results };
}

// Ekspor supaya bisa dipanggil dari server.js (scheduler cron 10 menit & retry queue)
router.syncTimeAllDevices = syncTimeAllDevices;
router.processNtpRetryQueue = dvrTimeSync.processNtpRetryQueue;

// GET /api/dvr/sync-time-all/status — pantau progress sync waktu
router.get('/sync-time-all/status', authenticateToken, (req, res) => {
  res.json(syncTimeState);
});

// POST /api/dvr/sync-time-all — sinkronkan waktu semua DVR yang online (dipanggil manual dari UI)
router.post('/sync-time-all', authenticateToken, requirePermission('canManageDvr'), async (req, res) => {
  if (syncTimeState.isRunning) {
    return res.json({
      message: `Sinkronisasi waktu sedang berjalan (${syncTimeState.completed}/${syncTimeState.total})...`,
      alreadyRunning: true,
      total: syncTimeState.total
    });
  }
  const onlineCount = db.prepare(`SELECT count(*) as c FROM dvr_devices WHERE is_active=1 AND status='online' AND ip_address != '0.0.0.0'`).get().c;
  res.json({
    message: `Memulai sinkronisasi waktu paralel untuk ${onlineCount} DVR online (prioritas selisih/error)...`,
    total: onlineCount,
    alreadyRunning: false
  });

  // Jalankan di background agar HTTP response tidak timeout
  syncTimeAllDevices().catch(err => console.error('[Sync-Time-All] Error:', err.message));
});

// GET /api/dvr/time-status — ringkasan status sinkronisasi waktu seluruh DVR aktif
router.get('/time-status', authenticateToken, (req, res) => {
  const sf = dvrScopeFilter(req.user.id);
  const rows = db.prepare(`
    SELECT
      d.id, d.name, d.ip_address, d.status, d.protocol, d.model,
      d.device_time, d.time_diff_seconds, d.time_synced_at,
      d.ntp_server, d.time_zone, d.time_mode, d.ntp_verified_at
    FROM dvr_devices d
    WHERE d.is_active = 1 AND ${sf.sql}
    ORDER BY
      CASE WHEN d.time_diff_seconds IS NULL THEN 1 ELSE 0 END,
      ABS(COALESCE(d.time_diff_seconds, 0)) DESC
  `).all(...sf.params);

  const online = rows.filter(r => r.status === 'online').length;
  const synced = rows.filter(r => r.time_diff_seconds !== null && Math.abs(r.time_diff_seconds) <= 15).length;
  const drifted = rows.filter(r => r.time_diff_seconds !== null && Math.abs(r.time_diff_seconds) > 15).length;
  const unknown = rows.filter(r => r.time_diff_seconds === null).length;

  res.json({
    summary: { total: rows.length, online, synced, drifted, unknown },
    devices: rows
  });
});

// GET /api/dvr/bandwidth-stats — total bandwidth in/out web app per hari
const { getDailyBandwidthStats } = require('../lib/bandwidthTracker');
router.get('/bandwidth-stats', authenticateToken, (req, res) => {
  const days = Math.min(Math.max(parseInt(req.query.days, 10) || 7, 1), 90);
  res.json(getDailyBandwidthStats(days));
});

// =============================================
//  BULK PUSH KONFIGURASI NTP & TIME ZONE TERPUSAT
// =============================================

// POST /api/dvr/ntp-bulk-push — push konfigurasi NTP & TimeZone ke banyak/seluruh DVR
router.post('/ntp-bulk-push', authenticateToken, requirePermission('canManageDvr'), async (req, res) => {
  const {
    scope = 'all', // 'all' | 'online' | 'offline' | 'selected'
    dvr_ids = [],
    region_id = null,
    ntp_server = dvrTimeSync.DEFAULT_NTP_CONFIG.ntpServer,
    ntp_port = dvrTimeSync.DEFAULT_NTP_CONFIG.ntpPort,
    auto_retry_offline = true,
    max_retries = 3
  } = req.body || {};

  // Validasi input agar aman
  const cleanServer = String(ntp_server || '').trim() || dvrTimeSync.DEFAULT_NTP_CONFIG.ntpServer;
  const cleanPort = parseInt(ntp_port, 10) || 123;
  if (cleanPort < 1 || cleanPort > 65535) {
    return res.status(400).json({ error: 'NTP Port harus antara 1 - 65535' });
  }

  let sql = `
    SELECT d.*
    FROM dvr_devices d
    LEFT JOIN locations loc ON loc.id = d.location_id
    LEFT JOIN areas ar ON ar.id = loc.area_id
    WHERE d.is_active = 1
      AND d.ip_address IS NOT NULL AND d.ip_address != '' AND d.ip_address != '0.0.0.0'
  `;
  const params = [];

  if (scope === 'selected' && Array.isArray(dvr_ids) && dvr_ids.length > 0) {
    const cleanIds = dvr_ids.map(id => parseInt(id, 10)).filter(Boolean);
    if (cleanIds.length === 0) return res.status(400).json({ error: 'Daftar DVR tidak valid' });
    sql += ` AND d.id IN (${cleanIds.map(() => '?').join(',')})`;
    params.push(...cleanIds);
  } else if (scope === 'online') {
    sql += ` AND d.status = 'online'`;
  } else if (scope === 'offline') {
    sql += ` AND d.status != 'online'`;
  }

  if (region_id) {
    sql += ` AND ar.region_id = ?`;
    params.push(parseInt(region_id, 10));
  }

  const sf = dvrScopeFilter(req.user.id);
  sql += ` AND ${sf.sql}`;
  params.push(...sf.params);

  sql += ` ORDER BY CASE WHEN d.status = 'online' THEN 0 ELSE 1 END, d.id ASC`;
  const devices = db.prepare(sql).all(...params);

  if (devices.length === 0) {
    return res.status(400).json({ error: 'Tidak ada DVR aktif yang memenuhi kriteria' });
  }

  const job = await dvrTimeSync.startBulkNtpPush({
    devices,
    config: {
      ntpServer: cleanServer,
      ntpPort: cleanPort,
      posixTimeZone: dvrTimeSync.DEFAULT_NTP_CONFIG.posixTimeZone,
      onvifTimeZone: dvrTimeSync.DEFAULT_NTP_CONFIG.onvifTimeZone,
      dstEnabled: false,
      ntpEnabled: true
    },
    user: { id: req.user.id, username: req.user.username },
    autoRetryOffline: Boolean(auto_retry_offline),
    maxRetries: Math.min(Math.max(parseInt(max_retries, 10) || 3, 1), 10)
  });

  if (job.alreadyRunning) {
    return res.status(409).json({
      error: `Bulk push NTP sedang berjalan (${job.state.completed}/${job.state.total})`,
      alreadyRunning: true,
      state: job.state
    });
  }

  res.json({
    message: `Bulk push NTP (${cleanServer}:${cleanPort}, GMT+8 WITA, DST Disabled) dimulai untuk ${devices.length} DVR`,
    alreadyRunning: false,
    jobId: job.state.jobId,
    total: devices.length,
    config: job.state.config
  });
});

// GET /api/dvr/ntp-bulk-push/status — status & hasil per perangkat bulk push NTP
router.get('/ntp-bulk-push/status', authenticateToken, (req, res) => {
  res.json(dvrTimeSync.getBulkNtpStatus());
});

// GET /api/dvr/ntp-retry-queue — daftar antrian auto-retry DVR offline
router.get('/ntp-retry-queue', authenticateToken, (req, res) => {
  const sf = dvrScopeFilter(req.user.id);
  const rows = db.prepare(`
    SELECT q.*, d.name as dvr_name, d.ip_address, d.model, d.protocol, d.status as dvr_status
    FROM ntp_retry_queue q
    INNER JOIN dvr_devices d ON d.id = q.dvr_id
    WHERE ${sf.sql}
    ORDER BY
      CASE q.status WHEN 'pending' THEN 0 WHEN 'exhausted' THEN 1 ELSE 2 END,
      q.updated_at DESC
    LIMIT 200
  `).all(...sf.params);
  res.json(rows);
});

// POST /api/dvr/ntp-retry-queue/process — jalankan proses retry secara manual sekarang
router.post('/ntp-retry-queue/process', authenticateToken, requirePermission('canManageDvr'), async (req, res) => {
  // Paksa semua item pending agar langsung due saat dipicu manual
  db.prepare(`UPDATE ntp_retry_queue SET next_retry_at = datetime('now','localtime') WHERE status = 'pending'`).run();
  const result = await dvrTimeSync.processNtpRetryQueue();
  res.json({ message: `Retry diproses: ${result.processed} perangkat (${result.succeeded} berhasil, ${result.failed} gagal)`, ...result });
});

// DELETE /api/dvr/ntp-retry-queue/:id — hapus item dari antrian retry
router.delete('/ntp-retry-queue/:queueId', authenticateToken, requirePermission('canManageDvr'), (req, res) => {
  const item = db.prepare(`SELECT dvr_id FROM ntp_retry_queue WHERE id = ?`).get(req.params.queueId);
  if (!item || !canAccessDvr(req.user.id, item.dvr_id)) {
    return res.status(404).json({ error: 'Item antrian tidak ditemukan' });
  }
  db.prepare(`DELETE FROM ntp_retry_queue WHERE id = ?`).run(req.params.queueId);
  res.json({ message: 'Item antrian retry dihapus' });
});

// GET /api/dvr/ntp-audit-logs — riwayat audit perubahan konfigurasi NTP & Time Zone
router.get('/ntp-audit-logs', authenticateToken, (req, res) => {
  const limit = Math.min(parseInt(req.query.limit, 10) || 100, 500);
  const dvrId = req.query.dvr_id ? parseInt(req.query.dvr_id, 10) : null;
  const status = req.query.status || null;

  const sf = dvrScopeFilter(req.user.id);
  const conds = [];
  const params = [];
  if (!sf.all) { conds.push(`dvr_id IN (SELECT d.id FROM dvr_devices d WHERE ${sf.sql})`); params.push(...sf.params); }
  if (dvrId) { conds.push('dvr_id = ?'); params.push(dvrId); }
  if (status) { conds.push('status = ?'); params.push(status); }

  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
  const logs = db.prepare(`
    SELECT * FROM ntp_audit_logs
    ${where}
    ORDER BY created_at DESC, id DESC
    LIMIT ?
  `).all(...params, limit);

  res.json(logs);
});

// =============================================
//  PING SEMUA DVR: PARALEL DENGAN PROGRESS TRACKING
// =============================================

let pingAllState = {
  isRunning: false,
  total: 0,
  completed: 0,
  online: 0,
  offline: 0,
  startedAt: null,
  finishedAt: null
};

// Helper: ping 1 unit DVR fisik secara lengkap
async function pingSingleDevice(dvr, syncTime = true) {
  // Jika IP kosong atau 0.0.0.0, langsung set offline tanpa buang waktu socket timeout
  if (!dvr.ip_address || dvr.ip_address === '0.0.0.0' || !dvr.ip_address.includes('.')) {
    db.prepare("UPDATE dvr_devices SET status = 'offline', last_error = 'IP belum diisi', last_check = datetime('now','localtime') WHERE id = ?").run(dvr.id);
    db.prepare("UPDATE cameras SET status = 'offline' WHERE dvr_id = ?").run(dvr.id);
    return { online: false, error: 'IP belum diisi' };
  }

  try {
    const result = await checkDVRStatus(dvr);
    const status = result.online ? 'online' : 'offline';

    if (result.detectedProtocol) {
      dvr.protocol = result.detectedProtocol;
    }

    db.prepare("UPDATE dvr_devices SET status = ?, last_error = ?, last_check = datetime('now','localtime') WHERE id = ?")
      .run(status, result.online ? null : (result.error || 'Gagal terhubung'), dvr.id);

    if (result.online) {
      if (syncTime) {
        try {
          await setDVRTimeToServer(dvr);
        } catch (sErr) {
          console.warn(`[Sync-Time] Kendala saat sinkron waktu DVR ${dvr.id}:`, sErr.message);
        }
      }

      try {
        const timeResult = await checkDVRTime(dvr);
        if (timeResult) {
          db.prepare(`
            UPDATE dvr_devices 
            SET device_time = ?, time_diff_seconds = ?, time_synced_at = datetime('now','localtime') 
            WHERE id = ?
          `).run(timeResult.localTime, timeResult.diffSeconds, dvr.id);
        }
      } catch (tErr) { }

      try {
        const channelResult = await checkChannelsStatusDispatch(dvr, result.cam);
        if (channelResult.success && channelResult.channels.length > 0) {
          logCameraStatusTransitions(dvr.id, channelResult.channels.map(ch => ({ channel_no: ch.channel_no, newStatus: ch.online ? 'online' : 'offline' })));
          const updateCam = db.prepare(`UPDATE cameras SET status = ? WHERE dvr_id = ? AND channel_no = ?`);
          const updateMany = db.transaction((channels) => {
            for (const ch of channels) {
              updateCam.run(ch.online ? 'online' : 'offline', dvr.id, ch.channel_no);
            }
          });
          updateMany(channelResult.channels);
        } else {
          const chans = db.prepare('SELECT channel_no FROM cameras WHERE dvr_id = ?').all(dvr.id);
          logCameraStatusTransitions(dvr.id, chans.map(c => ({ channel_no: c.channel_no, newStatus: 'online' })));
          db.prepare(`UPDATE cameras SET status = 'online' WHERE dvr_id = ?`).run(dvr.id);
        }
      } catch (chErr) { }

      try {
        const storageResult = await checkStorageStatusDispatch(dvr);
        saveDeviceInfoAndStorage(dvr, result.info, storageResult.disks);
      } catch (stErr) { }
    } else {
      const chans = db.prepare('SELECT channel_no FROM cameras WHERE dvr_id = ?').all(dvr.id);
      logCameraStatusTransitions(dvr.id, chans.map(c => ({ channel_no: c.channel_no, newStatus: 'offline' })));
      db.prepare(`UPDATE cameras SET status = 'offline' WHERE dvr_id = ?`).run(dvr.id);
    }
    return result;
  } catch (dvrErr) {
    console.warn(`[Ping-DVR] Kendala saat cek DVR ${dvr.id} (${dvr.name}):`, dvrErr.message);
    return { online: false, error: dvrErr.message };
  }
}

// POST /api/dvr/ping-all — cek status semua DVR secara paralel + sinkronkan waktu
// syncTime: boolean (default true)
// regionId: opsional, jika ingin ping wilayah tertentu saja
// onlyOffline: boolean, jika true hanya cek DVR yang offline/unknown
// userId: bila diisi (dipicu dari UI), hanya DVR dalam scope user tsb yang dicek. Cron memanggil tanpa userId = semua DVR.
async function pingAllDevices(syncTime = true, regionId = null, onlyOffline = false, userId = null) {
  if (pingAllState.isRunning) {
    console.log('[Ping-All] Pengecekan massal sedang berjalan, abaikan pemicu duplikat.');
    return { total: pingAllState.total, alreadyRunning: true };
  }

  let sql = `
    SELECT d.* FROM dvr_devices d
    LEFT JOIN locations loc ON loc.id = d.location_id
    LEFT JOIN areas ar ON ar.id = loc.area_id
    WHERE d.is_active = 1
  `;
  const params = [];
  if (regionId) {
    sql += ` AND ar.region_id = ?`;
    params.push(regionId);
  }
  if (onlyOffline) {
    sql += ` AND (d.status = 'offline' OR d.status = 'unknown' OR d.status IS NULL)`;
  }
  if (userId) {
    const sf = dvrScopeFilter(userId);
    sql += ` AND ${sf.sql}`;
    params.push(...sf.params);
  }
  // PRIORITAS ERROR:
  // 0 = offline (IP valid), 1 = unknown/null, 2 = online tapi ada HDD/kamera/waktu error, 3 = online normal, 4 = IP placeholder (0.0.0.0)
  sql += ` ORDER BY
    CASE
      WHEN d.ip_address IS NULL OR d.ip_address = '' OR d.ip_address = '0.0.0.0' THEN 4
      WHEN d.status = 'offline' THEN 0
      WHEN d.status IS NULL OR d.status = 'unknown' THEN 1
      WHEN EXISTS (SELECT 1 FROM dvr_storage s WHERE s.dvr_id = d.id AND s.status NOT IN ('ok', 'notexist'))
        OR EXISTS (SELECT 1 FROM cameras c WHERE c.dvr_id = d.id AND c.is_installed = 1 AND c.status = 'offline')
        OR (d.time_diff_seconds IS NOT NULL AND ABS(d.time_diff_seconds) > 300) THEN 2
      ELSE 3
    END,
    COALESCE(d.last_check, '1970-01-01') ASC,
    d.id ASC`;

  const devices = db.prepare(sql).all(...params);

  pingAllState = {
    isRunning: true,
    total: devices.length,
    completed: 0,
    online: 0,
    offline: 0,
    startedAt: new Date().toISOString(),
    finishedAt: null
  };

  try {
    await runWithConcurrency(devices, 15, async (dvr) => {
      try {
        const res = await pingSingleDevice(dvr, syncTime);
        if (res && res.online) {
          pingAllState.online++;
        } else {
          pingAllState.offline++;
        }
      } catch (e) {
        pingAllState.offline++;
      } finally {
        pingAllState.completed++;
      }
    });
  } finally {
    pingAllState.isRunning = false;
    pingAllState.finishedAt = new Date().toISOString();
  }

  return {
    total: devices.length,
    online: pingAllState.online,
    offline: pingAllState.offline
  };
}

// GET /api/dvr/ping-all/status — pantau progress ping semua DVR secara real-time
router.get('/ping-all/status', authenticateToken, (req, res) => {
  res.json(pingAllState);
});

router.post('/ping-all', authenticateToken, async (req, res) => {
  const syncTime = req.body?.syncTime !== false; // Default true
  const regionId = req.body?.region_id || null;
  const onlyOffline = req.body?.only_offline === true;

  if (pingAllState.isRunning) {
    return res.json({
      message: `Pengecekan sedang berjalan (${pingAllState.completed}/${pingAllState.total})...`,
      alreadyRunning: true,
      progress: pingAllState
    });
  }

  let countSql = `
    SELECT COUNT(*) as c FROM dvr_devices d
    LEFT JOIN locations loc ON loc.id = d.location_id
    LEFT JOIN areas ar ON ar.id = loc.area_id
    WHERE d.is_active = 1
  `;
  const countParams = [];
  if (regionId) {
    countSql += ` AND ar.region_id = ?`;
    countParams.push(regionId);
  }
  if (onlyOffline) {
    countSql += ` AND (d.status = 'offline' OR d.status = 'unknown' OR d.status IS NULL)`;
  }
  const sf = dvrScopeFilter(req.user.id);
  countSql += ` AND ${sf.sql}`;
  countParams.push(...sf.params);
  const totalCount = db.prepare(countSql).get(...countParams).c;

  res.json({
    message: onlyOffline
      ? `Memulai pengecekan untuk ${totalCount} DVR yang sedang offline...`
      : `Memulai pengecekan untuk ${totalCount} DVR (prioritas DVR offline)...`,
    total: totalCount,
    alreadyRunning: false
  });

  // Proses di background
  pingAllDevices(syncTime, regionId, onlyOffline, req.user.id).catch(err => {
    console.error('[Ping-All] Error in background execution:', err.message);
  });
});

// Expose fungsi ini supaya bisa dipanggil dari server.js (scheduler cron)
router.pingAllDevices = pingAllDevices;
router.pingSingleDevice = pingSingleDevice;
router.startMjpegStream = startMjpegStream;
router.buildRtspUrls = buildRtspUrls;
router.checkDVRStatus = checkDVRStatus;
// Dipakai routes/acs.js (Access Control Hikvision) untuk request ISAPI dengan Basic/Digest auth.
router.isapiRequest = isapiRequest;

// =============================================
//  CEK TANGGAL REKAMAN / RETENSI HDD DVR (TANPA AMBIL VIDEO)
// =============================================

// searchID WAJIB unik per pencarian. DVR Hikvision menyimpan hasil pencarian per searchID dan
// mengembalikan hasil lama bila ID yang sama dipakai lagi. Dulu ID-nya konstan, sehingga pencarian
// "rekaman terbaru" menerima hasil cache pencarian "rekaman terawal" -> retensi terbaca cuma 1 hari.
function buildContentSearchXml(trackId, startIso, endIso, maxResults = 1, position = 0) {
  return `<?xml version="1.0" encoding="utf-8"?>
<CMSearchDescription>
  <searchID>${crypto.randomUUID().toUpperCase()}</searchID>
  <trackList><trackID>${trackId}</trackID></trackList>
  <timeSpanList><timeSpan><startTime>${startIso}</startTime><endTime>${endIso}</endTime></timeSpan></timeSpanList>
  <maxResults>${maxResults}</maxResults>
  <searchResultPostion>${position}</searchResultPostion>
  <metadataList><metadataDescriptor>//recordType.meta.std-cgi.com</metadataDescriptor></metadataList>
</CMSearchDescription>`;
}

function extractAllTimeSpans(xml) {
  if (!xml || typeof xml !== 'string') return [];
  const matches = [];
  const regex = /<timeSpan>\s*<startTime>([^<]+)<\/startTime>\s*<endTime>([^<]+)<\/endTime>\s*<\/timeSpan>/gi;
  let m;
  while ((m = regex.exec(xml)) !== null) {
    matches.push({ startTime: m[1].trim(), endTime: m[2].trim() });
  }
  return matches;
}

// ContentMgmt/search berat bagi DVR kecil: satu pencarian bisa >5 dtk, dan beberapa pencarian
// paralel membuat semuanya timeout. Karena itu timeout longgar + pencarian per DVR dijalankan berurutan.
const SEARCH_TIMEOUT_MS = 15000;

// Satu halaman hasil ContentMgmt/search. more = DVR masih punya hasil berikutnya (responseStatusStrg MORE).
async function searchRecordingPage(dvr, trackId, startIso, endIso, maxResults, position) {
  const body = buildContentSearchXml(trackId, startIso, endIso, maxResults, position);
  let xml;
  if (dvr.protocol === 'psia') {
    const url = `http://${dvr.ip_address}:${dvr.port}/PSIA/ContentMgmt/search`;
    const resp = await axios.post(url, body, {
      auth: { username: dvr.username, password: dvr.password },
      timeout: SEARCH_TIMEOUT_MS,
      insecureHTTPParser: true,
      httpAgent: dvrHttpAgent,
      headers: { 'Content-Type': 'application/xml', 'Accept': 'application/xml' },
      responseType: 'text'
    });
    xml = resp.data;
  } else {
    xml = await isapiRequest(dvr, '/ISAPI/ContentMgmt/search', SEARCH_TIMEOUT_MS, 'POST', body);
  }
  const status = (extractXmlValue(String(xml || ''), 'responseStatusStrg') || '').toUpperCase();
  return { spans: extractAllTimeSpans(xml), more: status === 'MORE' };
}

async function searchRecordingTrack(dvr, trackId, startIso, endIso, maxResults = 1) {
  return (await searchRecordingPage(dvr, trackId, startIso, endIso, maxResults, 0)).spans;
}

const toIsoSec = (d) => d.toISOString().replace(/\.\d{3}Z$/, 'Z');

function retentionDaysBetween(startTime, endTime) {
  const s = new Date(startTime);
  const e = new Date(endTime);
  if (isNaN(s.getTime()) || isNaN(e.getTime())) return 0;
  return Math.max(1, Math.ceil((e.getTime() - s.getTime()) / 86400000));
}

const spanTime = (s) => new Date(s).getTime() || 0;

// Rentang rekaman 1 track (1 kamera): span paling awal sejak 2018, lalu span terakhir dari
// jendela terkecil yang berisi rekaman (6 jam / 1 / 3 / 30 hari terakhir). Jendela kecil dicoba dulu
// supaya span terbaru tidak terpotong maxResults pada DVR yang merekam per-event (banyak span pendek).
// Urutan hasil dari DVR tidak dijamin, jadi ambil min(start) & max(end) dari semua span.
// null = tidak ada rekaman. Error request dilempar ke pemanggil.
async function checkTrackRecordingRange(dvr, trackId, now) {
  const futureIso = toIsoSec(new Date(now.getTime() + 86400000));
  const first = await searchRecordingTrack(dvr, trackId, '2018-01-01T00:00:00Z', futureIso, 1);
  if (!first.length) return null;

  let start = first[0].startTime;
  let end = first[0].endTime;
  for (const s of first) {
    if (spanTime(s.startTime) < spanTime(start)) start = s.startTime;
    if (spanTime(s.endTime) > spanTime(end)) end = s.endTime;
  }

  // Error di sini dilempar: kalau ditelan, "end" tertinggal di span terawal dan retensi tersimpan 1 hari.
  for (const hoursBack of [6, 24, 72, 720]) {
    const recentIso = toIsoSec(new Date(now.getTime() - hoursBack * 3600000));
    const spans = await searchRecordingTrack(dvr, trackId, recentIso, futureIso, 50);
    if (spans.length > 0) {
      for (const s of spans) if (spanTime(s.endTime) > spanTime(end)) end = s.endTime;
      break;
    }
  }
  return { start, end, days: retentionDaysBetween(start, end) };
}

// ---------- Kalender rekaman per kamera (per bulan) ----------

// ISAPI/PSIA dailyDistribution: 1 request per kamera per bulan -> daftar tanggal yang punya rekaman.
// Return Set tanggal (1..31), atau null bila respons tidak berisi <dayList> (format tidak dikenal).
async function trackDailyDistribution(dvr, trackId, year, month) {
  const body = `<?xml version="1.0" encoding="utf-8"?><trackDailyParam><year>${year}</year><monthOfYear>${month}</monthOfYear></trackDailyParam>`;
  const prefix = dvr.protocol === 'psia' ? '/PSIA' : '/ISAPI';
  const xml = await isapiRequest(dvr, `${prefix}/ContentMgmt/record/tracks/${trackId}/dailyDistribution`, 8000, 'POST', body);
  if (typeof xml !== 'string' || !/<dayList/i.test(xml)) return null;
  const days = new Set();
  const dayRe = /<day>([\s\S]*?)<\/day>/gi;
  let m;
  while ((m = dayRe.exec(xml)) !== null) {
    const dom = parseInt(extractXmlValue(m[1], 'dayOfMonth'), 10);
    if (dom && /^true$/i.test(extractXmlValue(m[1], 'record') || '')) days.add(dom);
  }
  return days;
}

// Fallback untuk DVR tanpa dailyDistribution: cari 1 span per hari lewat ContentMgmt/search.
// Waktu ditulis sebagai jam lokal DVR (DVR Hikvision memperlakukan waktu pencarian sebagai jam lokal).
// Fallback bila dailyDistribution tidak didukung: cari semua span rekaman sebulan (berhalaman),
// lalu tandai setiap tanggal yang dilewati span. Tanggal diambil dari teks waktu milik DVR sendiri
// (Hikvision memakai jam lokal DVR walau berakhiran "Z"), jadi tidak ada konversi zona waktu.
async function trackDaysBySearch(dvr, trackId, year, month, lastDay) {
  const pad = (n) => String(n).padStart(2, '0');
  const monthKey = `${year}-${pad(month)}`;
  const nextMonth = month === 12 ? `${year + 1}-01` : `${year}-${pad(month + 1)}`;
  const PAGE = 50;
  const MAX_PAGES = 40; // batas aman: 2000 span/bulan/kamera

  const days = new Set();
  for (let page = 0; page < MAX_PAGES; page++) {
    const { spans, more } = await searchRecordingPage(dvr, trackId, `${monthKey}-01T00:00:00Z`, `${nextMonth}-01T00:00:00Z`, PAGE, page * PAGE);
    for (const sp of spans) {
      const startDate = sp.startTime.slice(0, 10);
      const endDate = sp.endTime.slice(0, 10);
      for (let d = 1; d <= lastDay; d++) {
        const date = `${monthKey}-${pad(d)}`;
        if (date >= startDate && date <= endDate) days.add(d);
      }
    }
    if (!more || spans.length === 0) break;
  }
  return days;
}

const isUnsupportedErr = (e) => [400, 403, 404, 405, 501].includes(e?.response?.status);

// Cek rentang rekaman tiap kamera terpasang pada 1 DVR, simpan per kamera di tabel cameras,
// lalu simpan ringkasan DVR (rekaman terawal s/d terakhir dari semua kamera) di dvr_devices.
async function checkDVRRecordingRange(dvr) {
  if (dvr.status !== 'online') {
    return { success: false, error: 'DVR sedang offline' };
  }
  if (dvr.protocol === 'onvif') {
    return { success: false, error: 'Protokol ONVIF tidak mendukung cek riwayat rekaman' };
  }

  const cams = db.prepare('SELECT channel_no FROM cameras WHERE dvr_id = ? AND is_installed = 1 ORDER BY channel_no').all(dvr.id);
  if (!cams.length) {
    return { success: false, error: 'Tidak ada kamera terpasang pada DVR ini' };
  }

  const now = new Date();
  const saveCam = db.prepare(`
    UPDATE cameras
    SET recording_start_at = ?, recording_end_at = ?, retention_days = ?, retention_checked_at = datetime('now','localtime')
    WHERE dvr_id = ? AND channel_no = ?
  `);

  const results = [];
  let unsupported = 0;
  await runWithConcurrency(cams, 1, async (cam) => {
    try {
      const r = await checkTrackRecordingRange(dvr, cam.channel_no * 100 + 1, now);
      saveCam.run(r ? r.start : null, r ? r.end : null, r ? r.days : 0, dvr.id, cam.channel_no);
      results.push({ channel_no: cam.channel_no, hasRecording: !!r, recording_start_at: r?.start ?? null, recording_end_at: r?.end ?? null, retention_days: r?.days ?? 0 });
    } catch (e) {
      // Gagal request: data kamera lama dibiarkan, jangan ditimpa "tidak ada rekaman".
      if (e.response && (e.response.status === 404 || e.response.status === 501)) unsupported++;
      results.push({ channel_no: cam.channel_no, error: e.message });
    }
  });
  results.sort((a, b) => a.channel_no - b.channel_no);

  if (unsupported === cams.length) {
    return { success: false, error: 'DVR tidak mendukung ContentMgmt/search' };
  }
  const checked = results.filter((r) => !r.error);
  if (!checked.length) {
    return { success: false, error: 'Gagal cek rekaman semua kamera' };
  }

  const withRec = checked.filter((r) => r.hasRecording);
  let earliestStart = null;
  let latestEnd = null;
  for (const r of withRec) {
    if (!earliestStart || new Date(r.recording_start_at) < new Date(earliestStart)) earliestStart = r.recording_start_at;
    if (!latestEnd || new Date(r.recording_end_at) > new Date(latestEnd)) latestEnd = r.recording_end_at;
  }
  const retentionDays = earliestStart ? retentionDaysBetween(earliestStart, latestEnd) : 0;

  db.prepare(`
    UPDATE dvr_devices
    SET recording_start_at = ?, recording_end_at = ?, retention_days = ?, retention_checked_at = datetime('now','localtime')
    WHERE id = ?
  `).run(earliestStart, latestEnd, retentionDays, dvr.id);

  return {
    success: true,
    hasRecording: withRec.length > 0,
    recording_start_at: earliestStart,
    recording_end_at: latestEnd,
    retention_days: retentionDays,
    cameras_total: cams.length,
    cameras_with_recording: withRec.length,
    cameras_failed: results.length - checked.length,
    cameras: results
  };
}

let checkRecordingState = {
  isRunning: false,
  total: 0,
  completed: 0,
  success: 0,
  failed: 0
};

// POST /api/dvr/:id/check-recording — cek rentang tanggal rekaman 1 DVR
router.post('/:id/check-recording', authenticateToken, async (req, res) => {
  const dvr = db.prepare('SELECT * FROM dvr_devices WHERE id = ? AND is_active = 1').get(req.params.id);
  if (!dvr) return res.status(404).json({ error: 'DVR tidak ditemukan' });

  try {
    const result = await checkDVRRecordingRange(dvr);
    if (!result.success) {
      return res.status(400).json({ error: result.error || 'Gagal cek rekaman DVR' });
    }
    const updatedDvr = db.prepare('SELECT * FROM dvr_devices WHERE id = ?').get(dvr.id);
    res.json({ ...result, dvr: publicDvr(updatedDvr) });
  } catch (err) {
    res.status(502).json({ error: `Gagal cek rekaman: ${err.message}` });
  }
});

// GET /api/dvr/:id/recording-calendar?month=YYYY-MM — tanggal yang punya rekaman per kamera terpasang.
// Default bulan berjalan. Tanggal setelah hari ini tidak dicek.
router.get('/:id/recording-calendar', authenticateToken, async (req, res) => {
  const dvr = db.prepare('SELECT * FROM dvr_devices WHERE id = ? AND is_active = 1').get(req.params.id);
  if (!dvr) return res.status(404).json({ error: 'DVR tidak ditemukan' });
  if (dvr.status !== 'online') return res.status(400).json({ error: 'DVR sedang offline, kalender rekaman tidak bisa dibaca' });
  if (dvr.protocol === 'onvif') return res.status(400).json({ error: 'Protokol ONVIF tidak mendukung riwayat rekaman' });

  const now = new Date();
  const match = /^(\d{4})-(\d{2})$/.exec(req.query.month || '');
  const year = match ? parseInt(match[1], 10) : now.getFullYear();
  const month = match ? parseInt(match[2], 10) : now.getMonth() + 1;
  if (month < 1 || month > 12 || year < 2018) return res.status(400).json({ error: 'Format bulan harus YYYY-MM' });

  const daysInMonth = new Date(year, month, 0).getDate();
  const isCurrentMonth = year === now.getFullYear() && month === now.getMonth() + 1;
  const isFuture = year > now.getFullYear() || (year === now.getFullYear() && month > now.getMonth() + 1);
  const lastDay = isFuture ? 0 : isCurrentMonth ? now.getDate() : daysInMonth;

  const cams = db.prepare('SELECT channel_no, name, recording_start_at, recording_end_at, retention_days FROM cameras WHERE dvr_id = ? AND is_installed = 1 ORDER BY channel_no').all(dvr.id);

  // Cek dukungan dailyDistribution sekali di kamera pertama; kalau tidak didukung, semua kamera pakai fallback.
  let source = 'dailyDistribution';
  const results = new Map();
  if (lastDay > 0 && cams.length) {
    try {
      const days = await trackDailyDistribution(dvr, cams[0].channel_no * 100 + 1, year, month);
      if (days) results.set(cams[0].channel_no, { days });
      else source = 'search';
    } catch (e) {
      if (isUnsupportedErr(e)) source = 'search';
      else results.set(cams[0].channel_no, { error: e.message });
    }

    const pending = cams.filter((c) => !results.has(c.channel_no));
    await runWithConcurrency(pending, source === 'search' ? 1 : 4, async (cam) => {
      const trackId = cam.channel_no * 100 + 1;
      try {
        const days = source === 'search'
          ? await trackDaysBySearch(dvr, trackId, year, month, lastDay)
          : await trackDailyDistribution(dvr, trackId, year, month);
        results.set(cam.channel_no, days ? { days } : { error: 'Respons DVR tidak dikenali' });
      } catch (e) {
        results.set(cam.channel_no, { error: e.message });
      }
    });
  }

  res.json({
    month: `${year}-${String(month).padStart(2, '0')}`,
    days_in_month: daysInMonth,
    last_checkable_day: lastDay,
    source,
    cameras: cams.map((c) => {
      const r = results.get(c.channel_no) || { days: new Set() };
      return {
        channel_no: c.channel_no,
        name: c.name,
        recording_start_at: c.recording_start_at,
        recording_end_at: c.recording_end_at,
        retention_days: c.retention_days,
        days: r.days ? [...r.days].filter((d) => d <= lastDay).sort((a, b) => a - b) : [],
        error: r.error || null
      };
    })
  });
});

// GET /api/dvr/check-recording-all/status — pantau progress cek rekaman massal
router.get('/check-recording-all/status', authenticateToken, (req, res) => {
  res.json(checkRecordingState);
});

// POST /api/dvr/check-recording-all — cek rentang tanggal rekaman semua DVR online secara paralel
router.post('/check-recording-all', authenticateToken, async (req, res) => {
  if (checkRecordingState.isRunning) {
    return res.json({
      message: `Pengecekan rekaman sedang berjalan (${checkRecordingState.completed}/${checkRecordingState.total})...`,
      alreadyRunning: true,
      progress: checkRecordingState
    });
  }

  const regionId = req.body?.region_id || null;
  let sql = `
    SELECT d.* FROM dvr_devices d
    LEFT JOIN locations loc ON loc.id = d.location_id
    LEFT JOIN areas ar ON ar.id = loc.area_id
    WHERE d.is_active = 1 AND d.status = 'online'
      AND d.ip_address IS NOT NULL AND d.ip_address != '' AND d.ip_address != '0.0.0.0'
  `;
  const params = [];
  if (regionId) {
    sql += ` AND ar.region_id = ?`;
    params.push(regionId);
  }
  const sf = dvrScopeFilter(req.user.id);
  sql += ` AND ${sf.sql}`;
  params.push(...sf.params);
  sql += ` ORDER BY (CASE WHEN d.retention_checked_at IS NULL THEN 0 ELSE 1 END), d.id ASC`;

  const devices = db.prepare(sql).all(...params);
  checkRecordingState = {
    isRunning: true,
    total: devices.length,
    completed: 0,
    success: 0,
    failed: 0
  };

  res.json({
    message: `Memulai pengecekan tanggal rekaman untuk ${devices.length} DVR online...`,
    total: devices.length,
    alreadyRunning: false
  });

  (async () => {
    try {
      await runWithConcurrency(devices, 15, async (dvr) => {
        try {
          const r = await checkDVRRecordingRange(dvr);
          if (r.success) checkRecordingState.success++;
          else checkRecordingState.failed++;
        } catch (_) {
          checkRecordingState.failed++;
        } finally {
          checkRecordingState.completed++;
        }
      });
    } finally {
      checkRecordingState.isRunning = false;
    }
  })();
});

// GET /api/dvr/:id/storage — ambil status HDD tersimpan untuk satu DVR
router.get('/:id/storage', authenticateToken, (req, res) => {
  const disks = db.prepare('SELECT * FROM dvr_storage WHERE dvr_id = ? ORDER BY hdd_no').all(req.params.id);
  res.json(disks);
});

// =============================================
//  ENDPOINT: Manajemen User di Dalam DVR (akun login DVR fisik)
// =============================================

// GET /api/dvr/:id/dvr-users — ambil daftar user yang terdaftar LANGSUNG di DVR
router.get('/:id/dvr-users', authenticateToken, requirePermission('canManageDvr'), async (req, res) => {
  const dvr = db.prepare('SELECT * FROM dvr_devices WHERE id = ?').get(req.params.id);
  if (!dvr) return res.status(404).json({ error: 'DVR tidak ditemukan' });

  if (dvr.protocol === 'onvif') {
    return res.status(400).json({ error: 'Manajemen user DVR hanya didukung untuk protokol ISAPI (Hikvision/Infinity ISAPI), bukan ONVIF.' });
  }

  const result = await getDvrUsers(dvr);
  if (!result.success) {
    return res.status(502).json({ error: `Gagal mengambil data user dari DVR: ${result.error}` });
  }
  res.json(result.users);
});

// POST /api/dvr/:id/dvr-users — tambah user baru LANGSUNG ke DVR fisik
// PERINGATAN: ini membuat perubahan permanen ke perangkat asli, bukan database dashboard
router.post('/:id/dvr-users', authenticateToken, requirePermission('canManageDvr'), async (req, res) => {
  const dvr = db.prepare('SELECT * FROM dvr_devices WHERE id = ?').get(req.params.id);
  if (!dvr) return res.status(404).json({ error: 'DVR tidak ditemukan' });

  if (dvr.protocol === 'onvif') {
    return res.status(400).json({ error: 'Manajemen user DVR hanya didukung untuk protokol ISAPI.' });
  }

  const { userName, password, userLevel } = req.body;
  if (!userName || !password) {
    return res.status(400).json({ error: 'Nama user dan password wajib diisi' });
  }
  if (password.length < 8) {
    return res.status(400).json({ error: 'Password DVR umumnya wajib minimal 8 karakter (sesuai standar keamanan Hikvision)' });
  }

  try {
    await addDvrUser(dvr, { userName, password, userLevel });

    db.prepare("INSERT INTO activity_logs (user_id, action, detail) VALUES (?, ?, ?)")
      .run(req.user.id, 'ADD_DVR_USER', `Tambah user "${userName}" (${userLevel || 'Operator'}) langsung ke DVR "${dvr.name}"`);

    res.status(201).json({ message: `User "${userName}" berhasil ditambahkan ke DVR "${dvr.name}"` });
  } catch (err) {
    res.status(502).json({ error: `Gagal menambah user ke DVR: ${err.message}. Pastikan format username/password sesuai aturan DVR (cek manual di web DVR jika perlu).` });
  }
});

// DELETE /api/dvr/:id/dvr-users/:dvrUserId — hapus user LANGSUNG dari DVR fisik
// PERINGATAN: ini membuat perubahan permanen ke perangkat asli
router.delete('/:id/dvr-users/:dvrUserId', authenticateToken, requirePermission('canManageDvr'), async (req, res) => {
  const dvr = db.prepare('SELECT * FROM dvr_devices WHERE id = ?').get(req.params.id);
  if (!dvr) return res.status(404).json({ error: 'DVR tidak ditemukan' });

  if (dvr.protocol === 'onvif') {
    return res.status(400).json({ error: 'Manajemen user DVR hanya didukung untuk protokol ISAPI.' });
  }

  try {
    await deleteDvrUser(dvr, req.params.dvrUserId);

    db.prepare("INSERT INTO activity_logs (user_id, action, detail) VALUES (?, ?, ?)")
      .run(req.user.id, 'DELETE_DVR_USER', `Hapus user ID:${req.params.dvrUserId} dari DVR "${dvr.name}"`);

    res.json({ message: 'User berhasil dihapus dari DVR' });
  } catch (err) {
    res.status(502).json({ error: `Gagal menghapus user dari DVR: ${err.message}` });
  }
});

// =============================================
//  SNAPSHOT & THUMBNAIL KAMERA
// =============================================

function getThumbnailFilePath(dvrId, channelNo) {
  return path.join(THUMBNAIL_DIR, `cam_${dvrId}_${channelNo}.jpg`);
}

function getThumbnailSvgPath(dvrId, channelNo) {
  return path.join(THUMBNAIL_DIR, `cam_${dvrId}_${channelNo}.svg`);
}

async function fetchCameraSnapshotONVIF(dvr, channelNo) {
  try {
    const cam = await connectOnvif(dvr);
    const profiles = await new Promise((resolve, reject) => {
      cam.getProfiles((err, profs) => err ? reject(err) : resolve(profs));
    });
    const profile = profiles[channelNo - 1] || profiles[0];
    if (!profile) return { success: false, error: 'Profile tidak ditemukan' };
    const token = (profile.$ && profile.$.token) || profile.token;
    const snapUri = await new Promise((resolve, reject) => {
      cam.getSnapshotUri({ ProfileToken: token }, (err, res) => err ? reject(err) : resolve(res ? (res.uri || res) : null));
    });
    if (!snapUri) return { success: false, error: 'Snapshot URI tidak ditemukan' };

    const res = await axios.get(snapUri, {
      auth: { username: dvr.username, password: dvr.password },
      responseType: 'arraybuffer',
      timeout: 5000
    });
    const buffer = Buffer.from(res.data);
    if (buffer && buffer.length > 200) {
      return { success: true, data: buffer, contentType: res.headers['content-type'] || 'image/jpeg' };
    }
  } catch (e) {
    return { success: false, error: e.message };
  }
  return { success: false, error: 'Gagal mengambil snapshot ONVIF' };
}

async function fetchCameraSnapshot(dvr, channelNo) {
  if (dvr.status === 'offline') {
    return { success: false, error: 'DVR offline' };
  }

  // 1. ISAPI Hikvision / Infinity ISAPI
  if (dvr.protocol === 'isapi' || dvr.protocol === 'auto') {
    const isapiPaths = [
      `/ISAPI/Streaming/channels/${channelNo}02/picture`, // substream
      `/ISAPI/Streaming/channels/${channelNo}01/picture`, // main stream
      `/ISAPI/Streaming/channels/${channelNo}/picture`,   // direct
      `/ISAPI/Streaming/channels/${channelNo + 32}01/picture`, // NVR IP cam
      `/ISAPI/Streaming/channels/${channelNo + 32}/picture`
    ];

    for (const p of isapiPaths) {
      try {
        const buffer = await isapiImageRequest(dvr, p, 4000);
        if (buffer && buffer.length > 200) {
          const isJpeg = buffer[0] === 0xFF && buffer[1] === 0xD8;
          const isPng = buffer[0] === 0x89 && buffer[1] === 0x50;
          if (isJpeg || isPng) {
            return { success: true, data: buffer, contentType: isPng ? 'image/png' : 'image/jpeg' };
          }
        }
      } catch (e) {
        // Coba kandidat berikutnya
      }
    }
  }

  // 2. PSIA (DVR Seri lama)
  if (dvr.protocol === 'psia' || dvr.protocol === 'auto') {
    const psiaPaths = [
      `/PSIA/Streaming/channels/${channelNo}01/picture`,
      `/PSIA/Streaming/channels/${channelNo}/picture`
    ];
    for (const p of psiaPaths) {
      try {
        const buffer = await psiaImageRequest(dvr, p, 4000);
        if (buffer && buffer.length > 200) {
          const isJpeg = buffer[0] === 0xFF && buffer[1] === 0xD8;
          if (isJpeg) {
            return { success: true, data: buffer, contentType: 'image/jpeg' };
          }
        }
      } catch (e) { }
    }
  }

  // 3. ONVIF
  if (dvr.protocol === 'onvif') {
    const onvifRes = await fetchCameraSnapshotONVIF(dvr, channelNo);
    if (onvifRes && onvifRes.success) return onvifRes;
  }

  // 4. FFmpeg RTSP fallback (upaya terakhir)
  // Jika semua metode HTTP snapshot gagal, coba ambil 1 frame dari RTSP stream
  // menggunakan FFmpeg. Ini berguna untuk DVR/NVR merek non-Hikvision (Dahua, OEM, dll)
  // yang tidak support endpoint snapshot HTTP.
  try {
    const ffmpegRes = await ffmpegRtspSnapshot(dvr, channelNo);
    if (ffmpegRes && ffmpegRes.success) return ffmpegRes;
  } catch (e) {
    // FFmpeg tidak tersedia atau error — lanjut ke placeholder
  }

  return { success: false, error: 'Snapshot tidak tersedia dari perangkat' };
}

function generateCameraPlaceholderSvg(camName, channelNo, status, message) {
  const isOnline = status === 'online';
  const bgColor = isOnline ? '#0f172a' : '#1f1315';
  const accentColor = isOnline ? '#38bdf8' : '#f87171';
  const textColor = isOnline ? '#e2e8f0' : '#fca5a5';
  const subTextColor = isOnline ? '#94a3b8' : '#ef4444';
  const statusBadge = isOnline ? 'ONLINE' : 'OFFLINE';
  const statusBadgeBg = isOnline ? '#166534' : '#991b1b';
  const safeCamName = escapeXml(camName || `Kamera ${channelNo}`);
  const safeMsg = escapeXml(message || (isOnline ? 'Tidak Ada Snapshot' : 'Video Loss / Offline'));

  return `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180" viewBox="0 0 320 180">
    <defs>
      <linearGradient id="bgGrad_${channelNo}" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="${bgColor}"/>
        <stop offset="100%" stop-color="${isOnline ? '#1e293b' : '#2d1417'}"/>
      </linearGradient>
    </defs>
    <rect width="320" height="180" fill="url(#bgGrad_${channelNo})"/>
    <g stroke="${accentColor}" stroke-width="1.5" fill="none" opacity="0.35">
      <path d="M 16 16 L 36 16 M 16 16 L 16 36"/>
      <path d="M 304 16 L 284 16 M 304 16 L 304 36"/>
      <path d="M 16 164 L 36 164 M 16 164 L 16 144"/>
      <path d="M 304 164 L 284 164 M 304 164 L 304 144"/>
    </g>
    <!-- CCTV Camera Icon -->
    <g transform="translate(142, 42)" fill="${accentColor}" opacity="0.75">
      <path d="M4 6h24v14H4z" fill="none" stroke="${accentColor}" stroke-width="2.5" rx="3"/>
      <circle cx="16" cy="13" r="4" fill="${accentColor}"/>
      <path d="M28 10l6-4v14l-6-4" stroke="${accentColor}" stroke-width="2" fill="none"/>
    </g>
    <!-- Channel Badge -->
    <rect x="16" y="16" width="56" height="20" rx="4" fill="rgba(0,0,0,0.6)"/>
    <text x="44" y="30" fill="#ffffff" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif" font-size="11" font-weight="700" text-anchor="middle">CH ${channelNo}</text>
    <!-- Status Badge -->
    <rect x="236" y="16" width="68" height="20" rx="4" fill="${statusBadgeBg}"/>
    <text x="270" y="30" fill="#ffffff" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif" font-size="10" font-weight="700" text-anchor="middle">${statusBadge}</text>
    <!-- Camera Name -->
    <text x="160" y="116" fill="${textColor}" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif" font-size="13" font-weight="600" text-anchor="middle">${safeCamName}</text>
    <!-- Sub Message -->
    <text x="160" y="138" fill="${subTextColor}" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif" font-size="11" text-anchor="middle">${safeMsg}</text>
  </svg>`;
}

// GET /api/dvr/:id/cameras — kamera dalam DVR beserta info thumbnail
router.get('/:id/cameras', authenticateToken, (req, res) => {
  const dvr = db.prepare('SELECT id, name, ip_address, status, device_time, time_diff_seconds, time_synced_at FROM dvr_devices WHERE id = ?').get(req.params.id);
  if (!dvr) return res.status(404).json({ error: 'DVR tidak ditemukan' });

  const cameras = db.prepare('SELECT * FROM cameras WHERE dvr_id = ? ORDER BY channel_no').all(req.params.id);
  const result = cameras.map(c => ({
    ...c,
    dvr_name: dvr.name,
    dvr_ip: dvr.ip_address,
    dvr_status: dvr.status,
    dvr_device_time: dvr.device_time,
    dvr_time_diff_seconds: dvr.time_diff_seconds,
    dvr_time_synced_at: dvr.time_synced_at,
    thumbnail_url: c.thumbnail_path
      ? `${c.thumbnail_path}?t=${encodeURIComponent(c.last_thumbnail_at || '')}`
      : `/api/dvr/${c.dvr_id}/cameras/${c.channel_no}/thumbnail`
  }));
  res.json(result);
});

// PUT /api/dvr/:id/cameras/:channelNo — update nama kamera
router.put('/:id/cameras/:channelNo', authenticateToken, (req, res) => {
  const perms = require('../lib/scope').getEffectivePermissions(req.user.id);
  const canManage = ['superadmin', 'admin'].includes(req.user.role) || perms?.canManageDvr;
  if (!canManage) {
    return res.status(403).json({ error: 'Anda tidak memiliki izin untuk mengedit kamera' });
  }

  const dvrId = parseInt(req.params.id);
  const channelNo = parseInt(req.params.channelNo);
  const { name } = req.body;

  if (!name || typeof name !== 'string' || !name.trim()) {
    return res.status(400).json({ error: 'Nama kamera tidak boleh kosong' });
  }

  const camera = db.prepare('SELECT * FROM cameras WHERE dvr_id = ? AND channel_no = ?').get(dvrId, channelNo);
  if (!camera) {
    return res.status(404).json({ error: 'Kamera tidak ditemukan' });
  }

  const cleanName = name.trim();
  db.prepare('UPDATE cameras SET name = ? WHERE dvr_id = ? AND channel_no = ?').run(cleanName, dvrId, channelNo);

  db.prepare("INSERT INTO activity_logs (user_id, action, detail) VALUES (?, ?, ?)")
    .run(req.user.id, 'EDIT_CAMERA_NAME', `Ubah nama kamera DVR #${dvrId} Ch ${channelNo}: "${camera.name}" -> "${cleanName}"`);

  res.json({ message: 'Nama kamera berhasil diperbarui', name: cleanName, channel_no: channelNo, dvr_id: dvrId });
});

// PUT /api/dvr/:id/cameras/:channelNo/lobby — tandai kamera untuk layar TV lobby
// Body: { is_lobby: boolean, lobby_order?: integer }. Izin sama dengan edit nama kamera.
router.put('/:id/cameras/:channelNo/lobby', authenticateToken, (req, res) => {
  const perms = require('../lib/scope').getEffectivePermissions(req.user.id);
  const canManage = ['superadmin', 'admin'].includes(req.user.role) || perms?.canManageDvr;
  if (!canManage) {
    return res.status(403).json({ error: 'Anda tidak memiliki izin untuk mengedit kamera' });
  }

  const dvrId = parseInt(req.params.id);
  const channelNo = parseInt(req.params.channelNo);
  const { is_lobby, lobby_order } = req.body || {};
  if (typeof is_lobby !== 'boolean') {
    return res.status(400).json({ error: 'is_lobby harus boolean' });
  }
  if (lobby_order !== undefined && (!Number.isInteger(lobby_order) || lobby_order < 0 || lobby_order > 9999)) {
    return res.status(400).json({ error: 'lobby_order harus bilangan bulat 0-9999' });
  }

  const camera = db.prepare('SELECT * FROM cameras WHERE dvr_id = ? AND channel_no = ?').get(dvrId, channelNo);
  if (!camera) {
    return res.status(404).json({ error: 'Kamera tidak ditemukan' });
  }

  const order = lobby_order === undefined ? camera.lobby_order : lobby_order;
  db.prepare('UPDATE cameras SET is_lobby = ?, lobby_order = ? WHERE id = ?').run(is_lobby ? 1 : 0, order, camera.id);

  if (!!camera.is_lobby !== is_lobby) {
    db.prepare("INSERT INTO activity_logs (user_id, action, detail) VALUES (?, ?, ?)")
      .run(req.user.id, 'EDIT_CAMERA_LOBBY', `${is_lobby ? 'Tampilkan' : 'Sembunyikan'} kamera DVR #${dvrId} Ch ${channelNo} ("${camera.name}") di layar lobby`);
  }

  res.json({ message: 'Pengaturan lobby kamera diperbarui', dvr_id: dvrId, channel_no: channelNo, is_lobby, lobby_order: order });
});

// GET /api/dvr/:id/cameras/:channelNo/thumbnail — ambil file gambar thumbnail terbaru
router.get('/:id/cameras/:channelNo/thumbnail', authenticateToken, async (req, res) => {
  const dvrId = parseInt(req.params.id);
  const channelNo = parseInt(req.params.channelNo);
  const forceRefresh = req.query.refresh === '1';

  const dvr = db.prepare('SELECT * FROM dvr_devices WHERE id = ?').get(dvrId);
  if (!dvr) return res.status(404).json({ error: 'DVR tidak ditemukan' });

  const camera = db.prepare('SELECT * FROM cameras WHERE dvr_id = ? AND channel_no = ?').get(dvrId, channelNo);
  const camName = camera ? camera.name : `Kamera ${channelNo}`;
  const camStatus = (dvr.status === 'offline') ? 'offline' : (camera ? camera.status : 'unknown');

  const filePath = getThumbnailFilePath(dvrId, channelNo);
  let fileExists = fs.existsSync(filePath);
  let fileAgeMs = Infinity;
  if (fileExists) {
    try {
      const stats = fs.statSync(filePath);
      fileAgeMs = Date.now() - stats.mtimeMs;
    } catch (e) { }
  }

  // Jika tidak dipaksa refresh dan file ada dan masih segar (< 3 menit), langsung kirim
  if (!forceRefresh && fileExists && fileAgeMs < 3 * 60 * 1000) {
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Cache-Control', 'public, max-age=60');
    return res.sendFile(filePath);
  }

  // Coba ambil snapshot baru dari DVR jika DVR online
  if (dvr.status === 'online' && camStatus !== 'offline') {
    const snapResult = await fetchCameraSnapshot(dvr, channelNo);
    if (snapResult.success && snapResult.data) {
      try {
        fs.writeFileSync(filePath, snapResult.data);
        db.prepare(`
          UPDATE cameras
          SET thumbnail_path = ?, last_thumbnail_at = datetime('now','localtime')
          WHERE dvr_id = ? AND channel_no = ?
        `).run(`/thumbnails/cam_${dvrId}_${channelNo}.jpg`, dvrId, channelNo);

        res.setHeader('Content-Type', snapResult.contentType || 'image/jpeg');
        res.setHeader('Cache-Control', 'public, max-age=30');
        return res.send(snapResult.data);
      } catch (err) {
        console.error('Gagal menyimpan file thumbnail:', err);
      }
    }
  }

  // Jika snapshot baru gagal tapi cache file lama ada, kirim file lama
  if (fileExists) {
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Cache-Control', 'no-cache');
    return res.sendFile(filePath);
  }

  // Fallback: hasilkan placeholder SVG yang informatif
  const reason = (dvr.status === 'offline') ? 'DVR Tidak Terhubung' : (camStatus === 'offline' ? 'Kamera Offline (Video Loss)' : 'Snapshot Belum Diambil');
  const svg = generateCameraPlaceholderSvg(camName, channelNo, camStatus, reason);

  try {
    fs.writeFileSync(getThumbnailSvgPath(dvrId, channelNo), svg, 'utf8');
  } catch (e) { }

  res.setHeader('Content-Type', 'image/svg+xml');
  res.setHeader('Cache-Control', 'no-cache');
  return res.send(svg);
});

// GET /api/dvr/:id/cameras/:channelNo/live-frame — ambil frame live (no-cache, proxy langsung)
// Digunakan oleh halaman live view dengan polling interval ~2 detik
router.get('/:id/cameras/:channelNo/live-frame', authenticateToken, async (req, res) => {
  const dvrId = parseInt(req.params.id);
  const channelNo = parseInt(req.params.channelNo);

  const dvr = db.prepare('SELECT * FROM dvr_devices WHERE id = ?').get(dvrId);
  if (!dvr) return res.status(404).json({ error: 'DVR tidak ditemukan' });

  if (dvr.status === 'offline') {
    const svg = generateCameraPlaceholderSvg(`Ch${channelNo}`, channelNo, 'offline', 'DVR Offline');
    res.setHeader('Content-Type', 'image/svg+xml');
    res.setHeader('Cache-Control', 'no-store');
    return res.send(svg);
  }

  // Coba ambil snapshot segar langsung dari DVR
  const snapResult = await fetchCameraSnapshot(dvr, channelNo);
  if (snapResult.success && snapResult.data) {
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Snapshot-At', new Date().toISOString());
    return res.send(snapResult.data);
  }

  // Fallback: coba kirim thumbnail tersimpan
  const filePath = getThumbnailFilePath(dvrId, channelNo);
  if (fs.existsSync(filePath)) {
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Cache-Control', 'no-store');
    return res.sendFile(filePath);
  }

  // Last resort: placeholder SVG
  const camera = db.prepare('SELECT * FROM cameras WHERE dvr_id = ? AND channel_no = ?').get(dvrId, channelNo);
  const camName = camera?.name || `Ch ${channelNo}`;
  const camStatus = camera?.status || 'unknown';
  const svg = generateCameraPlaceholderSvg(camName, channelNo, camStatus, snapResult.error || 'Gagal mengambil frame');
  res.setHeader('Content-Type', 'image/svg+xml');
  res.setHeader('Cache-Control', 'no-store');
  return res.send(svg);
});

// GET /api/dvr/:id/live-info — info DVR + daftar kamera online untuk halaman live view
// =============================================
//  MJPEG STREAM via FFmpeg (Real-time Video)
// =============================================
// Tracking semua stream aktif untuk resource management
const activeStreams = new Map(); // key: "dvrId-channelNo-clientId" => { process, startedAt }
const MAX_CONCURRENT_STREAMS = 12; // Batas stream bersamaan (web utama)
// Stream layar lobby punya kuota sendiri supaya TV tidak mengunci Live View operator.
const LOBBY_MAX_STREAMS = Math.max(1, parseInt(process.env.LOBBY_MAX_STREAMS) || 16);

/** Apakah kuota stream untuk pool ('main' | 'lobby') sudah penuh. */
function streamPoolFull(pool) {
  let n = 0;
  for (const s of activeStreams.values()) if ((s.pool || 'main') === pool) n++;
  return n >= (pool === 'lobby' ? LOBBY_MAX_STREAMS : MAX_CONCURRENT_STREAMS);
}
router.streamPoolFull = streamPoolFull;
router.activeStreams = activeStreams;

/**
 * GET /api/dvr/:id/cameras/:channelNo/stream
 * MJPEG stream — FFmpeg konversi RTSP ke MJPEG lalu pipe ke HTTP response.
 * Browser bisa langsung tampilkan via <img src="..."> karena MJPEG didukung native.
 */
router.get('/:id/cameras/:channelNo/stream', authenticateToken, (req, res) => {
  const fps = Math.min(parseInt(req.query.fps) || 10, 25); // Max 25 FPS
  const quality = Math.min(Math.max(parseInt(req.query.q) || 5, 1), 15); // 1=best, 15=worst
  return startMjpegStream(req, res, parseInt(req.params.id), parseInt(req.params.channelNo), { fps, quality });
});

/**
 * Mulai stream MJPEG satu kamera ke `res`. Dipakai route di atas dan /api/lobby/stream
 * (otorisasi dilakukan pemanggil). pool 'main' (batas MAX_CONCURRENT_STREAMS) atau
 * 'lobby' (batas LOBBY_MAX_STREAMS, terpisah).
 */
async function startMjpegStream(req, res, dvrId, channelNo, { fps, quality, pool = 'main' }) {

  // Cek FFmpeg
  const ffmpegOk = await isFfmpegAvailable();
  if (!ffmpegOk) {
    return res.status(503).json({ error: 'FFmpeg tidak terinstall di server. Streaming tidak tersedia.' });
  }

  // Cek batas stream bersamaan
  if (streamPoolFull(pool)) {
    const max = pool === 'lobby' ? LOBBY_MAX_STREAMS : MAX_CONCURRENT_STREAMS;
    return res.status(429).json({ error: `Batas stream bersamaan tercapai (${max}). Tutup stream lain terlebih dahulu.` });
  }

  const dvr = db.prepare('SELECT * FROM dvr_devices WHERE id = ?').get(dvrId);
  if (!dvr) return res.status(404).json({ error: 'DVR tidak ditemukan' });

  if (dvr.status === 'offline') {
    return res.status(503).json({ error: 'DVR sedang offline' });
  }

  // Build RTSP URLs dan coba satu-satu
  const urls = buildRtspUrls(dvr, channelNo);
  const streamKey = `${dvrId}-${channelNo}-${Date.now()}`;

  // Set header MJPEG multipart
  res.setHeader('Content-Type', 'multipart/x-mixed-replace; boundary=ffmpegframe');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.setHeader('Connection', 'close');
  res.setHeader('X-Stream-Key', streamKey);

  let streamStarted = false;

  for (const rtspUrl of urls) {
    if (streamStarted) break;

    try {
      const { spawn } = require('child_process');

      const ffmpegArgs = [
        '-rtsp_transport', 'tcp',
        '-timeout', '5000000',        // Timeout koneksi RTSP 5 detik (microseconds)
        '-i', rtspUrl,
        '-f', 'mjpeg',                // Output format MJPEG
        '-q:v', String(quality),      // Kualitas JPEG
        '-r', String(fps),            // Frame rate
        '-an',                        // Tanpa audio
        '-s', '640x360',              // Resolusi output (ringan)
        '-'                           // Output ke stdout
      ];

      const ffProc = spawn('ffmpeg', ffmpegArgs, {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true
      });

      // Buffer JPEG frames dari stdout dan kirim sebagai multipart
      let jpegBuffer = Buffer.alloc(0);
      const JPEG_SOI = Buffer.from([0xFF, 0xD8]); // Start of Image
      const JPEG_EOI = Buffer.from([0xFF, 0xD9]); // End of Image

      // Tunggu sebentar untuk lihat apakah koneksi RTSP berhasil
      const connectResult = await new Promise((resolve) => {
        let stderrBuf = '';
        let resolved = false;
        const timer = setTimeout(() => {
          if (!resolved) { resolved = true; resolve('timeout'); }
        }, 7000);

        ffProc.stdout.once('data', () => {
          if (!resolved) {
            resolved = true;
            clearTimeout(timer);
            resolve('ok');
          }
        });

        ffProc.stderr.on('data', (chunk) => {
          stderrBuf += chunk.toString();
          if (!resolved && (stderrBuf.includes('Output #0') || stderrBuf.includes('Press [q] to stop'))) {
            resolved = true;
            clearTimeout(timer);
            resolve('ok');
          }
          // Jika ada error koneksi, coba URL berikutnya
          if (!resolved && (stderrBuf.includes('Connection refused') ||
            stderrBuf.includes('401 Unauthorized') ||
            stderrBuf.includes('Connection timed out') ||
            stderrBuf.includes('No route to host') ||
            stderrBuf.includes('Immediate exit requested') ||
            stderrBuf.includes('method DESCRIBE failed'))) {
            resolved = true;
            clearTimeout(timer);
            resolve('fail');
          }
        });

        ffProc.on('error', () => {
          if (!resolved) { resolved = true; clearTimeout(timer); resolve('fail'); }
        });

        ffProc.on('close', () => {
          if (!resolved) { resolved = true; clearTimeout(timer); resolve('fail'); }
        });
      });

      if (connectResult !== 'ok') {
        try { ffProc.kill(); } catch (_) { }
        continue; // Coba URL berikutnya
      }

      // Stream berhasil — mulai pipe MJPEG frames ke response
      streamStarted = true;
      const safeUrl = rtspUrl.replace(/\/\/[^@]+@/, '//***:***@');
      console.log(`[Stream] MJPEG dimulai: DVR ${dvrId} CH${channelNo} via ${safeUrl} (${fps}fps, q${quality})`);

      // Track stream aktif
      activeStreams.set(streamKey, {
        pool,
        process: ffProc,
        dvrId,
        channelNo,
        startedAt: new Date(),
        url: safeUrl
      });

      ffProc.stdout.on('data', (chunk) => {
        jpegBuffer = Buffer.concat([jpegBuffer, chunk]);

        // Cari setiap JPEG frame lengkap dalam buffer
        while (true) {
          const soiIdx = jpegBuffer.indexOf(JPEG_SOI);
          if (soiIdx === -1) break;

          const eoiIdx = jpegBuffer.indexOf(JPEG_EOI, soiIdx + 2);
          if (eoiIdx === -1) break; // Frame belum lengkap

          // Ekstrak 1 frame JPEG lengkap
          const frame = jpegBuffer.subarray(soiIdx, eoiIdx + 2);
          jpegBuffer = jpegBuffer.subarray(eoiIdx + 2);

          // Kirim sebagai multipart boundary
          try {
            if (!res.writableEnded) {
              res.write(`--ffmpegframe\r\n`);
              res.write(`Content-Type: image/jpeg\r\n`);
              res.write(`Content-Length: ${frame.length}\r\n\r\n`);
              res.write(frame);
              res.write('\r\n');
            }
          } catch (e) {
            // Client sudah disconnect
            try { ffProc.kill('SIGKILL'); } catch (_) { }
          }
        }

        // Jaga buffer tidak tumbuh tanpa batas (buang data lama yang tidak valid)
        if (jpegBuffer.length > 5 * 1024 * 1024) {
          const lastSoi = jpegBuffer.lastIndexOf(JPEG_SOI);
          if (lastSoi > 0) jpegBuffer = jpegBuffer.subarray(lastSoi);
          else jpegBuffer = Buffer.alloc(0);
        }
      });

      // Cleanup saat client disconnect
      let cleanedUp = false;
      const cleanup = () => {
        if (cleanedUp) return;
        cleanedUp = true;
        console.log(`[Stream] MJPEG dihentikan: DVR ${dvrId} CH${channelNo}`);
        activeStreams.delete(streamKey);
        try { ffProc.kill(); } catch (_) { }
      };

      req.on('close', cleanup);
      req.on('aborted', cleanup);
      res.on('close', cleanup);

      // Auto-disconnect setelah 30 menit untuk menghemat resource server
      const maxDurationTimer = setTimeout(() => {
        console.log(`[Stream] Batas waktu stream 30 menit tercapai: DVR ${dvrId} CH${channelNo}`);
        cleanup();
        if (!res.writableEnded) {
          try { res.end(); } catch (_) { }
        }
      }, 30 * 60 * 1000);

      ffProc.on('close', (code) => {
        clearTimeout(maxDurationTimer);
        cleanup();
        if (!res.writableEnded) {
          try { res.end(); } catch (_) { }
        }
      });

    } catch (e) {
      continue; // Error spawning, coba URL berikutnya
    }
  }

  // Semua URL gagal
  if (!streamStarted) {
    if (!res.headersSent) {
      res.setHeader('Content-Type', 'application/json');
      return res.status(503).json({ error: 'Gagal memulai stream RTSP. Pastikan DVR mendukung RTSP dan port 554 terbuka.' });
    }
    try { res.end(); } catch (_) { }
  }
}

// GET /api/dvr/streams/active — daftar stream yang sedang aktif (admin only)
router.get('/streams/active', authenticateToken, requireRole('superadmin', 'admin'), (req, res) => {
  const streams = [];
  activeStreams.forEach((info, key) => {
    streams.push({
      key,
      dvrId: info.dvrId,
      channelNo: info.channelNo,
      startedAt: info.startedAt,
      url: info.url
    });
  });
  res.json({ count: streams.length, max: MAX_CONCURRENT_STREAMS, streams });
});

// DELETE /api/dvr/streams/:key — paksa hentikan stream tertentu (admin only)
router.delete('/streams/:key', authenticateToken, requireRole('superadmin', 'admin'), (req, res) => {
  const info = activeStreams.get(req.params.key);
  if (!info) return res.status(404).json({ error: 'Stream tidak ditemukan' });
  try { info.process.kill('SIGKILL'); } catch (_) { }
  activeStreams.delete(req.params.key);
  res.json({ message: 'Stream dihentikan' });
});

router.get('/:id/live-info', authenticateToken, (req, res) => {
  const dvrId = parseInt(req.params.id);
  const dvr = db.prepare('SELECT id, name, ip_address, port, status, model, location, device_time, time_diff_seconds, time_synced_at FROM dvr_devices WHERE id = ?').get(dvrId);
  if (!dvr) return res.status(404).json({ error: 'DVR tidak ditemukan' });

  const cameras = db.prepare(`
    SELECT channel_no, name, status, is_installed, location
    FROM cameras
    WHERE dvr_id = ? AND is_installed = 1
    ORDER BY channel_no
  `).all(dvrId);

  res.json({ dvr, cameras });
});

// POST /api/dvr/:id/cameras/:channelNo/refresh-thumbnail — refresh satu kamera langsung
router.post('/:id/cameras/:channelNo/refresh-thumbnail', authenticateToken, async (req, res) => {
  const dvrId = parseInt(req.params.id);
  const channelNo = parseInt(req.params.channelNo);

  const dvr = db.prepare('SELECT * FROM dvr_devices WHERE id = ?').get(dvrId);
  if (!dvr) return res.status(404).json({ error: 'DVR tidak ditemukan' });
  if (dvr.status === 'offline') {
    return res.status(400).json({ error: 'DVR offline, tidak dapat mengambil snapshot' });
  }

  const camera = db.prepare('SELECT * FROM cameras WHERE dvr_id = ? AND channel_no = ?').get(dvrId, channelNo);
  if (!camera) return res.status(404).json({ error: 'Kamera tidak ditemukan' });

  const snapResult = await fetchCameraSnapshot(dvr, channelNo);
  if (!snapResult.success || !snapResult.data) {
    return res.status(502).json({ error: snapResult.error || 'Gagal mengambil snapshot dari kamera' });
  }

  const filename = `cam_${dvrId}_${channelNo}.jpg`;
  const diskPath = path.join(THUMBNAIL_DIR, filename);
  fs.writeFileSync(diskPath, snapResult.data);

  const now = new Date().toLocaleString('id-ID');
  db.prepare(`
    UPDATE cameras
    SET thumbnail_path = ?, last_thumbnail_at = datetime('now','localtime')
    WHERE dvr_id = ? AND channel_no = ?
  `).run(`/thumbnails/${filename}`, dvrId, channelNo);

  res.json({
    message: 'Snapshot berhasil diperbarui',
    thumbnail_url: `/thumbnails/${filename}?t=${Date.now()}`,
    last_thumbnail_at: now
  });
});

// POST /api/dvr/:id/refresh-thumbnails — refresh semua snapshot kamera di satu DVR
router.post('/:id/refresh-thumbnails', authenticateToken, async (req, res) => {
  const dvrId = parseInt(req.params.id);
  const dvr = db.prepare('SELECT * FROM dvr_devices WHERE id = ?').get(dvrId);
  if (!dvr) return res.status(404).json({ error: 'DVR tidak ditemukan' });

  if (dvr.status === 'offline') {
    return res.status(400).json({ error: 'DVR offline, tidak dapat mengambil snapshot' });
  }

  const cameras = db.prepare("SELECT * FROM cameras WHERE dvr_id = ? AND is_installed = 1 AND status = 'online'").all(dvrId);
  if (!cameras.length) {
    return res.json({ message: 'Tidak ada kamera online untuk DVR ini', count: 0, total: 0 });
  }

  let successCount = 0;
  for (const cam of cameras) {
    try {
      const snapResult = await fetchCameraSnapshot(dvr, cam.channel_no);
      if (snapResult.success && snapResult.data) {
        const filePath = getThumbnailFilePath(dvrId, cam.channel_no);
        fs.writeFileSync(filePath, snapResult.data);
        db.prepare(`
          UPDATE cameras
          SET thumbnail_path = ?, last_thumbnail_at = datetime('now','localtime')
          WHERE dvr_id = ? AND channel_no = ?
        `).run(`/thumbnails/cam_${dvrId}_${cam.channel_no}.jpg`, dvrId, cam.channel_no);
        successCount++;
      }
    } catch (e) {
      console.error(`Gagal refresh thumbnail DVR ${dvrId} Ch ${cam.channel_no}:`, e.message);
    }
  }

  res.json({
    message: `${successCount} dari ${cameras.length} thumbnail berhasil diperbarui`,
    count: successCount,
    total: cameras.length
  });
});

module.exports = router;
