const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

require('../env');

// Kredensial QNAP hanya dari environment (.env) — tidak ada default di kode.
const QNAP_CONFIG = {
  protocol: (process.env.QNAP_PROTOCOL || 'ftp').toLowerCase(), // 'ftp' | 'smb'
  host: process.env.QNAP_HOST || '',
  ftpPort: parseInt(process.env.QNAP_FTP_PORT, 10) || 21,
  ftpRoot: sanitizeSubpathOrEmpty(process.env.QNAP_FTP_ROOT || 'LAYOUT STORE'),
  user: process.env.QNAP_USER || '',
  password: process.env.QNAP_PASS || ''
};

function sanitizeSubpathOrEmpty(subpath) {
  try {
    return sanitizeSubpath(subpath);
  } catch (_) {
    return '';
  }
}

function sanitizeShare(share) {
  const s = String(share || '').trim();
  if (!s || /[\\/:*?"<>|\r\n]/.test(s) || s === '.' || s === '..') {
    throw new Error('Nama share QNAP tidak valid');
  }
  return s;
}

function sanitizeSubpath(subpath) {
  const raw = String(subpath || '').trim().replace(/\\/g, '/');
  if (!raw || raw === '/') return '';
  const parts = raw.split('/').filter(Boolean);
  for (const p of parts) {
    if (p === '.' || p === '..' || /["`;\r\n]/.test(p)) {
      throw new Error('Path folder tidak valid');
    }
  }
  return parts.join('/');
}

function sanitizeFilename(filename, requirePdf = true) {
  const base = path.basename(String(filename || '').trim());
  if (!base || base === '.' || base === '..' || /[\\/:*?"<>|`;\r\n]/.test(base)) {
    throw new Error('Nama file tidak valid');
  }
  if (requirePdf && !/\.pdf$/i.test(base)) {
    throw new Error('Hanya file PDF (.pdf) yang diperbolehkan');
  }
  return base;
}

function escapeSmbArg(val) {
  return String(val).replace(/"/g, '\\"');
}

function encodeFtpPath(subpath) {
  const clean = sanitizeSubpath(subpath);
  if (!clean) return '';
  return clean.split('/').map(seg => encodeURIComponent(seg)).join('/');
}

function combineFtpPath(subpath) {
  const clean = sanitizeSubpath(subpath);
  if (!QNAP_CONFIG.ftpRoot) return clean;
  if (!clean) return QNAP_CONFIG.ftpRoot;
  return `${QNAP_CONFIG.ftpRoot}/${clean}`;
}

// =============================================
//  FTP CLIENT (via curl)
// =============================================
const NOT_CONFIGURED = 'QNAP belum dikonfigurasi — isi QNAP_HOST, QNAP_USER, QNAP_PASS di file .env';

function runCurlFtp(args, timeoutMs = 20000) {
  if (!QNAP_CONFIG.host) return Promise.reject(new Error(NOT_CONFIGURED));
  return new Promise((resolve, reject) => {
    const proc = execFile(
      'curl',
      ['-sS', '--connect-timeout', '8', '--max-time', String(Math.ceil(timeoutMs / 1000)), '-K', '-', ...args],
      { timeout: timeoutMs + 2000, maxBuffer: 10 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          const detail = (stderr || stdout || err.message || '').trim();
          if (/Login denied|530|Access denied/i.test(detail)) {
            return reject(new Error('Login FTP QNAP gagal (username/password salah)'));
          }
          if (/Failed to connect|Connection timed out|Could not resolve|couldn't connect/i.test(detail)) {
            return reject(new Error(`Tidak dapat terhubung ke FTP QNAP (${QNAP_CONFIG.host}:${QNAP_CONFIG.ftpPort})`));
          }
          if (/550|No such file|Can't open|not found/i.test(detail)) {
            return reject(new Error('Folder atau file tidak ditemukan di FTP QNAP'));
          }
          return reject(new Error(detail || 'Gagal menjalankan perintah FTP ke QNAP'));
        }
        resolve({ stdout: stdout || '', stderr: stderr || '' });
      }
    );
    // Kirim kredensial via stdin agar password tidak terlihat di process list
    const safeUser = String(QNAP_CONFIG.user).replace(/"/g, '\\"');
    const safePass = String(QNAP_CONFIG.password).replace(/"/g, '\\"');
    proc.stdin.write(`user = "${safeUser}:${safePass}"\n`);
    proc.stdin.end();
  });
}

function parseFtpListOutput(stdout) {
  const folders = [];
  const files = [];
  // Format standar UNIX LIST: "drwxr-xr-x 2 user group 4096 Nov 26 10:00 Folder Name"
  const unixRegex = /^([d\-l])[rwxstST\-]{9}\s+\d+\s+\S+\s+\S+\s+(\d+)\s+([A-Za-z]{3}\s+\d+\s+[\d:]+)\s+(.+)$/;

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trimEnd();
    if (!line) continue;
    const m = line.match(unixRegex);
    if (!m) continue;
    const typeChar = m[1];
    const size = parseInt(m[2], 10) || 0;
    const modifiedAt = m[3].trim();
    const name = m[4].trim();
    if (name === '.' || name === '..') continue;

    if (typeChar === 'd') {
      folders.push({ name, type: 'folder', modifiedAt });
    } else if (/\.pdf$/i.test(name)) {
      files.push({ name, type: 'pdf', size, modifiedAt });
    }
  }

  folders.sort((a, b) => a.name.localeCompare(b.name));
  files.sort((a, b) => a.name.localeCompare(b.name));
  return { folders, files };
}

function buildFtpUrl(relPath = '', isDir = false) {
  const encoded = encodeFtpPath(relPath);
  const base = `ftp://${QNAP_CONFIG.host}:${QNAP_CONFIG.ftpPort}`;
  if (!encoded) return `${base}/`;
  return isDir ? `${base}/${encoded}/` : `${base}/${encoded}`;
}

async function listFolderFtp(subpath = '') {
  const fullPath = combineFtpPath(subpath);
  const { stdout } = await runCurlFtp([buildFtpUrl(fullPath, true)], 15000);
  return parseFtpListOutput(stdout);
}

async function createFolderFtp(subpath, folderName) {
  const cleanFolder = sanitizeFilename(folderName, false);
  const basePath = combineFtpPath(subpath);
  const targetRel = basePath ? `${basePath}/${cleanFolder}` : cleanFolder;
  await runCurlFtp(['-Q', `MKD /${targetRel}`, buildFtpUrl('', true)], 15000);
  const cleanSub = sanitizeSubpath(subpath);
  return { name: cleanFolder, path: cleanSub ? `${cleanSub}/${cleanFolder}` : cleanFolder };
}

async function uploadPdfFtp(subpath, filename, buffer) {
  const cleanFile = sanitizeFilename(filename, true);
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new Error('File PDF kosong');
  }
  if (buffer.slice(0, 4).toString('ascii') !== '%PDF') {
    throw new Error('File bukan dokumen PDF yang valid');
  }

  const tmpFile = path.join(os.tmpdir(), `qnap_ftp_up_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.pdf`);
  fs.writeFileSync(tmpFile, buffer);

  try {
    const basePath = combineFtpPath(subpath);
    const targetRel = basePath ? `${basePath}/${cleanFile}` : cleanFile;
    await runCurlFtp(['--ftp-create-dirs', '-T', tmpFile, buildFtpUrl(targetRel, false)], 30000);
    return { name: cleanFile, size: buffer.length };
  } finally {
    try { fs.unlinkSync(tmpFile); } catch (_) { }
  }
}

async function downloadPdfFtp(subpath, filename) {
  const cleanFile = sanitizeFilename(filename, true);
  const tmpFile = path.join(os.tmpdir(), `qnap_ftp_dl_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.pdf`);
  try {
    const basePath = combineFtpPath(subpath);
    const targetRel = basePath ? `${basePath}/${cleanFile}` : cleanFile;
    await runCurlFtp(['-o', tmpFile, buildFtpUrl(targetRel, false)], 30000);
    return fs.readFileSync(tmpFile);
  } finally {
    try { fs.unlinkSync(tmpFile); } catch (_) { }
  }
}

async function deletePdfFtp(subpath, filename) {
  const cleanFile = sanitizeFilename(filename, true);
  const basePath = combineFtpPath(subpath);
  const targetRel = basePath ? `${basePath}/${cleanFile}` : cleanFile;
  await runCurlFtp(['-Q', `DELE /${targetRel}`, buildFtpUrl('', true)], 15000);
  return { deleted: cleanFile };
}

// =============================================
//  SMB CLIENT (via smbclient, opsional)
// =============================================
function runSmbClient(args, timeoutMs = 15000) {
  if (!QNAP_CONFIG.host) return Promise.reject(new Error(NOT_CONFIGURED));
  return new Promise((resolve, reject) => {
    execFile(
      'smbclient',
      args,
      {
        timeout: timeoutMs,
        maxBuffer: 10 * 1024 * 1024,
        env: { ...process.env, PASSWD: QNAP_CONFIG.password }
      },
      (err, stdout, stderr) => {
        if (err) {
          const detail = (stderr || stdout || err.message || '').trim();
          if (/NT_STATUS_LOGON_FAILURE/i.test(detail)) {
            return reject(new Error('Login QNAP gagal (username/password salah)'));
          }
          if (/NT_STATUS_BAD_NETWORK_NAME/i.test(detail)) {
            return reject(new Error('Share folder QNAP tidak ditemukan'));
          }
          if (/NT_STATUS_OBJECT_NAME_NOT_FOUND|NT_STATUS_NO_SUCH_FILE/i.test(detail)) {
            return reject(new Error('Folder atau file tidak ditemukan di QNAP'));
          }
          if (/NT_STATUS_ACCESS_DENIED/i.test(detail)) {
            return reject(new Error('Akses ditolak oleh QNAP'));
          }
          if (/NT_STATUS_IO_TIMEOUT|Connection timed out|EHOSTUNREACH|NT_STATUS_HOST_UNREACHABLE/i.test(detail)) {
            return reject(new Error(`Tidak dapat terhubung ke QNAP (${QNAP_CONFIG.host})`));
          }
          return reject(new Error(detail || 'Gagal menjalankan perintah SMB ke QNAP'));
        }
        resolve({ stdout: stdout || '', stderr: stderr || '' });
      }
    );
  });
}

function parseSmbLsOutput(stdout) {
  const folders = [];
  const files = [];
  const regex = /^\s{2}(.+?)\s{2,}([ADHRSV]+)\s+(\d+)\s+([A-Za-z]{3}\s+[A-Za-z]{3}\s+\d+\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s*$/;
  for (const line of stdout.split(/\r?\n/)) {
    const m = line.match(regex);
    if (!m) continue;
    const name = m[1].trim();
    const attrs = m[2];
    const size = parseInt(m[3], 10) || 0;
    const modifiedAt = m[4].trim();
    if (name === '.' || name === '..') continue;

    if (attrs.includes('D')) {
      folders.push({ name, type: 'folder', modifiedAt });
    } else if (/\.pdf$/i.test(name)) {
      files.push({ name, type: 'pdf', size, modifiedAt });
    }
  }
  folders.sort((a, b) => a.name.localeCompare(b.name));
  files.sort((a, b) => a.name.localeCompare(b.name));
  return { folders, files };
}

// =============================================
//  DISPATCHER (FTP / SMB)
// =============================================
async function listShares() {
  if (QNAP_CONFIG.protocol === 'ftp') {
    // Verifikasi koneksi FTP ke root agar langsung ketahuan jika unreachable / auth gagal
    await listFolderFtp('');
    return [{
      name: 'FTP Root',
      comment: `ftp://${QNAP_CONFIG.host}:${QNAP_CONFIG.ftpPort}/${QNAP_CONFIG.ftpRoot}`
    }];
  }

  const { stdout } = await runSmbClient(
    ['-L', `//${QNAP_CONFIG.host}`, '-U', QNAP_CONFIG.user, '-g', '--option=client min protocol=SMB2'],
    12000
  );
  const shares = [];
  for (const line of stdout.split(/\r?\n/)) {
    const parts = line.split('|');
    if (parts[0] === 'Disk' && parts[1]) {
      const name = parts[1].trim();
      if (!name.endsWith('$')) {
        shares.push({ name, comment: (parts[2] || '').trim() });
      }
    }
  }
  return shares;
}

async function listFolder(share, subpath = '') {
  if (QNAP_CONFIG.protocol === 'ftp') {
    return await listFolderFtp(subpath);
  }
  const cleanShare = sanitizeShare(share);
  const cleanPath = sanitizeSubpath(subpath);
  const smbPath = cleanPath ? cleanPath.replace(/\//g, '\\') : '';
  const cmd = smbPath ? `cd "${escapeSmbArg(smbPath)}"; ls` : 'ls';

  const { stdout } = await runSmbClient(
    [`//${QNAP_CONFIG.host}/${cleanShare}`, '-U', QNAP_CONFIG.user, '--option=client min protocol=SMB2', '-c', cmd],
    15000
  );
  return parseSmbLsOutput(stdout);
}

async function createFolder(share, subpath, folderName) {
  if (QNAP_CONFIG.protocol === 'ftp') {
    return await createFolderFtp(subpath, folderName);
  }
  const cleanShare = sanitizeShare(share);
  const cleanPath = sanitizeSubpath(subpath);
  const cleanFolder = sanitizeFilename(folderName, false);
  const smbPath = cleanPath ? cleanPath.replace(/\//g, '\\') : '';
  const cmd = smbPath
    ? `cd "${escapeSmbArg(smbPath)}"; mkdir "${escapeSmbArg(cleanFolder)}"`
    : `mkdir "${escapeSmbArg(cleanFolder)}"`;

  await runSmbClient(
    [`//${QNAP_CONFIG.host}/${cleanShare}`, '-U', QNAP_CONFIG.user, '--option=client min protocol=SMB2', '-c', cmd],
    15000
  );
  return { name: cleanFolder, path: cleanPath ? `${cleanPath}/${cleanFolder}` : cleanFolder };
}

async function uploadPdf(share, subpath, filename, buffer) {
  if (QNAP_CONFIG.protocol === 'ftp') {
    return await uploadPdfFtp(subpath, filename, buffer);
  }
  const cleanShare = sanitizeShare(share);
  const cleanPath = sanitizeSubpath(subpath);
  const cleanFile = sanitizeFilename(filename, true);
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new Error('File PDF kosong');
  }
  if (buffer.slice(0, 4).toString('ascii') !== '%PDF') {
    throw new Error('File bukan dokumen PDF yang valid');
  }

  const tmpFile = path.join(os.tmpdir(), `qnap_up_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.pdf`);
  fs.writeFileSync(tmpFile, buffer);

  try {
    const smbPath = cleanPath ? cleanPath.replace(/\//g, '\\') : '';
    const cmd = smbPath
      ? `cd "${escapeSmbArg(smbPath)}"; put "${escapeSmbArg(tmpFile)}" "${escapeSmbArg(cleanFile)}"`
      : `put "${escapeSmbArg(tmpFile)}" "${escapeSmbArg(cleanFile)}"`;

    await runSmbClient(
      [`//${QNAP_CONFIG.host}/${cleanShare}`, '-U', QNAP_CONFIG.user, '--option=client min protocol=SMB2', '-c', cmd],
      30000
    );
    return { name: cleanFile, size: buffer.length };
  } finally {
    try { fs.unlinkSync(tmpFile); } catch (_) { }
  }
}

async function downloadPdf(share, subpath, filename) {
  if (QNAP_CONFIG.protocol === 'ftp') {
    return await downloadPdfFtp(subpath, filename);
  }
  const cleanShare = sanitizeShare(share);
  const cleanPath = sanitizeSubpath(subpath);
  const cleanFile = sanitizeFilename(filename, true);
  const tmpFile = path.join(os.tmpdir(), `qnap_dl_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.pdf`);

  try {
    const smbPath = cleanPath ? cleanPath.replace(/\//g, '\\') : '';
    const cmd = smbPath
      ? `cd "${escapeSmbArg(smbPath)}"; get "${escapeSmbArg(cleanFile)}" "${escapeSmbArg(tmpFile)}"`
      : `get "${escapeSmbArg(cleanFile)}" "${escapeSmbArg(tmpFile)}"`;

    await runSmbClient(
      [`//${QNAP_CONFIG.host}/${cleanShare}`, '-U', QNAP_CONFIG.user, '--option=client min protocol=SMB2', '-c', cmd],
      30000
    );
    return fs.readFileSync(tmpFile);
  } finally {
    try { fs.unlinkSync(tmpFile); } catch (_) { }
  }
}

async function deletePdf(share, subpath, filename) {
  if (QNAP_CONFIG.protocol === 'ftp') {
    return await deletePdfFtp(subpath, filename);
  }
  const cleanShare = sanitizeShare(share);
  const cleanPath = sanitizeSubpath(subpath);
  const cleanFile = sanitizeFilename(filename, true);
  const smbPath = cleanPath ? cleanPath.replace(/\//g, '\\') : '';
  const cmd = smbPath
    ? `cd "${escapeSmbArg(smbPath)}"; del "${escapeSmbArg(cleanFile)}"`
    : `del "${escapeSmbArg(cleanFile)}"`;

  await runSmbClient(
    [`//${QNAP_CONFIG.host}/${cleanShare}`, '-U', QNAP_CONFIG.user, '--option=client min protocol=SMB2', '-c', cmd],
    15000
  );
  return { deleted: cleanFile };
}

module.exports = {
  QNAP_CONFIG,
  listShares,
  listFolder,
  createFolder,
  uploadPdf,
  downloadPdf,
  deletePdf,
  parseFtpListOutput,
  parseSmbLsOutput
};
