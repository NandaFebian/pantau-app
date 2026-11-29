#!/usr/bin/env node
/**
 * Bersihkan folder public/thumbnails secara manual (job yang sama berjalan otomatis tiap jam).
 *
 *   npm run cleanup:thumbnails              hapus file yatim / kedaluwarsa
 *   npm run cleanup:thumbnails -- --dry-run tampilkan apa yang akan dihapus tanpa menghapus
 */
const { cleanupThumbnails } = require('../server/jobs/thumbnailCleanup');

const dryRun = process.argv.includes('--dry-run');
const r = cleanupThumbnails({ dryRun });
const mb = (r.freedBytes / 1024 / 1024).toFixed(1);
console.log(`${dryRun ? '[DRY RUN] Akan dihapus' : 'Dihapus'}: ${r.removed} dari ${r.scanned} file (${mb} MB)`);
for (const [reason, n] of Object.entries(r.byReason)) console.log(`  - ${reason}: ${n}`);
