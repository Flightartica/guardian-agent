const crypto = require('node:crypto');

const MIN_LENGTH_FOR_PARTIAL = 16;

// Token panjang: 4 awal + 4 akhir. Password dan nilai pendek disamarkan penuh.
function maskSecret(value, { full = false } = {}) {
  if (full || value.length < MIN_LENGTH_FOR_PARTIAL) return '****';
  return `${value.slice(0, 4)}****${value.slice(-4)}`;
}

// Fingerprint ber-kunci: bisa mencocokkan secret yang sama tanpa menyimpan nilainya.
function fingerprint(value, key) {
  return crypto.createHmac('sha256', key).update(value).digest('hex');
}

module.exports = { maskSecret, fingerprint };
