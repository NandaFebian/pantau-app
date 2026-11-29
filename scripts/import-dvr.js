#!/usr/bin/env node
/**
 * scripts/import-dvr.js — Inject data DVR langsung ke database SQLite
 * 
 * Jalankan dari root project:
 *   node scripts/import-dvr.js data_dvr.csv
 *   node scripts/import-dvr.js data_dvr.csv --dry-run       (preview saja, tidak insert)
 *   node scripts/import-dvr.js data_dvr.csv --update-dup    (update jika IP sudah ada)
 *   node scripts/import-dvr.js --template                   (buat file template CSV)
 * 
 * Format CSV: lihat bagian HEADER di bawah, atau jalankan --template
 */

'use strict';

const fs   = require('fs');
const path = require('path');

// ─── Argumen CLI ────────────────────────────────────────────────────────────
const args     = process.argv.slice(2);
const csvFile  = args.find(a => !a.startsWith('--'));
const dryRun   = args.includes('--dry-run');
const updateDup = args.includes('--update-dup');
const makeTemplate = args.includes('--template');

// ─── Template CSV ───────────────────────────────────────────────────────────
if (makeTemplate) {
  const templatePath = path.join(process.cwd(), 'template_import_dvr.csv');
  const content = [
    '# Template Import DVR - DVR Dashboard',
    '# Kolom wajib: name, ip_address',
    '# location: nama lokasi HARUS sama persis dengan yang ada di DB (lihat kolom Lokasi di halaman DVR)',
    '# protocol: auto | isapi | psia | onvif',
    '# Hapus baris komentar (#) sebelum diimport jika bermasalah',
    'name,ip_address,port,username,password,location,channel_count,protocol,rtsp_port,onvif_port,notes',
    '"DVR Toko Lombok 01","192.168.1.100",80,"admin","admin12345","Store Lombok",8,"auto",554,80,"DVR utama toko"',
    '"DVR Toko Bali 01","192.168.2.50",80,"admin","password123","Store Bali",16,"isapi",554,80,""',
    '"DVR BO Makassar","10.0.0.5",80,"admin","admin","BO Makassar",8,"auto",554,80,"DVR kantor"',
  ].join('\n');
  fs.writeFileSync(templatePath, '\uFEFF' + content, 'utf8');
  console.log(`\n✅ Template dibuat: ${templatePath}\n`);
  process.exit(0);
}

if (!csvFile) {
  console.error(`
Penggunaan:
  node scripts/import-dvr.js <file.csv>               Import dari CSV
  node scripts/import-dvr.js <file.csv> --dry-run     Preview tanpa menyimpan
  node scripts/import-dvr.js <file.csv> --update-dup  Update DVR jika IP sudah ada
  node scripts/import-dvr.js --template               Buat file template CSV
`);
  process.exit(1);
}

// ─── Load database ──────────────────────────────────────────────────────────
const db = require('../server/database');

// ─── Helper: parse CSV sederhana (mendukung quote) ──────────────────────────
function parseCSVLine(line) {
  const result = [];
  let cur = '', inQ = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQ && line[i + 1] === '"') { cur += '"'; i++; }
      else inQ = !inQ;
    } else if (ch === ',' && !inQ) {
      result.push(cur.trim()); cur = '';
    } else cur += ch;
  }
  result.push(cur.trim());
  return result;
}

// ─── Baca & parse CSV ────────────────────────────────────────────────────────
const absPath = path.resolve(csvFile);
if (!fs.existsSync(absPath)) {
  console.error(`\n❌ File tidak ditemukan: ${absPath}\n`);
  process.exit(1);
}

let raw = fs.readFileSync(absPath, 'utf8');
if (raw.charCodeAt(0) === 0xFEFF) raw = raw.slice(1); // strip BOM

const lines = raw.split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('#'));
if (lines.length < 2) {
  console.error('\n❌ File CSV harus memiliki baris header dan minimal 1 data.\n');
  process.exit(1);
}

const header = parseCSVLine(lines[0]).map(h => h.toLowerCase().replace(/\s+/g, '_').trim());
const dataRows = lines.slice(1).map((line, idx) => {
  const vals = parseCSVLine(line);
  const obj  = { _rowNum: idx + 2 };
  header.forEach((h, i) => { obj[h] = (vals[i] || '').trim(); });
  return obj;
});

console.log(`\n📋 File   : ${absPath}`);
console.log(`📊 Total  : ${dataRows.length} baris data`);
if (dryRun) console.log('🔍 Mode   : DRY-RUN (tidak ada data yang disimpan)\n');
if (updateDup) console.log('♻️  Mode   : UPDATE jika IP sudah ada\n');

// ─── Siapkan statements ─────────────────────────────────────────────────────
const insertDvr = db.prepare(`
  INSERT INTO dvr_devices (name, ip_address, port, username, password, location, location_id, channel_count, protocol, onvif_port, rtsp_port, notes)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`);

const updateDvr = db.prepare(`
  UPDATE dvr_devices
  SET name=?, port=?, username=?, password=?, location=?, location_id=?,
      channel_count=?, protocol=?, onvif_port=?, rtsp_port=?, notes=?
  WHERE ip_address=?
`);

const insertCamera = db.prepare(`
  INSERT INTO cameras (dvr_id, channel_no, name, location, status, is_installed)
  VALUES (?, ?, ?, ?, 'unknown', 1)
`);

// ─── Proses setiap baris ─────────────────────────────────────────────────────
let okCount   = 0;
let skipCount = 0;
let updCount  = 0;
let errCount  = 0;

const PROTOCOLS = ['auto', 'isapi', 'psia', 'onvif'];
const COL_W     = { name: 30, ip: 16, loc: 20, status: 40 };
const pad = (s, w) => String(s || '').padEnd(w).slice(0, w);

console.log(
  pad('Baris', 6) + pad('Nama DVR', COL_W.name) +
  pad('IP Address', COL_W.ip) + pad('Lokasi', COL_W.loc) + 'Status'
);
console.log('─'.repeat(6 + COL_W.name + COL_W.ip + COL_W.loc + 50));

const doImport = db.transaction(() => {
  for (const row of dataRows) {
    const name = (row.name || row['nama_dvr'] || row['nama'] || '').trim();
    const ip   = (row.ip_address || row['ip'] || '').trim();
    const prefix = pad(String(row._rowNum), 6) + pad(name || '(kosong)', COL_W.name) + pad(ip || '(kosong)', COL_W.ip);

    // ── Validasi wajib ───────────────────────────────────────────
    if (!name || !ip) {
      console.log(prefix + pad('', COL_W.loc) + '⚠️  SKIP — nama/IP kosong');
      skipCount++;
      continue;
    }
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) {
      console.log(prefix + pad('', COL_W.loc) + '⚠️  SKIP — format IP tidak valid');
      skipCount++;
      continue;
    }

    // ── Resolve lokasi ───────────────────────────────────────────
    let finalLocationId   = null;
    let finalLocationName = '';
    const locInput = (row.location || row['lokasi'] || '').trim();

    if (row.location_id && !isNaN(parseInt(row.location_id))) {
      finalLocationId = parseInt(row.location_id);
      const lr = db.prepare('SELECT id, name FROM locations WHERE id = ?').get(finalLocationId);
      if (lr) finalLocationName = lr.name;
    } else if (locInput) {
      const lr = db.prepare(
        'SELECT id, name FROM locations WHERE LOWER(TRIM(name)) = LOWER(TRIM(?)) LIMIT 1'
      ).get(locInput);
      if (lr) { finalLocationId = lr.id; finalLocationName = lr.name; }
      else { finalLocationName = locInput; } // simpan nama walau tidak match ID
    }

    // ── Nilai kolom lain ─────────────────────────────────────────
    const port     = parseInt(row.port) > 0  ? parseInt(row.port)     : 80;
    const chCount  = parseInt(row.channel_count) > 0 ? parseInt(row.channel_count) : 8;
    const protocol = PROTOCOLS.includes((row.protocol || '').toLowerCase())
                     ? row.protocol.toLowerCase() : 'auto';
    const onvifPort = parseInt(row.onvif_port) > 0 ? parseInt(row.onvif_port) : 80;
    const rtspPort  = parseInt(row.rtsp_port)  > 0 ? parseInt(row.rtsp_port)  : 554;
    const username  = (row.username || 'admin').trim();
    const password  = (row.password || 'admin12345').trim();
    const notes     = (row.notes || '').trim() || null;

    const locDisplay = finalLocationName || locInput || '-';

    try {
      // ── Cek apakah IP sudah ada ──────────────────────────────
      const existing = db.prepare('SELECT id, name FROM dvr_devices WHERE ip_address = ?').get(ip);

      if (existing) {
        if (!updateDup) {
          console.log(prefix + pad(locDisplay, COL_W.loc) + `⏭️  SKIP — IP sudah ada (ID: ${existing.id})`);
          skipCount++;
        } else {
          if (!dryRun) {
            updateDvr.run(name, port, username, password, finalLocationName || '',
              finalLocationId, chCount, protocol, onvifPort, rtspPort, notes, ip);
          }
          console.log(prefix + pad(locDisplay, COL_W.loc) + `♻️  UPDATE — DVR ID ${existing.id}`);
          updCount++;
        }
        continue;
      }

      // ── Insert baru ──────────────────────────────────────────
      if (!dryRun) {
        const ins = insertDvr.run(name, ip, port, username, password,
          finalLocationName || '', finalLocationId, chCount, protocol, onvifPort, rtspPort, notes);
        const dvrId = ins.lastInsertRowid;

        // Buat channel kamera
        for (let i = 1; i <= chCount; i++) {
          insertCamera.run(dvrId, i, `Kamera ${i}`, finalLocationName || '');
        }

        // Activity log (pakai user_id = 1 = system)
        try {
          db.prepare("INSERT INTO activity_logs (user_id, action, detail) VALUES (?, ?, ?)")
            .run(1, 'IMPORT_DVR_DIRECT', `Direct Import: ${name} (${ip}) [${protocol}]`);
        } catch (_) {}

        console.log(prefix + pad(locDisplay, COL_W.loc) + `✅ INSERTED — DVR ID ${dvrId}`);
      } else {
        console.log(prefix + pad(locDisplay, COL_W.loc) + `🔍 DRY-RUN — akan diinsert`);
      }
      okCount++;

    } catch (e) {
      console.log(prefix + pad(locDisplay, COL_W.loc) + `❌ ERROR — ${e.message}`);
      errCount++;
    }
  }
});

try {
  doImport();
} catch (e) {
  console.error('\n❌ Transaksi gagal:', e.message);
  process.exit(1);
}

// ─── Ringkasan ───────────────────────────────────────────────────────────────
console.log('\n' + '═'.repeat(80));
if (dryRun) {
  console.log(`🔍 DRY-RUN selesai — tidak ada data yang disimpan`);
  console.log(`   Siap diimport : ${okCount}`);
  console.log(`   Akan dilewati : ${skipCount}`);
} else {
  console.log(`✅ Import selesai`);
  console.log(`   Berhasil insert : ${okCount}`);
  if (updCount)  console.log(`   Diupdate       : ${updCount}`);
  console.log(`   Dilewati (dup)  : ${skipCount}`);
  if (errCount)  console.log(`   Error           : ${errCount}`);
}
console.log('═'.repeat(80) + '\n');
