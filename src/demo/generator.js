const crypto = require('node:crypto');

// Semua key dibuat acak saat dijalankan: tidak pernah valid dan tidak pernah tersimpan di repo.
function random(alphabet, n) {
  return Array.from({ length: n }, () => alphabet[crypto.randomInt(alphabet.length)]).join('');
}
const UPPER = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const MIXED = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const AUTHORS = ['dinda', 'raka', 'sari', 'bima', 'ayu'];

const fakeAwsKey = () => `AKIA${random(UPPER, 16)}`;

const LEAKS = {
  aws: () => ['config.py', `AWS_ACCESS_KEY_ID = "${fakeAwsKey()}"`],
  openai: () => ['.env', `OPENAI_API_KEY=sk-proj-${random(MIXED, 40)}`],
  db: () => ['src/db.js', `const url = "postgres://admin:${random(MIXED, 14)}@db.internal:5432/app";`]
};

function push(repo, author, [filename, content]) {
  return { deliveryId: crypto.randomUUID(), repo, sha: crypto.randomBytes(20).toString('hex'), author,
    files: [{ filename, patch: `@@ -1,1 +1,2 @@\n # konfigurasi\n+${content}` }] };
}

const SCENARIOS = {
  push: () => [push('demo/web-toko', 'dinda', LEAKS.aws())],
  burst: () => ['aws', 'db', 'openai', 'aws', 'db'].map((k, i) =>
    push(i % 2 ? 'demo/api-tugas-akhir' : 'demo/ml-training', AUTHORS[i], LEAKS[k]())),
  aman: () => [push('demo/ml-training', 'sari', ['README.md', 'AWS_ACCESS_KEY_ID=AKIAIOSFODNN7EXAMPLE'])]
};

module.exports = { SCENARIOS, fakeAwsKey };
