// Memuat variabel dari file .env di root project (jika ada) ke process.env.
// Variabel yang sudah diset di environment (mis. via PM2/systemd) tidak ditimpa.
// Aman di-require berkali-kali; file hanya dibaca sekali.
const fs = require('fs');
const path = require('path');

const ENV_FILE = path.join(__dirname, '..', '.env');

if (!global.__dvrEnvLoaded) {
  global.__dvrEnvLoaded = true;
  if (fs.existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);
}

const isProduction = process.env.NODE_ENV === 'production';

module.exports = { isProduction };
