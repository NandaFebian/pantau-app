/**
 * cctv-crypto.js — Enkripsi/dekripsi password DVR CCTV menggunakan AES-256-GCM.
 *
 * Key diambil dari env CCTV_ENCRYPT_KEY (32 karakter = 256 bit).
 * Wajib diset — tidak ada key default di kode.
 *
 * Format storage: "iv_hex:authTag_hex:ciphertext_hex"
 */

require('../env');
const crypto = require('crypto');

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 16;      // 128 bit
const TAG_LENGTH = 16;     // 128 bit

/**
 * Ambil encryption key 32 byte dari env CCTV_ENCRYPT_KEY (wajib).
 * Di produksi, WAJIB set env CCTV_ENCRYPT_KEY (tepat 32 karakter).
 */
function getKey() {
  const envKey = process.env.CCTV_ENCRYPT_KEY;
  if (envKey) {
    if (Buffer.byteLength(envKey, 'utf8') !== 32) {
      throw new Error('CCTV_ENCRYPT_KEY harus tepat 32 karakter (256 bit)');
    }
    return Buffer.from(envKey, 'utf8');
  }
  throw new Error('CCTV_ENCRYPT_KEY belum diset di .env (tepat 32 karakter).');
}

/**
 * Encrypt plaintext password → "iv:tag:ciphertext" (hex).
 * @param {string} plainText
 * @returns {string}
 */
function encrypt(plainText) {
  if (!plainText) throw new Error('plainText tidak boleh kosong');
  const key = getKey();
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  let encrypted = cipher.update(plainText, 'utf8', 'hex');
  encrypted += cipher.final('hex');
  const authTag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted}`;
}

/**
 * Decrypt "iv:tag:ciphertext" → plaintext password.
 * @param {string} encryptedStr
 * @returns {string}
 */
function decrypt(encryptedStr) {
  if (!encryptedStr) throw new Error('encryptedStr tidak boleh kosong');
  const parts = encryptedStr.split(':');
  if (parts.length !== 3) throw new Error('Format encrypted password tidak valid (harus iv:tag:ciphertext)');

  const key = getKey();
  const iv = Buffer.from(parts[0], 'hex');
  const authTag = Buffer.from(parts[1], 'hex');
  const ciphertext = parts[2];

  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(authTag);
  let decrypted = decipher.update(ciphertext, 'hex', 'utf8');
  decrypted += decipher.final('utf8');
  return decrypted;
}

module.exports = { encrypt, decrypt };
