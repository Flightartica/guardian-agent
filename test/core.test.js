const test = require('node:test');
const assert = require('node:assert/strict');
const { maskSecret, fingerprint } = require('../src/core/masking');
const { needsApproval, priorityOf } = require('../src/core/priority');
const { runAuction } = require('../src/core/cnp');
const { addedLines } = require('../src/core/diff');
const { scanFiles } = require('../src/agents/scannerAgent');
const SLG = require('../simulasi/sim.js');

const KEY = 'kunci-uji';
const AWS = 'AKIA' + 'Q7ZP2MX4LK9TB3WD'; // disambung agar file ini tidak terdeteksi pemindai lain
const scan = (text, filename = 'a.py') => scanFiles([{ filename, patch: '@@ -0,0 +1 @@\n' + text.split('\n').map(l => '+' + l).join('\n') }], KEY);

test('masking: token panjang sebagian, nilai pendek dan password penuh', () => {
  assert.equal(maskSecret(AWS), 'AKIA****B3WD');
  assert.equal(maskSecret('pendek123'), '****');
  assert.equal(maskSecret(AWS, { full: true }), '****');
});

test('fingerprint stabil dan bergantung pada kunci', () => {
  assert.equal(fingerprint('a', 'x'), fingerprint('a', 'x'));
  assert.notEqual(fingerprint('a', 'x'), fingerprint('a', 'y'));
});

test('izin wajib untuk prod atau shared', () => {
  assert.equal(needsApproval({ env: 'dev', shared: 0 }), false);
  assert.equal(needsApproval({ env: 'dev', shared: 1 }), true);
  assert.equal(needsApproval({ env: 'prod', shared: 0 }), true);
  assert.deepEqual(['related', 'exploited', 'leak', 'idle'].map(priorityOf), [4, 3, 2, 1]);
});

test('diff: hanya baris tambahan, dengan nomor baris file baru', () => {
  assert.deepEqual(addedLines('@@ -1,3 +10,3 @@\n a\n-b\n+c\n d\n+e'), [{ line: 11, text: 'c' }, { line: 13, text: 'e' }]);
});

test('scanner menemukan tiap jenis secret', () => {
  const mixed = 'aB3dE5fG7hJ9kL2mN4pQ6rS8tU1vW3xY5zA7bC9d';
  const cases = {
    'aws-access-key': `k = "${AWS}"`,
    'openai-key': 'OPENAI_API_KEY=sk-' + 'proj-' + mixed,
    'github-token': 'x = gh' + 'p_' + mixed,
    'db-url': 'postgres://admin:' + 'r4h4s1a@db:5432/app',
    'private-key': '-----BEGIN RSA ' + 'PRIVATE KEY-----',
    generic: `password = "${mixed}"`
  };
  for (const [rule, text] of Object.entries(cases)) assert.deepEqual(scan(text).map(f => f.rule), [rule], rule);
});

test('scanner mengabaikan placeholder, tetapi tidak tertipu komentar', () => {
  assert.equal(scan('AKIAIOSFODNN7EXAMPLE').length, 0);
  assert.equal(scan('OPENAI_API_KEY=${OPENAI_API_KEY}').length, 0);
  assert.equal(scan('postgres://user:password@localhost/db').length, 0);
  assert.equal(scan(`k = "${AWS}" # EXAMPLE`).length, 1);
});

test('scanner tidak membocorkan nilai asli dan tidak menggandakan temuan', () => {
  const found = scan(`a = "${AWS}"\nb = "${AWS}"`);
  assert.equal(found.length, 1);
  assert.ok(!JSON.stringify(found).includes(AWS));
});

test('dua private key berbeda punya fingerprint berbeda', () => {
  const pem = '-----BEGIN ' + 'PRIVATE KEY-----';
  assert.notEqual(scan(`${pem}\nMIIaaa`)[0].fingerprint, scan(`${pem}\nMIIbbb`)[0].fingerprint);
});

test('CNP menghasilkan pemenang, bayaran, dan REFUSE yang sama dengan sim.js', () => {
  let refusals = 0, noWinner = 0;
  for (let seed = 1; seed <= 300; seed++) {
    const sim = new SLG.Sim({ seed, nResp: 1 + seed % 6, maxQueue: 2 });
    const rnd = () => sim.x();
    const task = () => sim.newIncident({ kind: 'leak', proj: 'ml-training', src: null, sec: SLG.SECRETS[Math.floor(rnd() * 4)] });
    for (const r of sim.resp) {
      const n = seed % 10 === 0 ? 3 : Math.floor(rnd() * 4);
      for (let i = 0; i < n; i++) { const t = task(); if (i === 0) { r.cur = t.id; r.prog = rnd() * 2; } else r.q.push(t.id); }
    }
    const inc = task();
    const mine = runAuction(sim.resp.map(r => ({ id: r.id, full: sim.full(r), load: sim.load(r), skill: r.sk.secret })), inc.work);
    refusals += mine.refused.length;
    sim.step = null;
    sim.auction(inc);
    assert.equal(mine.winner, inc.resp);
    if (mine.winner) assert.ok(Math.abs(mine.payment - inc.pay) < 1e-9); else noWinner++;
  }
  assert.ok(refusals > 0 && noWinner > 0, 'kasus penuh harus ikut teruji');
});
