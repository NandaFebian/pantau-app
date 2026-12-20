const db = require('../database');

// Buffer in-memory per hari (WITA / Asia/Makassar, UTC+8) agar tidak menulis ke SQLite di setiap request
const pendingByDay = new Map();
// Total byte (masuk+keluar) sejak proses start — dipakai poller lobby untuk menghitung Mbps.
let totalBytes = 0;

function getWitaDateKey(dateObj = new Date()) {
  const witaMs = dateObj.getTime() + 8 * 3600 * 1000;
  const d = new Date(witaMs);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

function addSample(bytesIn, bytesOut) {
  const day = getWitaDateKey();
  let entry = pendingByDay.get(day);
  if (!entry) {
    entry = { bytesIn: 0, bytesOut: 0, requests: 0 };
    pendingByDay.set(day, entry);
  }
  entry.bytesIn += Math.max(0, Number(bytesIn) || 0);
  entry.bytesOut += Math.max(0, Number(bytesOut) || 0);
  entry.requests += 1;
  totalBytes += Math.max(0, Number(bytesIn) || 0) + Math.max(0, Number(bytesOut) || 0);
}

function getTotalBytes() {
  return totalBytes;
}

const upsertStmt = db.prepare(`
  INSERT INTO app_daily_bandwidth (day, bytes_in, bytes_out, requests_count, updated_at)
  VALUES (?, ?, ?, ?, datetime('now','localtime'))
  ON CONFLICT(day) DO UPDATE SET
    bytes_in = bytes_in + excluded.bytes_in,
    bytes_out = bytes_out + excluded.bytes_out,
    requests_count = requests_count + excluded.requests_count,
    updated_at = datetime('now','localtime')
`);

function flushBandwidthToDb() {
  if (pendingByDay.size === 0) return;
  const snapshot = Array.from(pendingByDay.entries());
  pendingByDay.clear();

  try {
    const tx = db.transaction((rows) => {
      for (const [day, val] of rows) {
        if (val.bytesIn > 0 || val.bytesOut > 0 || val.requests > 0) {
          upsertStmt.run(day, val.bytesIn, val.bytesOut, val.requests);
        }
      }
    });
    tx(snapshot);
  } catch (err) {
    // Kembalikan ke buffer jika DB sedang sibuk
    for (const [day, val] of snapshot) {
      const cur = pendingByDay.get(day) || { bytesIn: 0, bytesOut: 0, requests: 0 };
      cur.bytesIn += val.bytesIn;
      cur.bytesOut += val.bytesOut;
      cur.requests += val.requests;
      pendingByDay.set(day, cur);
    }
    console.warn('[Bandwidth] Gagal flush ke DB:', err.message);
  }
}

const flushTimer = setInterval(flushBandwidthToDb, 5000);
if (flushTimer.unref) flushTimer.unref();

function estimateReqHeaderBytes(req) {
  let bytes = Buffer.byteLength(`${req.method || 'GET'} ${req.originalUrl || req.url || '/'} HTTP/1.1\r\n`);
  const rawHeaders = req.rawHeaders;
  if (Array.isArray(rawHeaders)) {
    for (let i = 0; i < rawHeaders.length; i += 2) {
      bytes += Buffer.byteLength(rawHeaders[i] || '') + Buffer.byteLength(rawHeaders[i + 1] || '') + 4;
    }
  }
  return bytes + 2;
}

function bandwidthMiddleware(req, res, next) {
  let reqBodyBytes = 0;
  const contentLengthHeader = parseInt(req.headers['content-length'], 10);
  if (!isNaN(contentLengthHeader) && contentLengthHeader > 0) {
    reqBodyBytes = contentLengthHeader;
  } else {
    req.on('data', (chunk) => {
      if (chunk) reqBodyBytes += chunk.length;
    });
  }

  let resBodyBytes = 0;
  const origWrite = res.write;
  const origEnd = res.end;

  res.write = function (chunk, encoding, cb) {
    if (chunk) {
      resBodyBytes += Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(String(chunk), typeof encoding === 'string' ? encoding : 'utf8');
    }
    return origWrite.apply(this, arguments);
  };

  res.end = function (chunk, encoding, cb) {
    if (chunk && typeof chunk !== 'function') {
      resBodyBytes += Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(String(chunk), typeof encoding === 'string' ? encoding : 'utf8');
    }
    return origEnd.apply(this, arguments);
  };

  let recorded = false;
  const record = () => {
    if (recorded) return;
    recorded = true;
    const reqBytes = estimateReqHeaderBytes(req) + reqBodyBytes;
    const resHeaderBytes = res._header ? Buffer.byteLength(res._header) : 0;
    const resBytes = resHeaderBytes + resBodyBytes;
    addSample(reqBytes, resBytes);
  };

  res.on('finish', record);
  res.on('close', record);
  next();
}

function getDailyBandwidthStats(days = 14) {
  flushBandwidthToDb();
  const todayKey = getWitaDateKey();
  const limit = Math.min(Math.max(parseInt(days, 10) || 14, 1), 90);

  const history = db.prepare(`
    SELECT day, bytes_in, bytes_out, (bytes_in + bytes_out) as total_bytes, requests_count, updated_at
    FROM app_daily_bandwidth
    ORDER BY day DESC
    LIMIT ?
  `).all(limit);

  const todayRow = history.find(r => r.day === todayKey) || {
    day: todayKey,
    bytes_in: 0,
    bytes_out: 0,
    total_bytes: 0,
    requests_count: 0,
    updated_at: null
  };

  return {
    timezone: 'WITA (Asia/Makassar)',
    today: todayRow,
    history
  };
}

module.exports = {
  bandwidthMiddleware,
  flushBandwidthToDb,
  getDailyBandwidthStats,
  getTotalBytes,
  getWitaDateKey
};
