const axios = require('axios');
const crypto = require('crypto');
const dgram = require('dgram');
const http = require('http');
const { Cam } = require('onvif');
const db = require('../database');

const dvrHttpAgent = new http.Agent({ keepAlive: false, maxSockets: 100 });

const DEFAULT_NTP_CONFIG = Object.freeze({
  ntpServer: 'time.rcoid.com',
  ntpPort: 123,
  timeZone: 'GMT+8',
  ianaTimeZone: 'Asia/Makassar',
  posixTimeZone: 'CST-8:00:00',
  onvifTimeZone: 'CST-8',
  utcOffsetMinutes: 480,
  dstEnabled: false,
  ntpEnabled: true,
  synchronizeInterval: 60
});

// =============================================
//  NTP REFERENCE TIME CLIENT (UDP 123)
// =============================================
let cachedNtpOffsetMs = 0;
let cachedNtpAt = 0;
let cachedNtpServer = '';

function getReferenceTime(server = DEFAULT_NTP_CONFIG.ntpServer, port = DEFAULT_NTP_CONFIG.ntpPort, timeoutMs = 2500) {
  if (cachedNtpServer === server && cachedNtpAt > 0 && Date.now() - cachedNtpAt < 60000) {
    return Promise.resolve(new Date(Date.now() + cachedNtpOffsetMs));
  }

  return new Promise((resolve) => {
    let settled = false;
    const client = dgram.createSocket('udp4');
    const ntpPacket = Buffer.alloc(48);
    ntpPacket[0] = 0x1B; // LI = 0, VN = 3, Mode = 3 (Client)

    const finish = (dateObj, offsetMs = 0) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { client.close(); } catch (_) { }
      cachedNtpOffsetMs = offsetMs;
      cachedNtpAt = Date.now();
      cachedNtpServer = server;
      resolve(dateObj);
    };

    const timer = setTimeout(() => {
      finish(new Date(), 0);
    }, timeoutMs);

    client.on('message', (msg) => {
      if (msg.length < 48) return finish(new Date(), 0);
      const sec = msg.readUInt32BE(40);
      const frac = msg.readUInt32BE(44);
      const unixEpoch = (sec - 2208988800) * 1000 + Math.round((frac * 1000) / 0x100000000);
      finish(new Date(unixEpoch), unixEpoch - Date.now());
    });

    client.on('error', () => {
      finish(new Date(), 0);
    });

    try {
      client.send(ntpPacket, 0, ntpPacket.length, port || 123, server, (err) => {
        if (err) finish(new Date(), 0);
      });
    } catch (_) {
      finish(new Date(), 0);
    }
  });
}

// =============================================
//  XML & AUTH HELPERS
// =============================================
function escapeXml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function extractXmlValue(xml, tag) {
  if (!xml || typeof xml !== 'string') return null;
  const match = xml.match(new RegExp(`<${tag}(?:\\s[^>]*)?>(.*?)</${tag}>`, 'is'));
  return match ? match[1].trim() : null;
}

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
    const qop = String(challenge.qop).split(',')[0].trim();
    response = crypto.createHash('md5').update(`${ha1}:${challenge.nonce}:${nc}:${cnonce}:${qop}:${ha2}`).digest('hex');
    qopPart = `, qop=${qop}, nc=${nc}, cnonce="${cnonce}"`;
  } else {
    response = crypto.createHash('md5').update(`${ha1}:${challenge.nonce}:${ha2}`).digest('hex');
  }

  let header = `Digest username="${username}", realm="${challenge.realm}", nonce="${challenge.nonce}", uri="${uri}", response="${response}"${qopPart}`;
  if (challenge.opaque) header += `, opaque="${challenge.opaque}"`;
  if (challenge.algorithm) header += `, algorithm=${challenge.algorithm}`;
  return header;
}

async function httpRequestWithAuth(dvr, reqPath, timeoutMs = 5000, method = 'GET', body = null) {
  const port = dvr.port || 80;
  const url = `http://${dvr.ip_address}:${port}${reqPath}`;
  const axiosBaseConfig = {
    method,
    url,
    timeout: timeoutMs,
    insecureHTTPParser: true,
    httpAgent: dvrHttpAgent,
    headers: {
      'Accept': 'application/xml, text/xml, */*',
      ...(body ? { 'Content-Type': 'application/xml; charset=utf-8' } : {})
    },
    responseType: 'text',
    data: body || undefined
  };

  try {
    const response = await axios({
      ...axiosBaseConfig,
      auth: { username: dvr.username, password: dvr.password },
      validateStatus: (s) => s >= 200 && s < 300
    });
    return response.data;
  } catch (err) {
    const status = err.response?.status;
    if (status !== 401 && status !== 403) throw err;
  }

  const challengeResponse = await axios({
    method: 'GET',
    url,
    timeout: timeoutMs,
    insecureHTTPParser: true,
    httpAgent: dvrHttpAgent,
    validateStatus: () => true
  });

  const wwwAuth = challengeResponse.headers['www-authenticate'];
  if (!wwwAuth || !wwwAuth.toLowerCase().includes('digest')) {
    throw new Error(`Autentikasi ditolak DVR (HTTP ${challengeResponse.status})`);
  }

  const challenge = parseDigestChallenge(wwwAuth);
  const digestHeader = buildDigestHeader(dvr.username, dvr.password, method, reqPath, challenge);

  const finalResponse = await axios({
    ...axiosBaseConfig,
    headers: { ...axiosBaseConfig.headers, 'Authorization': digestHeader },
    validateStatus: (s) => s >= 200 && s < 300
  });

  return finalResponse.data;
}

// =============================================
//  BRAND / MODEL / PROTOCOL ADAPTER DETECTION
// =============================================
function detectDeviceProfile(dvr) {
  const model = (dvr.model || '').toUpperCase();
  const proto = (dvr.protocol || 'auto').toLowerCase();

  let brand = 'Generic';
  let preferredNamespace = 'http://www.std-cgi.com/ver20/XMLSchema';

  if (/^(DS-|IDS-|DVR-|NVR-|HWD-|HWN-)/.test(model)) {
    brand = 'Hikvision/HiLook';
    preferredNamespace = 'http://www.hikvision.com/ver20/XMLSchema';
  } else if (/^(DDV-|TDV-|TDH-)/.test(model)) {
    brand = 'Infinity';
    preferredNamespace = 'http://www.std-cgi.com/ver20/XMLSchema';
  } else if (/^DV-/.test(model)) {
    brand = 'Infinity Legacy';
    preferredNamespace = 'http://www.std-cgi.com/ver20/XMLSchema';
  }

  let protocols;
  if (proto === 'isapi') {
    protocols = ['isapi'];
  } else if (proto === 'psia') {
    protocols = ['psia'];
  } else if (proto === 'onvif') {
    protocols = ['onvif'];
  } else {
    // auto: adapt order based on model
    if (brand === 'Infinity Legacy') {
      protocols = ['psia', 'isapi', 'onvif'];
    } else {
      protocols = ['isapi', 'psia', 'onvif'];
    }
  }

  return { brand, model: dvr.model || 'Unknown', preferredNamespace, protocols };
}

function isOfflineOrNetworkError(err) {
  if (!err) return false;
  const msg = String(err.message || err).toLowerCase();
  const code = String(err.code || '').toUpperCase();
  const netCodes = ['ECONNREFUSED', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'ECONNRESET', 'EAI_AGAIN', 'ENOTFOUND', 'EPIPE'];
  if (netCodes.includes(code)) return true;
  return (
    msg.includes('timeout') ||
    msg.includes('timed out') ||
    msg.includes('econnrefused') ||
    msg.includes('ehostunreach') ||
    msg.includes('enetunreach') ||
    msg.includes('socket hang up') ||
    msg.includes('network') ||
    msg.includes('offline') ||
    msg.includes('ip belum diisi')
  );
}

function parseDvrTimestamp(localTimeStr) {
  if (!localTimeStr) return null;
  const s = String(localTimeStr).trim();
  // Jika sudah ada offset (+08:00, -05:00, Z), langsung parse
  if (/(Z|[+-]\d{2}:?\d{2})$/i.test(s)) {
    const d = new Date(s);
    return isNaN(d.getTime()) ? null : d;
  }
  // Jika naive ISO (mis. 2026-11-26T21:42:52), anggap WITA (+08:00)
  const normalized = s.replace(' ', 'T') + '+08:00';
  const d = new Date(normalized);
  return isNaN(d.getTime()) ? null : d;
}

// =============================================
//  TIME CHECK (READ-ONLY)
// =============================================
async function checkDVRTime(dvr, timeoutMs = 4000) {
  let localTimeStr = null;
  let timeZone = null;
  let timeMode = null;
  let methodUsed = null;

  if (dvr.protocol === 'isapi' || dvr.protocol === 'auto') {
    try {
      const xml = await httpRequestWithAuth(dvr, '/ISAPI/System/time', timeoutMs, 'GET');
      localTimeStr = extractXmlValue(xml, 'localTime');
      timeZone = extractXmlValue(xml, 'timeZone');
      timeMode = extractXmlValue(xml, 'timeMode');
      if (localTimeStr) methodUsed = 'isapi';
    } catch (_) { }
  }

  if (!localTimeStr && (dvr.protocol === 'psia' || dvr.protocol === 'auto')) {
    try {
      const xml = await httpRequestWithAuth(dvr, '/PSIA/System/time', timeoutMs, 'GET');
      localTimeStr = extractXmlValue(xml, 'localTime');
      timeZone = extractXmlValue(xml, 'timeZone');
      timeMode = extractXmlValue(xml, 'timeMode');
      if (localTimeStr) methodUsed = 'psia';
    } catch (_) { }
  }

  if (!localTimeStr) {
    try {
      const url = `http://${dvr.ip_address}:${dvr.port || 80}/`;
      const resp = await axios.head(url, {
        timeout: 3000,
        validateStatus: () => true,
        insecureHTTPParser: true,
        httpAgent: dvrHttpAgent
      });
      const dateHeader = resp.headers['date'] || resp.headers['Date'];
      if (dateHeader) {
        const d = new Date(dateHeader);
        if (!isNaN(d.getTime())) {
          localTimeStr = d.toISOString();
          methodUsed = 'http_header';
        }
      }
    } catch (_) { }
  }

  if (!localTimeStr) return null;

  try {
    const refNow = await getReferenceTime();
    const dvrDate = parseDvrTimestamp(localTimeStr);
    if (!dvrDate) return null;

    const diffSeconds = Math.round((dvrDate.getTime() - refNow.getTime()) / 1000);
    return {
      localTime: localTimeStr,
      diffSeconds,
      timeZone,
      timeMode,
      method: methodUsed,
      checkedAt: new Date().toISOString()
    };
  } catch (_) {
    return null;
  }
}

// =============================================
//  ISAPI ADAPTER (Hikvision, HiLook, Infinity)
// =============================================
function detectXmlNamespace(xml, fallbackNs) {
  if (!xml) return fallbackNs;
  const m = xml.match(/xmlns="([^"]+)"/i);
  return m ? m[1] : fallbackNs;
}

async function readIsapiTimeConfig(dvr, timeoutMs = 5000) {
  const timeXml = await httpRequestWithAuth(dvr, '/ISAPI/System/time', timeoutMs, 'GET');
  let ntpXml = null;
  let ntpEndpoint = '/ISAPI/System/time/ntpServers';

  try {
    ntpXml = await httpRequestWithAuth(dvr, '/ISAPI/System/time/ntpServers', timeoutMs, 'GET');
  } catch (_) {
    try {
      ntpEndpoint = '/ISAPI/System/time/ntpServers/1';
      ntpXml = await httpRequestWithAuth(dvr, ntpEndpoint, timeoutMs, 'GET');
    } catch (__) { }
  }

  let dstXml = null;
  try {
    dstXml = await httpRequestWithAuth(dvr, '/ISAPI/System/time/DST', Math.min(timeoutMs, 3000), 'GET');
  } catch (_) { }

  const hostName = extractXmlValue(ntpXml, 'hostName') || extractXmlValue(ntpXml, 'ipAddress');
  const portNoRaw = extractXmlValue(ntpXml, 'portNo');
  const dstEnable = extractXmlValue(timeXml, 'dstEnable') || extractXmlValue(dstXml, 'enabled') || extractXmlValue(dstXml, 'dstEnable');

  return {
    protocol: 'isapi',
    timeMode: extractXmlValue(timeXml, 'timeMode'),
    localTime: extractXmlValue(timeXml, 'localTime'),
    timeZone: extractXmlValue(timeXml, 'timeZone'),
    dstEnable: dstEnable !== null ? dstEnable : undefined,
    ntpServer: hostName || null,
    ntpPort: portNoRaw ? parseInt(portNoRaw, 10) : null,
    synchronizeInterval: extractXmlValue(ntpXml, 'synchronizeInterval') ? parseInt(extractXmlValue(ntpXml, 'synchronizeInterval'), 10) : null,
    _rawTimeXml: timeXml,
    _rawNtpXml: ntpXml,
    _rawDstXml: dstXml,
    _ntpEndpoint: ntpEndpoint
  };
}

function buildSafeTimeXml(beforeConfig, config, ns) {
  const hasDstTag = beforeConfig && /<dstEnable>/i.test(beforeConfig._rawTimeXml || '');
  const dstPart = hasDstTag ? `\n  <dstEnable>${config.dstEnabled ? 'true' : 'false'}</dstEnable>` : '';
  const timeModeVal = config.ntpEnabled ? 'NTP' : 'manual';

  return `<?xml version="1.0" encoding="UTF-8"?>
<Time version="1.0" xmlns="${ns}">
  <timeMode>${timeModeVal}</timeMode>
  <timeZone>${escapeXml(config.posixTimeZone)}</timeZone>${dstPart}
</Time>`;
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function isNtpServerAlreadyMatching(beforeConfig, config) {
  if (!beforeConfig || !beforeConfig.ntpServer) return false;
  const curServer = String(beforeConfig.ntpServer).trim().toLowerCase();
  const targetServer = String(config.ntpServer).trim().toLowerCase();
  const curPort = beforeConfig.ntpPort ? Number(beforeConfig.ntpPort) : 123;
  const targetPort = Number(config.ntpPort) || 123;
  return curServer === targetServer && curPort === targetPort;
}

async function pushIsapiSystemTime(dvr, config, beforeConfig, timeNs, timeoutMs) {
  const namespacesToTry = [timeNs];
  if (timeNs !== 'http://www.std-cgi.com/ver20/XMLSchema') {
    namespacesToTry.push('http://www.std-cgi.com/ver20/XMLSchema');
  }
  if (timeNs !== 'http://www.hikvision.com/ver20/XMLSchema') {
    namespacesToTry.push('http://www.hikvision.com/ver20/XMLSchema');
  }

  let lastTimeErr = null;
  for (const ns of namespacesToTry) {
    for (let retry = 0; retry < 2; retry++) {
      try {
        const timeBody = buildSafeTimeXml(beforeConfig, config, ns);
        await httpRequestWithAuth(dvr, '/ISAPI/System/time', timeoutMs, 'PUT', timeBody);
        return true;
      } catch (err) {
        lastTimeErr = err;
        if (err.response?.status === 503 && retry === 0) {
          await sleep(600);
          continue;
        }
        break;
      }
    }
  }
  // Beberapa firmware (mis. TDV-5316-H1SV / TDV-5308-H1 V3.4.76) mengembalikan 403 Invalid Operation
  // saat PUT /ISAPI/System/time jika timeMode & timeZone sudah sesuai. Jika beforeConfig sudah cocok, anggap berhasil.
  if (lastTimeErr?.response?.status === 403 && beforeConfig) {
    const targetMode = config.ntpEnabled ? 'NTP' : 'manual';
    const curMode = String(beforeConfig.timeMode || '').trim().toUpperCase();
    const curTz = String(beforeConfig.timeZone || '').trim();
    const targetTz = String(config.posixTimeZone || '').trim();
    const dstOk = config.dstEnabled || String(beforeConfig.dstEnable || 'false').toLowerCase() !== 'true';
    if (curMode === targetMode.toUpperCase() && curTz === targetTz && dstOk) {
      return true;
    }
  }

  throw new Error(`Gagal set TimeZone/NTP Mode ISAPI: ${lastTimeErr?.message || 'Unknown error'}`);
}

async function pushIsapiTimeConfig(dvr, config, beforeConfig, profile, timeoutMs = 5000) {
  const timeNs = detectXmlNamespace(beforeConfig?._rawTimeXml, profile.preferredNamespace);
  const ntpNs = detectXmlNamespace(beforeConfig?._rawNtpXml, timeNs);

  const ntpServerBody = `<?xml version="1.0" encoding="UTF-8"?>
<NTPServer version="1.0" xmlns="${ntpNs}">
  <id>1</id>
  <addressingFormatType>hostname</addressingFormatType>
  <hostName>${escapeXml(config.ntpServer)}</hostName>
  <portNo>${Number(config.ntpPort) || 123}</portNo>
  <synchronizeInterval>${Number(config.synchronizeInterval) || 60}</synchronizeInterval>
</NTPServer>`;

  const ntpListBody = `<?xml version="1.0" encoding="UTF-8"?>
<NTPServerList version="1.0" xmlns="${ntpNs}">
  <NTPServer version="1.0" xmlns="${ntpNs}">
    <id>1</id>
    <addressingFormatType>hostname</addressingFormatType>
    <hostName>${escapeXml(config.ntpServer)}</hostName>
    <portNo>${Number(config.ntpPort) || 123}</portNo>
    <synchronizeInterval>${Number(config.synchronizeInterval) || 60}</synchronizeInterval>
  </NTPServer>
</NTPServerList>`;

  const ntpAttempts = [
    { path: '/ISAPI/System/time/ntpServers/1', body: ntpServerBody },
    { path: '/ISAPI/System/time/ntpServers', body: ntpListBody }
  ];
  if (beforeConfig?._ntpEndpoint === '/ISAPI/System/time/ntpServers') {
    ntpAttempts.reverse();
  }

  const tryPushNtpServers = async () => {
    let lastErr = null;
    for (const attempt of ntpAttempts) {
      try {
        await httpRequestWithAuth(dvr, attempt.path, timeoutMs, 'PUT', attempt.body);
        return { ok: true };
      } catch (err) {
        lastErr = err;
      }
    }
    return { ok: false, err: lastErr };
  };

  // Jika NTP server & port sudah persis sama (misal sudah time.rcoid.com:123),
  // langsung set TimeMode=NTP & TimeZone=CST-8:00:00 tanpa menyentuh /ntpServers
  if (isNtpServerAlreadyMatching(beforeConfig, config)) {
    await pushIsapiSystemTime(dvr, config, beforeConfig, timeNs, timeoutMs);
    await disableSeparateDstIfSupported(dvr, '/ISAPI', beforeConfig, config, timeNs, timeoutMs);
    return;
  }

  // 1. Coba push NTP server dulu
  let ntpRes = await tryPushNtpServers();
  let timeAlreadyPushed = false;

  // 2. Banyak DVR HiLook/Hikvision (DVR-216G-M1/T, NVR-116MH-C(E)) mengembalikan 503
  //    jika /ntpServers di-PUT saat timeMode masih 'manual'. Aktifkan timeMode=NTP dulu lalu retry!
  if (!ntpRes.ok && ntpRes.err?.response?.status === 503) {
    await pushIsapiSystemTime(dvr, config, beforeConfig, timeNs, timeoutMs);
    timeAlreadyPushed = true;
    await sleep(400);
    ntpRes = await tryPushNtpServers();
  }

  if (!ntpRes.ok) {
    throw new Error(`Gagal set NTP server ISAPI: ${ntpRes.err?.message || 'Unknown error'}`);
  }

  // 3. Push TimeMode=NTP, TimeZone=CST-8:00:00 (WITA, DST disabled)
  if (!timeAlreadyPushed) {
    await pushIsapiSystemTime(dvr, config, beforeConfig, timeNs, timeoutMs);
  }
  await disableSeparateDstIfSupported(dvr, '/ISAPI', beforeConfig, config, timeNs, timeoutMs);
}

async function disableSeparateDstIfSupported(dvr, prefix, beforeConfig, config, fallbackNs, timeoutMs) {
  if (!beforeConfig?._rawDstXml || config.dstEnabled) return;
  const enabledVal = extractXmlValue(beforeConfig._rawDstXml, 'enabled') || extractXmlValue(beforeConfig._rawDstXml, 'dstEnable');
  if (String(enabledVal).toLowerCase() !== 'true') return;

  const dstNs = detectXmlNamespace(beforeConfig._rawDstXml, fallbackNs);
  const tagName = /<dstEnable>/i.test(beforeConfig._rawDstXml) ? 'dstEnable' : 'enabled';
  const dstBody = `<?xml version="1.0" encoding="UTF-8"?>
<DST version="1.0" xmlns="${dstNs}">
  <${tagName}>false</${tagName}>
</DST>`;
  try {
    await httpRequestWithAuth(dvr, `${prefix}/System/time/DST`, timeoutMs, 'PUT', dstBody);
  } catch (_) { }
}

// =============================================
//  PSIA ADAPTER (Infinity Legacy)
// =============================================
async function readPsiaTimeConfig(dvr, timeoutMs = 5000) {
  const timeXml = await httpRequestWithAuth(dvr, '/PSIA/System/time', timeoutMs, 'GET');
  let ntpXml = null;
  try {
    ntpXml = await httpRequestWithAuth(dvr, '/PSIA/System/time/ntpServers', timeoutMs, 'GET');
  } catch (_) {
    try {
      ntpXml = await httpRequestWithAuth(dvr, '/PSIA/System/time/ntpServers/1', timeoutMs, 'GET');
    } catch (__) { }
  }

  const hostName = extractXmlValue(ntpXml, 'hostName') || extractXmlValue(ntpXml, 'ipAddress');
  const portNoRaw = extractXmlValue(ntpXml, 'portNo');
  const dstEnable = extractXmlValue(timeXml, 'dstEnable');

  return {
    protocol: 'psia',
    timeMode: extractXmlValue(timeXml, 'timeMode'),
    localTime: extractXmlValue(timeXml, 'localTime'),
    timeZone: extractXmlValue(timeXml, 'timeZone'),
    dstEnable: dstEnable !== null ? dstEnable : undefined,
    ntpServer: hostName || null,
    ntpPort: portNoRaw ? parseInt(portNoRaw, 10) : null,
    _rawTimeXml: timeXml,
    _rawNtpXml: ntpXml
  };
}

async function pushPsiaTimeConfig(dvr, config, beforeConfig, timeoutMs = 5000) {
  const ns = detectXmlNamespace(beforeConfig?._rawTimeXml, 'http://www.psia.org/schemas/Device/1.0');
  const ntpListBody = `<?xml version="1.0" encoding="UTF-8"?>
<NTPServerList version="1.0" xmlns="${ns}">
  <NTPServer version="1.0" xmlns="${ns}">
    <id>1</id>
    <addressingFormatType>hostname</addressingFormatType>
    <hostName>${escapeXml(config.ntpServer)}</hostName>
    <portNo>${Number(config.ntpPort) || 123}</portNo>
    <synchronizeInterval>${Number(config.synchronizeInterval) || 60}</synchronizeInterval>
  </NTPServer>
</NTPServerList>`;

  const ntpSingleBody = `<?xml version="1.0" encoding="UTF-8"?>
<NTPServer version="1.0" xmlns="${ns}">
  <id>1</id>
  <addressingFormatType>hostname</addressingFormatType>
  <hostName>${escapeXml(config.ntpServer)}</hostName>
  <portNo>${Number(config.ntpPort) || 123}</portNo>
  <synchronizeInterval>${Number(config.synchronizeInterval) || 60}</synchronizeInterval>
</NTPServer>`;

  let ntpOk = false;
  let lastErr = null;
  for (const [p, b] of [['/PSIA/System/time/ntpServers/1', ntpSingleBody], ['/PSIA/System/time/ntpServers', ntpListBody]]) {
    try {
      await httpRequestWithAuth(dvr, p, timeoutMs, 'PUT', b);
      ntpOk = true;
      break;
    } catch (err) {
      lastErr = err;
    }
  }
  if (!ntpOk) {
    throw new Error(`Gagal set NTP server PSIA: ${lastErr?.message || 'Unknown error'}`);
  }

  const timeBody = buildSafeTimeXml(beforeConfig, config, ns);
  await httpRequestWithAuth(dvr, '/PSIA/System/time', timeoutMs, 'PUT', timeBody);
}

// =============================================
//  ONVIF ADAPTER
// =============================================
function connectOnvif(dvr, timeoutMs = 6000) {
  return new Promise((resolve, reject) => {
    const cam = new Cam({
      hostname: dvr.ip_address,
      port: dvr.onvif_port || dvr.port || 80,
      username: dvr.username,
      password: dvr.password,
      timeout: timeoutMs
    }, function (err) {
      if (err) return reject(err);
      resolve(cam);
    });
  });
}

function onvifCall(cam, method, ...args) {
  return new Promise((resolve, reject) => {
    if (typeof cam[method] !== 'function') {
      return reject(new Error(`Metode ONVIF ${method} tidak tersedia`));
    }
    cam[method](...args, (err, result) => {
      if (err) return reject(err);
      resolve(result);
    });
  });
}

async function readOnvifTimeConfig(cam) {
  const sysTime = await onvifCall(cam, 'getSystemDateAndTime');
  let ntpInfo = null;
  try {
    ntpInfo = await onvifCall(cam, 'getNTP');
  } catch (_) { }

  const ntpManual = ntpInfo?.NTPManual;
  const firstNtp = Array.isArray(ntpManual) ? ntpManual[0] : ntpManual;
  const ntpServer = firstNtp?.DNSname || firstNtp?.IPv4Address || null;

  return {
    protocol: 'onvif',
    timeMode: sysTime?.dateTimeType || null,
    localTime: sysTime?.localDateTime ? new Date(sysTime.localDateTime).toISOString() : null,
    timeZone: sysTime?.timeZone?.TZ || null,
    dstEnable: sysTime?.daylightSavings !== undefined ? String(Boolean(sysTime.daylightSavings)) : 'false',
    ntpServer,
    ntpPort: ntpServer ? 123 : null
  };
}

async function pushOnvifTimeConfig(cam, config) {
  await onvifCall(cam, 'setNTP', {
    fromDHCP: false,
    NTPManual: [{ type: 'DNS', DNSname: config.ntpServer }]
  });
  await onvifCall(cam, 'setSystemDateAndTime', {
    dateTimeType: config.ntpEnabled ? 'NTP' : 'Manual',
    daylightSavings: Boolean(config.dstEnabled),
    timezone: config.onvifTimeZone
  });
}

// =============================================
//  VERIFICATION ENGINE
// =============================================
function verifyTimeConfig(afterConfig, expectedConfig) {
  const checks = {
    ntpEnabled: false,
    timeZone: false,
    dstDisabled: false,
    ntpServer: false,
    ntpPort: false
  };
  const issues = [];

  // 1. NTP Synchronization Enabled
  if (afterConfig.timeMode && String(afterConfig.timeMode).trim().toUpperCase() === 'NTP') {
    checks.ntpEnabled = true;
  } else {
    issues.push(`timeMode=${afterConfig.timeMode || 'kosong'} (harus NTP)`);
  }

  // 2. Time Zone GMT+8 (CST-8:00:00 / CST-8 / +08:00 / Asia/Makassar)
  const tz = String(afterConfig.timeZone || '').trim();
  const isGmt8 = /^(CST-8(?::00:00)?|UTC\+0?8:00|GMT\+0?8:00|\+08:00|Asia\/Makassar)$/i.test(tz);
  if (isGmt8) {
    checks.timeZone = true;
  } else {
    issues.push(`timeZone=${tz || 'kosong'} (harus GMT+8 / CST-8:00:00)`);
  }

  // 3. DST Disabled
  const hasDstRule = /DST/i.test(tz);
  const dstExplicitlyTrue = String(afterConfig.dstEnable || '').toLowerCase() === 'true';
  if (!hasDstRule && !dstExplicitlyTrue) {
    checks.dstDisabled = true;
  } else {
    issues.push(`DST masih aktif (timeZone=${tz}, dstEnable=${afterConfig.dstEnable})`);
  }

  // 4. NTP Server & Port
  if (afterConfig.ntpServer) {
    if (String(afterConfig.ntpServer).trim().toLowerCase() === expectedConfig.ntpServer.toLowerCase()) {
      checks.ntpServer = true;
    } else {
      issues.push(`ntpServer=${afterConfig.ntpServer} (harus ${expectedConfig.ntpServer})`);
    }
  } else {
    // Beberapa firmware tidak mengembalikan ntpServer di GET setelah set, anggap warning ringan jika tidak ada
    issues.push('ntpServer tidak terbaca saat verifikasi');
  }

  if (afterConfig.ntpPort !== null && afterConfig.ntpPort !== undefined) {
    if (Number(afterConfig.ntpPort) === Number(expectedConfig.ntpPort)) {
      checks.ntpPort = true;
    } else {
      issues.push(`ntpPort=${afterConfig.ntpPort} (harus ${expectedConfig.ntpPort})`);
    }
  } else if (afterConfig.protocol === 'onvif') {
    // ONVIF SetNTP tidak memiliki field port (selalu 123 standar)
    checks.ntpPort = true;
  } else {
    issues.push('ntpPort tidak terbaca saat verifikasi');
  }

  const verified = checks.ntpEnabled && checks.timeZone && checks.dstDisabled && checks.ntpServer && checks.ntpPort;
  return { verified, checks, issues };
}

function sanitizeConfigForAudit(cfg) {
  if (!cfg) return null;
  const { _rawTimeXml, _rawNtpXml, _ntpEndpoint, ...clean } = cfg;
  return clean;
}

// =============================================
//  SINGLE DVR NTP + TIMEZONE PUSH & VERIFY
// =============================================
async function pushAndVerifyDvrTimeConfig(dvr, customConfig = {}, context = {}) {
  const config = { ...DEFAULT_NTP_CONFIG, ...customConfig };
  const timeoutMs = context.timeoutMs || 5000;
  const action = context.action || 'SINGLE_NTP_PUSH';
  const attemptNo = context.attemptNo || 1;
  const jobId = context.jobId || null;
  const userId = context.userId || null;
  const username = context.username || 'system';

  if (!dvr.ip_address || dvr.ip_address === '0.0.0.0' || !dvr.ip_address.includes('.')) {
    const errMsg = 'IP address DVR belum diisi / tidak valid';
    recordNtpAuditLog({
      jobId, userId, username, dvr, action,
      beforeConfig: null, afterConfig: null,
      verified: false, status: 'failed', errorMessage: errMsg, attemptNo
    });
    return { success: false, offline: true, verified: false, error: errMsg };
  }

  const profile = detectDeviceProfile(dvr);
  let beforeConfig = null;
  let afterConfig = null;
  let usedProtocol = null;
  let lastError = null;
  const protoErrors = [];
  const samePortForOnvif = (dvr.onvif_port || dvr.port || 80) === (dvr.port || 80);

  for (const proto of profile.protocols) {
    try {
      if (proto === 'isapi') {
        beforeConfig = await readIsapiTimeConfig(dvr, timeoutMs);
        await pushIsapiTimeConfig(dvr, config, beforeConfig, profile, timeoutMs);
        afterConfig = await readIsapiTimeConfig(dvr, timeoutMs);
        usedProtocol = 'isapi';
        break;
      } else if (proto === 'psia') {
        beforeConfig = await readPsiaTimeConfig(dvr, timeoutMs);
        await pushPsiaTimeConfig(dvr, config, beforeConfig, timeoutMs);
        afterConfig = await readPsiaTimeConfig(dvr, timeoutMs);
        usedProtocol = 'psia';
        break;
      } else if (proto === 'onvif') {
        const cam = await connectOnvif(dvr, timeoutMs);
        beforeConfig = await readOnvifTimeConfig(cam);
        await pushOnvifTimeConfig(cam, config);
        afterConfig = await readOnvifTimeConfig(cam);
        usedProtocol = 'onvif';
        break;
      }
    } catch (err) {
      lastError = err;
      const netErr = isOfflineOrNetworkError(err);
      protoErrors.push({ proto, error: err.message, offline: netErr });
      // Jika error jaringan/offline pada port yang sama, tidak perlu coba protokol lain
      if (netErr && (dvr.protocol !== 'auto' || samePortForOnvif)) {
        break;
      }
    }
  }

  if (!afterConfig) {
    let errMsg = lastError ? lastError.message : 'Gagal menghubungi DVR dengan semua protokol';
    if (protoErrors.length > 1 && /Wrong ONVIF SOAP response/i.test(errMsg)) {
      errMsg = protoErrors
        .map(p => `${p.proto.toUpperCase()}: ${/Wrong ONVIF SOAP response/i.test(p.error) ? 'Bukan endpoint ONVIF SOAP (respons HTML/non-SOAP)' : p.error}`)
        .join(' | ');
    }
    const offline = protoErrors.some(p => p.offline) || isOfflineOrNetworkError(lastError) || dvr.status === 'offline';
    recordNtpAuditLog({
      jobId, userId, username, dvr, action,
      beforeConfig: sanitizeConfigForAudit(beforeConfig),
      afterConfig: null,
      verified: false,
      status: 'failed',
      errorMessage: errMsg,
      attemptNo
    });
    return {
      success: false,
      offline,
      verified: false,
      error: errMsg,
      brand: profile.brand,
      protocol: usedProtocol || dvr.protocol
    };
  }

function formatWitaIso(dateObj) {
  // Format tepat di GMT+8 (WITA / Asia/Makassar), bebas dari timezone OS server
  const witaMs = dateObj.getTime() + 8 * 3600 * 1000;
  const d = new Date(witaMs);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}+08:00`;
}

async function seedWitaClockAndReenableNtp(dvr, usedProtocol, config, beforeConfig, profile, timeoutMs) {
  const refNow = await getReferenceTime(config.ntpServer, config.ntpPort);
  const witaTime = formatWitaIso(refNow);
  const timePath = usedProtocol === 'psia' ? '/PSIA/System/time' : '/ISAPI/System/time';
  const defaultNs = usedProtocol === 'psia'
    ? 'http://www.psia.org/schemas/Device/1.0'
    : profile.preferredNamespace;
  const ns = detectXmlNamespace(beforeConfig?._rawTimeXml, defaultNs);
  const hasDstTag = beforeConfig && /<dstEnable>/i.test(beforeConfig._rawTimeXml || '');
  const dstPart = hasDstTag ? `\n  <dstEnable>${config.dstEnabled ? 'true' : 'false'}</dstEnable>` : '';

  const manualBody = `<?xml version="1.0" encoding="UTF-8"?>
<Time version="1.0" xmlns="${ns}">
  <timeMode>manual</timeMode>
  <localTime>${witaTime}</localTime>
  <timeZone>${escapeXml(config.posixTimeZone)}</timeZone>${dstPart}
</Time>`;

  await httpRequestWithAuth(dvr, timePath, timeoutMs, 'PUT', manualBody);
  await sleep(300);

  const ntpBody = buildSafeTimeXml(beforeConfig, config, ns);
  await httpRequestWithAuth(dvr, timePath, timeoutMs, 'PUT', ntpBody);
}

  let refNow = await getReferenceTime(config.ntpServer, config.ntpPort);
  let clockCorrected = false;
  let dvrDate = parseDvrTimestamp(afterConfig.localTime);
  let diffSeconds = dvrDate ? Math.round((dvrDate.getTime() - refNow.getTime()) / 1000) : null;

  // Jika konfigurasi NTP & TimeZone sudah masuk tapi jam RTC DVR masih meleset > 2 menit
  // (sering terjadi jika DVR di VPN/NAT belum selesai poll NTP atau UDP 123 diblokir):
  // 1) Tunggu 1.5 detik lalu baca ulang apakah NTP sudah menyinkronkan jamnya
  // 2) Jika masih > 2 menit, koreksi jam RTC ke waktu WITA sekarang lalu aktifkan NTP lagi
  if (diffSeconds !== null && Math.abs(diffSeconds) > 120 && (usedProtocol === 'isapi' || usedProtocol === 'psia')) {
    try {
      await sleep(1500);
      afterConfig = usedProtocol === 'psia'
        ? await readPsiaTimeConfig(dvr, timeoutMs)
        : await readIsapiTimeConfig(dvr, timeoutMs);
      refNow = await getReferenceTime(config.ntpServer, config.ntpPort);
      dvrDate = parseDvrTimestamp(afterConfig.localTime);
      diffSeconds = dvrDate ? Math.round((dvrDate.getTime() - refNow.getTime()) / 1000) : null;

      if (diffSeconds !== null && Math.abs(diffSeconds) > 120) {
        await seedWitaClockAndReenableNtp(dvr, usedProtocol, config, beforeConfig, profile, timeoutMs);
        clockCorrected = true;
        afterConfig = usedProtocol === 'psia'
          ? await readPsiaTimeConfig(dvr, timeoutMs)
          : await readIsapiTimeConfig(dvr, timeoutMs);
        refNow = await getReferenceTime(config.ntpServer, config.ntpPort);
        dvrDate = parseDvrTimestamp(afterConfig.localTime);
        diffSeconds = dvrDate ? Math.round((dvrDate.getTime() - refNow.getTime()) / 1000) : null;
      }
    } catch (_) { }
  }

  const verification = verifyTimeConfig(afterConfig, config);
  if (diffSeconds !== null && Math.abs(diffSeconds) > 120) {
    verification.checks.clockSynced = false;
    verification.verified = false;
    verification.issues.push(`jam DVR masih selisih ${diffSeconds} detik dari WITA`);
  } else {
    verification.checks.clockSynced = true;
  }

  // Update database dvr_devices dengan info konfigurasi & waktu terbaru
  try {
    db.prepare(`
      UPDATE dvr_devices
      SET protocol = COALESCE(NULLIF(?, ''), protocol),
          device_time = COALESCE(?, device_time),
          time_diff_seconds = COALESCE(?, time_diff_seconds),
          time_synced_at = datetime('now','localtime'),
          ntp_server = ?,
          time_zone = ?,
          time_mode = ?,
          ntp_verified_at = CASE WHEN ? = 1 THEN datetime('now','localtime') ELSE ntp_verified_at END
      WHERE id = ?
    `).run(
      dvr.protocol === 'auto' ? usedProtocol : null,
      afterConfig.localTime || null,
      diffSeconds,
      afterConfig.ntpServer || config.ntpServer,
      afterConfig.timeZone || config.posixTimeZone,
      afterConfig.timeMode || 'NTP',
      verification.verified ? 1 : 0,
      dvr.id
    );
  } catch (dbErr) {
    console.warn(`[NTP-Sync] Gagal update DB DVR ${dvr.id}:`, dbErr.message);
  }

  const status = verification.verified ? 'success' : 'failed';
  const errMsg = verification.verified ? null : `Verifikasi gagal: ${verification.issues.join('; ')}`;

  // Sync rutin otomatis (tanpa user) yang tidak mengubah apa pun tidak dicatat: konfigurasi
  // DVR sudah benar sebelum push, hasil terverifikasi, dan jam tidak perlu dikoreksi.
  // Tanpa ini job Sync-Time 10 menit menulis ~65 ribu baris audit per hari.
  const routineNoop = !userId && verification.verified && !clockCorrected
    && verifyTimeConfig(beforeConfig, config).verified;
  if (!routineNoop) recordNtpAuditLog({
    jobId, userId, username,
    dvr: { ...dvr, protocol: usedProtocol || dvr.protocol },
    action,
    beforeConfig: sanitizeConfigForAudit(beforeConfig),
    afterConfig: { ...sanitizeConfigForAudit(afterConfig), diffSeconds, checks: verification.checks },
    verified: verification.verified,
    status,
    errorMessage: errMsg,
    attemptNo
  });

  return {
    success: verification.verified,
    offline: false,
    verified: verification.verified,
    brand: profile.brand,
    protocol: usedProtocol,
    before: sanitizeConfigForAudit(beforeConfig),
    after: sanitizeConfigForAudit(afterConfig),
    checks: verification.checks,
    diffSeconds,
    error: errMsg
  };
}

function recordNtpAuditLog({ jobId, userId, username, dvr, action, beforeConfig, afterConfig, verified, status, errorMessage, attemptNo }) {
  try {
    db.prepare(`
      INSERT INTO ntp_audit_logs (
        job_id, user_id, username, dvr_id, dvr_name, ip_address, model, protocol,
        action, before_config, after_config, verified, status, error_message, attempt_no
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      jobId || null,
      userId || null,
      username || 'system',
      dvr.id,
      dvr.name || null,
      dvr.ip_address || null,
      dvr.model || null,
      dvr.protocol || null,
      action,
      beforeConfig ? JSON.stringify(beforeConfig) : null,
      afterConfig ? JSON.stringify(afterConfig) : null,
      verified ? 1 : 0,
      status,
      errorMessage || null,
      attemptNo || 1
    );
  } catch (err) {
    console.warn('[NTP-Audit] Gagal menyimpan audit log:', err.message);
  }
}

// =============================================
//  AUTO-RETRY QUEUE FOR OFFLINE DVRs
// =============================================
const RETRY_BACKOFF_SECONDS = [60, 180, 300]; // 1m, 3m, 5m

function enqueueNtpRetry(dvrId, jobId, userId, username, config, errorMessage, maxAttempts = 3) {
  const delaySec = RETRY_BACKOFF_SECONDS[0];
  try {
    db.prepare(`
      INSERT INTO ntp_retry_queue (job_id, dvr_id, user_id, username, target_config, attempts, max_attempts, status, last_error, next_retry_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 0, ?, 'pending', ?, datetime('now','localtime', '+' || ? || ' seconds'), datetime('now','localtime'))
      ON CONFLICT(dvr_id) DO UPDATE SET
        job_id = excluded.job_id,
        user_id = excluded.user_id,
        username = excluded.username,
        target_config = excluded.target_config,
        attempts = 0,
        max_attempts = excluded.max_attempts,
        status = 'pending',
        last_error = excluded.last_error,
        next_retry_at = excluded.next_retry_at,
        updated_at = datetime('now','localtime')
    `).run(jobId, dvrId, userId || null, username || 'system', JSON.stringify(config), maxAttempts, errorMessage || 'DVR offline', delaySec);
  } catch (err) {
    console.warn(`[NTP-Retry] Gagal enqueue retry DVR ${dvrId}:`, err.message);
  }
}

function clearNtpRetry(dvrId) {
  try {
    db.prepare(`DELETE FROM ntp_retry_queue WHERE dvr_id = ?`).run(dvrId);
  } catch (_) { }
}

let isProcessingRetryQueue = false;

async function processNtpRetryQueue() {
  if (isProcessingRetryQueue) return { processed: 0, skipped: true };
  isProcessingRetryQueue = true;

  let processed = 0;
  let succeeded = 0;
  let failed = 0;

  try {
    const dueItems = db.prepare(`
      SELECT q.*, d.name, d.ip_address, d.port, d.username as dvr_user, d.password as dvr_pass,
             d.model, d.protocol, d.onvif_port, d.is_active
      FROM ntp_retry_queue q
      INNER JOIN dvr_devices d ON d.id = q.dvr_id
      WHERE q.status = 'pending' AND q.next_retry_at <= datetime('now','localtime')
      ORDER BY q.next_retry_at ASC
      LIMIT 30
    `).all();

    if (dueItems.length === 0) return { processed: 0, succeeded: 0, failed: 0 };

    await runWithConcurrency(dueItems, 10, async (item) => {
      if (!item.is_active) {
        db.prepare(`UPDATE ntp_retry_queue SET status = 'cancelled', updated_at = datetime('now','localtime') WHERE id = ?`).run(item.id);
        return;
      }

      processed++;
      const nextAttempt = item.attempts + 1;
      let targetConfig = DEFAULT_NTP_CONFIG;
      try {
        targetConfig = { ...DEFAULT_NTP_CONFIG, ...JSON.parse(item.target_config) };
      } catch (_) { }

      const dvr = {
        id: item.dvr_id,
        name: item.name,
        ip_address: item.ip_address,
        port: item.port,
        username: item.dvr_user,
        password: item.dvr_pass,
        model: item.model,
        protocol: item.protocol,
        onvif_port: item.onvif_port
      };

      const res = await pushAndVerifyDvrTimeConfig(dvr, targetConfig, {
        action: 'AUTO_RETRY_NTP_PUSH',
        attemptNo: nextAttempt + 1,
        jobId: item.job_id,
        userId: item.user_id,
        username: item.username || 'system'
      });

      if (res.success) {
        succeeded++;
        db.prepare(`
          UPDATE ntp_retry_queue
          SET status = 'completed', attempts = ?, last_error = NULL, updated_at = datetime('now','localtime')
          WHERE id = ?
        `).run(nextAttempt, item.id);
      } else if (nextAttempt >= item.max_attempts || !res.offline) {
        failed++;
        db.prepare(`
          UPDATE ntp_retry_queue
          SET status = 'exhausted', attempts = ?, last_error = ?, updated_at = datetime('now','localtime')
          WHERE id = ?
        `).run(nextAttempt, res.error || 'Gagal setelah retry maksimal', item.id);
      } else {
        failed++;
        const delaySec = RETRY_BACKOFF_SECONDS[Math.min(nextAttempt, RETRY_BACKOFF_SECONDS.length - 1)];
        db.prepare(`
          UPDATE ntp_retry_queue
          SET attempts = ?, last_error = ?,
              next_retry_at = datetime('now','localtime', '+' || ? || ' seconds'),
              updated_at = datetime('now','localtime')
          WHERE id = ?
        `).run(nextAttempt, res.error || 'DVR masih offline', delaySec, item.id);
      }
    });
  } finally {
    isProcessingRetryQueue = false;
  }

  return { processed, succeeded, failed };
}

// =============================================
//  BULK PUSH ORCHESTRATOR
// =============================================
async function runWithConcurrency(items, concurrency, fn) {
  let index = 0;
  async function worker() {
    while (index < items.length) {
      const curIdx = index++;
      await fn(items[curIdx], curIdx);
    }
  }
  const workerCount = Math.min(concurrency, Math.max(1, items.length));
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
}

let bulkNtpJobState = {
  isRunning: false,
  jobId: null,
  startedAt: null,
  finishedAt: null,
  config: DEFAULT_NTP_CONFIG,
  total: 0,
  completed: 0,
  success: 0,
  failed: 0,
  queuedForRetry: 0,
  results: []
};

function getBulkNtpStatus() {
  return bulkNtpJobState;
}

async function startBulkNtpPush({ devices, config = {}, user = {}, autoRetryOffline = true, maxRetries = 3 }) {
  if (bulkNtpJobState.isRunning) {
    return { alreadyRunning: true, state: bulkNtpJobState };
  }

  const targetConfig = { ...DEFAULT_NTP_CONFIG, ...config };
  const jobId = `ntp_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;

  bulkNtpJobState = {
    isRunning: true,
    jobId,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    config: targetConfig,
    total: devices.length,
    completed: 0,
    success: 0,
    failed: 0,
    queuedForRetry: 0,
    results: devices.map(d => ({
      dvr_id: d.id,
      name: d.name,
      ip_address: d.ip_address,
      model: d.model || '-',
      protocol: d.protocol || 'auto',
      status: 'pending',
      verified: false,
      error: null,
      diffSeconds: null,
      after: null
    }))
  };

  // Jalankan di background agar endpoint tidak timeout
  (async () => {
    try {
      await runWithConcurrency(devices, 12, async (dvr, idx) => {
        const entry = bulkNtpJobState.results[idx];
        entry.status = 'running';

        try {
          const res = await pushAndVerifyDvrTimeConfig(dvr, targetConfig, {
            action: 'BULK_NTP_PUSH',
            attemptNo: 1,
            jobId,
            userId: user.id || null,
            username: user.username || 'system',
            timeoutMs: 5000
          });

          entry.protocol = res.protocol || entry.protocol;
          entry.brand = res.brand;
          entry.verified = Boolean(res.verified);
          entry.diffSeconds = res.diffSeconds ?? null;
          entry.after = res.after || null;
          entry.checks = res.checks || null;

          if (res.success) {
            entry.status = 'success';
            entry.error = null;
            bulkNtpJobState.success++;
            clearNtpRetry(dvr.id);
          } else if (res.offline && autoRetryOffline) {
            entry.status = 'retrying';
            entry.error = res.error;
            bulkNtpJobState.queuedForRetry++;
            bulkNtpJobState.failed++;
            enqueueNtpRetry(dvr.id, jobId, user.id, user.username, targetConfig, res.error, maxRetries);
          } else {
            entry.status = 'failed';
            entry.error = res.error || 'Gagal verifikasi';
            bulkNtpJobState.failed++;
          }
        } catch (err) {
          entry.status = 'failed';
          entry.error = err.message;
          bulkNtpJobState.failed++;
        } finally {
          bulkNtpJobState.completed++;
        }
      });

      // Simpan ringkasan ke activity_logs
      try {
        db.prepare(`INSERT INTO activity_logs (user_id, action, detail) VALUES (?, ?, ?)`).run(
          user.id || null,
          'BULK_NTP_PUSH',
          `Bulk push NTP (${targetConfig.ntpServer}:${targetConfig.ntpPort}, ${targetConfig.timeZone}, DST off): ${bulkNtpJobState.success}/${bulkNtpJobState.total} berhasil, ${bulkNtpJobState.failed} gagal (${bulkNtpJobState.queuedForRetry} antri retry)`
        );
      } catch (_) { }
    } finally {
      bulkNtpJobState.isRunning = false;
      bulkNtpJobState.finishedAt = new Date().toISOString();
    }
  })();

  return { alreadyRunning: false, state: bulkNtpJobState };
}

module.exports = {
  DEFAULT_NTP_CONFIG,
  getReferenceTime,
  checkDVRTime,
  detectDeviceProfile,
  pushAndVerifyDvrTimeConfig,
  verifyTimeConfig,
  startBulkNtpPush,
  getBulkNtpStatus,
  processNtpRetryQueue,
  enqueueNtpRetry,
  isOfflineOrNetworkError
};
