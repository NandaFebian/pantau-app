#!/usr/bin/env node
/**
 * scripts/generate-mediamtx-paths.js
 *
 * CLI script: membaca database SQLite, generate file mediamtx config.
 *
 * Usage:
 *   node scripts/generate-mediamtx-paths.js [output-path]
 *
 * Default output: config/mediamtx-generated.yml
 */

const path = require('path');

// Set working directory ke root project supaya require('./database') benar
process.chdir(path.join(__dirname, '..'));

const { writeMediamtxConfig } = require('../server/lib/mediamtx-config');

const outputPath = process.argv[2] || undefined;

try {
  const result = writeMediamtxConfig(outputPath);
  console.log(`✅ Konfigurasi MediaMTX berhasil digenerate:`);
  console.log(`   File:  ${result.outputPath}`);
  console.log(`   Paths: ${result.pathCount} stream`);
  console.log('');
  if (result.pathCount === 0) {
    console.log('⚠️  Belum ada kamera CCTV di database.');
    console.log('   Tambahkan device dan kamera via API POST /api/cctv/devices dan /api/cctv/cameras');
  } else {
    console.log('📋 Langkah selanjutnya:');
    console.log(`   1. Copy file ke server: scp ${result.outputPath} user@server:/etc/mediamtx/mediamtx.yml`);
    console.log('   2. Restart MediaMTX: sudo systemctl restart mediamtx');
    console.log('   Atau reload via API: POST /api/cctv/mediamtx/reload');
  }
} catch (err) {
  console.error('❌ Gagal generate config:', err.message);
  process.exit(1);
}
