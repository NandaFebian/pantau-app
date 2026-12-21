// Live View lewat go2rtc (video H.264 via MSE/WebSocket, jauh lebih hemat dari MJPEG).
//
// Browser ──WS /api/live/ws?dvr=&ch=&token=──► Express (cek JWT + scope DVR)
//         ──WS /api/ws?src=<rtsp>&name=dvr<id>_ch<n>──► go2rtc (GO2RTC_URL, hanya di 127.0.0.1)
//
// go2rtc tidak punya login dan API-nya bisa menjalankan perintah (sumber exec:), jadi WAJIB hanya
// listen di 127.0.0.1 dan tidak boleh diakses browser langsung. URL RTSP (berisi password DVR)
// dibuat di server dan tidak pernah dikirim ke browser. go2rtc membuat stream di memori saat
// diminta, dan satu tarikan RTSP dipakai bersama oleh semua penonton kamera yang sama.
const http = require('http');
const jwt = require('jsonwebtoken');
const db = require('../database');
const { JWT_SECRET } = require('../middleware/auth');
const { canAccessDvr } = require('./scope');

const WS_PATH = '/api/live/ws';
const CONNECT_TIMEOUT_MS = 5000;

function go2rtcBase() {
  return (process.env.GO2RTC_URL || '').trim().replace(/\/+$/, '');
}

function isGo2rtcEnabled() {
  return !!go2rtcBase();
}

function reject(socket, code, text) {
  socket.end(`HTTP/1.1 ${code} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

/** Cek token + scope + kamera. → { dvr, ch } atau { code, text } */
function authorize(url) {
  let user;
  try {
    user = jwt.verify(url.searchParams.get('token') || '', JWT_SECRET);
  } catch {
    return { code: 401, text: 'Unauthorized' };
  }
  const dvrId = Number(url.searchParams.get('dvr'));
  const ch = Number(url.searchParams.get('ch'));
  if (!Number.isInteger(dvrId) || !Number.isInteger(ch) || dvrId <= 0 || ch <= 0) return { code: 400, text: 'Bad Request' };
  if (!canAccessDvr(user.id, dvrId)) return { code: 404, text: 'Not Found' };

  const dvr = db.prepare('SELECT * FROM dvr_devices WHERE id = ?').get(dvrId);
  if (!dvr) return { code: 404, text: 'Not Found' };
  if (!db.prepare('SELECT 1 FROM cameras WHERE dvr_id = ? AND channel_no = ?').get(dvrId, ch)) return { code: 404, text: 'Not Found' };
  if (dvr.status === 'offline') return { code: 503, text: 'Service Unavailable' };
  return { dvr, ch };
}

/** Tangani upgrade WebSocket untuk WS_PATH. Return false bila path bukan milik modul ini. */
function handleUpgrade(req, socket, head) {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname !== WS_PATH) return false;
  socket.on('error', () => socket.destroy());

  const base = go2rtcBase();
  if (!base) {
    reject(socket, 503, 'Service Unavailable');
    return true;
  }
  const auth = authorize(url);
  if (auth.code) {
    reject(socket, auth.code, auth.text);
    return true;
  }

  const { dvr, ch } = auth;
  // Kandidat pertama = sub-stream (resolusi rendah). Gagal → browser kembali ke MJPEG,
  // yang mencoba semua kandidat URL.
  const src = require('../routes/dvr').buildRtspUrls(dvr, ch)[0];
  const target = new URL(`${base}/api/ws`);
  target.searchParams.set('src', src);
  target.searchParams.set('name', `dvr${dvr.id}_ch${ch}`);

  // Origin browser & JWT sengaja tidak diteruskan. Tanpa Sec-WebSocket-Extensions → video tidak dikompresi ulang.
  const proxyReq = http.request(target, {
    headers: {
      Connection: 'Upgrade',
      Upgrade: 'websocket',
      'Sec-WebSocket-Key': req.headers['sec-websocket-key'] || '',
      'Sec-WebSocket-Version': req.headers['sec-websocket-version'] || '13',
    },
  });
  proxyReq.setTimeout(CONNECT_TIMEOUT_MS, () => proxyReq.destroy(new Error('timeout')));

  proxyReq.on('upgrade', (proxyRes, proxySocket, proxyHead) => {
    proxySocket.setTimeout(0);
    let out = 'HTTP/1.1 101 Switching Protocols\r\n';
    for (let i = 0; i < proxyRes.rawHeaders.length; i += 2) out += `${proxyRes.rawHeaders[i]}: ${proxyRes.rawHeaders[i + 1]}\r\n`;
    socket.write(`${out}\r\n`);
    if (proxyHead?.length) socket.write(proxyHead);
    if (head?.length) proxySocket.write(head);

    const close = () => {
      socket.destroy();
      proxySocket.destroy();
    };
    proxySocket.on('error', close);
    proxySocket.on('close', close);
    socket.on('close', close);
    // pipe = backpressure: browser lambat → go2rtc berhenti mengirim (lalu memutus), bukan menumpuk di memori.
    proxySocket.pipe(socket);
    socket.pipe(proxySocket);
  });

  proxyReq.on('response', (res) => {
    res.resume();
    reject(socket, 502, 'Bad Gateway');
  });
  proxyReq.on('error', (err) => {
    console.warn(`[Live] go2rtc tidak bisa dihubungi (${base}): ${err.message}`);
    reject(socket, 502, 'Bad Gateway');
  });
  socket.on('close', () => proxyReq.destroy());
  proxyReq.end();
  return true;
}

/** Pasang handler upgrade WebSocket ke HTTP server. Upgrade ke path lain ditutup. */
function attachLiveWs(server) {
  server.on('upgrade', (req, socket, head) => {
    if (!handleUpgrade(req, socket, head)) socket.destroy();
  });
}

module.exports = { attachLiveWs, isGo2rtcEnabled, WS_PATH };
