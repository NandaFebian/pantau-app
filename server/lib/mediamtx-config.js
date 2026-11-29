/**
 * lib/mediamtx-config.js — Generator konfigurasi MediaMTX dari database SQLite.
 *
 * Fungsi utama:
 *   generatePathsConfig()  → object paths untuk mediamtx.yml
 *   writeMediamtxConfig()  → tulis file mediamtx.yml lengkap
 *   reloadMediamtx()       → panggil API MediaMTX untuk reload config
 *
 * Path format: cctv/{deviceId}/{channelNumber}/{main|sub}
 * Source: rtsp://user:pass@ip:port/path (dari cctv_devices + cctv_cameras)
 */

const fs = require('fs');
const path = require('path');
const http = require('http');
const db = require('../database');
const { decrypt } = require('./cctv-crypto');

// Default config dari template
const TEMPLATE_PATH = path.join(__dirname, '..', '..', 'config', 'mediamtx.yml');
const OUTPUT_PATH = process.env.MEDIAMTX_CONFIG_PATH
  || path.join(__dirname, '..', '..', 'config', 'mediamtx-generated.yml');

// MediaMTX API (default)
const MEDIAMTX_API = process.env.MEDIAMTX_API || 'http://127.0.0.1:9997';

// Port Node.js (untuk auth hook URL)
const NODE_PORT = process.env.PORT || 3002;

/**
 * Bangun RTSP path berdasarkan brand & channel
 */
function buildStreamPath(brand, channelNumber, device, streamType) {
  const b = (brand || 'hikvision').toLowerCase();

  // Cek override template di device
  if (streamType === 'main' && device.main_stream_tpl) {
    return device.main_stream_tpl.replace('{ch}', channelNumber);
  }
  if (streamType === 'sub' && device.sub_stream_tpl) {
    return device.sub_stream_tpl.replace('{ch}', channelNumber);
  }

  if (b === 'dahua') {
    return streamType === 'main'
      ? `/cam/realmonitor?channel=${channelNumber}&subtype=0`
      : `/cam/realmonitor?channel=${channelNumber}&subtype=1`;
  }

  // Hikvision (default)
  const ch2 = String(channelNumber).padStart(2, '0');
  return streamType === 'main'
    ? `/Streaming/Channels/${ch2}01`
    : `/Streaming/Channels/${ch2}02`;
}

/**
 * Generate object paths dari database.
 * @returns {Object} paths config object
 */
function generatePathsConfig() {
  const devices = db.prepare(`
    SELECT * FROM cctv_devices WHERE status != 'deleted'
  `).all();

  const paths = {};

  for (const device of devices) {
    let password;
    try {
      password = decrypt(device.encrypted_password);
    } catch (err) {
      console.error(`[MediaMTX Config] Gagal decrypt password device ${device.id} (${device.name}):`, err.message);
      continue;
    }

    const cameras = db.prepare(`
      SELECT * FROM cctv_cameras WHERE device_id = ? AND enabled = 1
    `).all(device.id);

    for (const cam of cameras) {
      // Dua stream per kamera: main & sub
      for (const type of ['main', 'sub']) {
        const streamPath = cam[`${type}_stream_path`]
          || buildStreamPath(device.brand, cam.channel_number, device, type);

        const rtspUrl = `rtsp://${encodeURIComponent(device.username)}:${encodeURIComponent(password)}@${device.ip_address}:${device.rtsp_port}${streamPath}`;
        const pathKey = `cctv/${device.id}/${cam.channel_number}/${type}`;

        paths[pathKey] = {
          source: rtspUrl,
          sourceOnDemand: true,
          sourceOnDemandStartTimeout: '10s',
          sourceOnDemandCloseAfterIdleTimeout: '30s',
          maxReaders: 10
        };
      }
    }
  }

  return paths;
}

/**
 * Baca template, inject paths, tulis ke file output.
 * @param {string} [outputPath] - path file output (default: config/mediamtx-generated.yml)
 * @returns {{ pathCount: number, outputPath: string }}
 */
function writeMediamtxConfig(outputPath) {
  const outPath = outputPath || OUTPUT_PATH;
  const paths = generatePathsConfig();
  const pathCount = Object.keys(paths).length;

  // Baca template
  let template;
  try {
    template = fs.readFileSync(TEMPLATE_PATH, 'utf8');
  } catch (err) {
    throw new Error(`Gagal baca template mediamtx.yml: ${err.message}`);
  }

  // Ganti auth URL dengan port aktual
  template = template.replace(
    /authHTTPAddress:.*/,
    `authHTTPAddress: http://127.0.0.1:${NODE_PORT}/api/cctv/auth/validate-stream`
  );

  // Bangun YAML paths section
  let pathsYaml = 'paths:\n';
  if (pathCount === 0) {
    pathsYaml += '  # Belum ada kamera CCTV yang dikonfigurasi\n';
    pathsYaml += '  # Tambahkan device dan kamera via API, lalu generate ulang config ini\n';
  } else {
    for (const [key, cfg] of Object.entries(paths)) {
      pathsYaml += `  ${key}:\n`;
      pathsYaml += `    source: ${cfg.source}\n`;
      pathsYaml += `    sourceOnDemand: ${cfg.sourceOnDemand}\n`;
      pathsYaml += `    sourceOnDemandStartTimeout: ${cfg.sourceOnDemandStartTimeout}\n`;
      pathsYaml += `    sourceOnDemandCloseAfterIdleTimeout: ${cfg.sourceOnDemandCloseAfterIdleTimeout}\n`;
      pathsYaml += `    maxReaders: ${cfg.maxReaders}\n`;
      pathsYaml += `\n`;
    }
  }

  // Ganti section paths di template
  const pathsSectionRegex = /^paths:[\s\S]*/m;
  const finalConfig = template.replace(pathsSectionRegex, pathsYaml);

  // Tulis file
  const dir = path.dirname(outPath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(outPath, finalConfig, 'utf8');

  console.log(`[MediaMTX Config] ${pathCount} path ditulis ke ${outPath}`);
  return { pathCount, outputPath: outPath };
}

/**
 * Panggil MediaMTX API untuk reload konfigurasi (hot reload).
 * MediaMTX v1.x mendukung PATCH /v3/config/paths/{name} per path.
 * Untuk full reload, restart proses MediaMTX (systemctl restart mediamtx).
 *
 * @returns {Promise<{ success: boolean, message: string }>}
 */
function reloadMediamtx() {
  return new Promise((resolve) => {
    const paths = generatePathsConfig();
    const pathEntries = Object.entries(paths);

    if (pathEntries.length === 0) {
      return resolve({ success: true, message: 'Tidak ada path untuk dikonfigurasi' });
    }

    // Gunakan MediaMTX REST API v3: add/update per path
    let completed = 0;
    let errors = 0;

    for (const [pathKey, cfg] of pathEntries) {
      const postData = JSON.stringify({
        source: cfg.source,
        sourceOnDemand: cfg.sourceOnDemand,
        sourceOnDemandStartTimeout: cfg.sourceOnDemandStartTimeout,
        sourceOnDemandCloseAfterIdleTimeout: cfg.sourceOnDemandCloseAfterIdleTimeout,
        maxReaders: cfg.maxReaders
      });

      const apiUrl = new URL(`${MEDIAMTX_API}/v3/config/paths/add/${pathKey}`);

      const options = {
        hostname: apiUrl.hostname,
        port: apiUrl.port,
        path: apiUrl.pathname,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(postData)
        },
        timeout: 5000
      };

      const req = http.request(options, (res) => {
        let body = '';
        res.on('data', (chunk) => { body += chunk; });
        res.on('end', () => {
          if (res.statusCode >= 400) {
            // Jika path sudah ada, coba PATCH (update)
            const patchOptions = {
              ...options,
              path: `/v3/config/paths/edit/${pathKey}`,
              method: 'PATCH'
            };
            const patchReq = http.request(patchOptions, (patchRes) => {
              completed++;
              if (patchRes.statusCode >= 400) errors++;
              patchRes.resume();
              if (completed === pathEntries.length) {
                resolve({
                  success: errors === 0,
                  message: `${completed} paths diproses, ${errors} error`
                });
              }
            });
            patchReq.on('error', () => { completed++; errors++; checkDone(); });
            patchReq.write(postData);
            patchReq.end();
          } else {
            completed++;
            if (completed === pathEntries.length) {
              resolve({
                success: errors === 0,
                message: `${completed} paths diproses, ${errors} error`
              });
            }
          }
        });
      });

      req.on('error', () => {
        completed++;
        errors++;
        if (completed === pathEntries.length) {
          resolve({
            success: false,
            message: `MediaMTX API tidak dapat dihubungi (${MEDIAMTX_API}). Pastikan MediaMTX berjalan.`
          });
        }
      });

      req.write(postData);
      req.end();
    }
  });
}

module.exports = { generatePathsConfig, writeMediamtxConfig, reloadMediamtx };
