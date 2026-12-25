const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { createApp } = require('../src/server');
const { fakeAwsKey } = require('../src/demo/generator');
const { PROJECTS, RESPONDERS } = require('../src/config');

const REPO = 'tim/sandbox', SECRET = 'rahasia-uji';
const patch = text => `@@ -0,0 +1 @@\n+${text}`;

// API GitHub tiruan: commits[sha] = daftar file; failures = jumlah kegagalan 500 sebelum berhasil.
async function start(t, { commits = {}, contents = {}, failures = 0, dbFile, retryDelays = [5, 5] } = {}) {
  const calls = [];
  const api = http.createServer((req, res) => {
    calls.push(req.url);
    if (failures-- > 0) { res.writeHead(500, { 'content-type': 'application/json' }); return res.end('{"message":"gangguan"}'); }
    const url = new URL(req.url, 'http://x'), sha = url.pathname.split('/commits/')[1];
    if (sha) { res.setHeader('content-type', 'application/json'); return res.end(JSON.stringify({ sha, files: commits[sha] })); }
    res.setHeader('content-type', 'application/vnd.github.raw; charset=utf-8');
    res.end(contents[decodeURIComponent(url.pathname.split('/contents/')[1])]);
  }).listen(0, '127.0.0.1');
  await once(api, 'listening');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guardian-gh-'));
  const project = { id: REPO, repo: REPO, env: 'prod', shared: 0 };
  const errors = [];
  const g = createApp({ demo: false, maxQueue: 1, workUnitMs: 5, dbFile: dbFile || path.join(dir, 'uji.db'), fingerprintKey: 'uji',
    projects: [...PROJECTS, project], responders: RESPONDERS, queueOptions: { retryDelays, onError: m => errors.push(m) },
    github: { repo: REPO, token: 'token-uji', secret: SECRET, project, baseUrl: `http://127.0.0.1:${api.address().port}` } });
  g.webhookServer.listen(0, '127.0.0.1');
  await once(g.webhookServer, 'listening');
  Object.assign(g, { calls, errors, dir, url: `http://127.0.0.1:${g.webhookServer.address().port}` });
  let closed = false;
  g.stop = async () => { if (!closed) { closed = true; await g.close(); } };
  t.after(async () => { await g.stop(); api.close(); api.closeAllConnections(); fs.rmSync(dir, { recursive: true, force: true }); });
  return g;
}
function deliver(g, shas, { id = crypto.randomUUID(), event = 'push', secret = SECRET, repo = REPO, raw } = {}) {
  const body = raw ?? JSON.stringify({ repository: { full_name: repo }, commits: shas.map(sha => ({ id: sha, distinct: true, message: 'pesan-commit', author: { name: 'Uji', username: 'uji' } })) });
  return fetch(`${g.url}/webhook/github`, { method: 'POST', body, headers: { 'content-type': 'application/json', 'x-github-event': event,
    'x-github-delivery': id, 'x-hub-signature-256': 'sha256=' + crypto.createHmac('sha256', secret).update(body).digest('hex') } });
}
async function until(fn) {
  for (let i = 0; i < 400; i++) { if (fn()) return; await new Promise(r => setTimeout(r, 10)); }
  assert.fail('batas waktu habis');
}

test('push bertanda tangan sah menjadi insiden yang menunggu izin', async t => {
  const key = fakeAwsKey();
  const g = await start(t, { commits: { a1: [{ filename: 'config.py', status: 'added', changes: 1, patch: patch(`K="${key}"`) }] } });
  assert.equal((await deliver(g, ['a1'])).status, 202);
  await until(() => g.repo.incidents().length === 1);
  const [i] = g.repo.incidents();
  assert.deepEqual([i.project_id, i.status, i.commit_sha, i.author, i.file_path], [REPO, 'menunggu_izin', 'a1', 'uji', 'config.py']);
  const raw = fs.readdirSync(g.dir).map(f => fs.readFileSync(path.join(g.dir, f), 'latin1')).join('');
  assert.ok(raw.includes('config.py') && !raw.includes(key) && !raw.includes('pesan-commit'));
});

test('signature salah, hilang, atau body diubah ditolak 401 tanpa memanggil API', async t => {
  const g = await start(t);
  assert.equal((await deliver(g, ['a1'], { secret: 'salah' })).status, 401);
  assert.equal((await fetch(`${g.url}/webhook/github`, { method: 'POST', body: '{}' })).status, 401);
  assert.equal((await fetch(`${g.url}/webhook/github`, { method: 'POST' })).status, 401);
  assert.equal(g.calls.length, 0);
});

test('ping dijawab; event lain, repo lain, dan payload rusak tidak diproses', async t => {
  const g = await start(t);
  assert.equal((await deliver(g, [], { event: 'ping' })).status, 200);
  assert.equal((await (await deliver(g, ['a1'], { event: 'issues' })).json()).status, 'diabaikan');
  assert.equal((await (await deliver(g, ['a1'], { repo: 'orang/lain' })).json()).status, 'repo_tidak_terdaftar');
  assert.equal((await deliver(g, [], { raw: 'payload=%7B%7D' })).status, 400);
  assert.equal(g.calls.length, 0);
});

test('port webhook tidak melayani dashboard', async t => {
  const g = await start(t);
  for (const p of ['/', '/app.js', '/simulasi/', '/demo/run/push']) assert.equal((await fetch(g.url + p)).status, 404);
});

test('secret yang ditambah lalu dihapus dalam satu push tetap ketahuan', async t => {
  const line = `K="${fakeAwsKey()}"`;
  const g = await start(t, { commits: { a1: [{ filename: 'a.py', status: 'added', changes: 1, patch: patch(line) }],
    a2: [{ filename: 'a.py', status: 'modified', changes: 1, patch: `@@ -1 +0,0 @@\n-${line}` }] } });
  await deliver(g, ['a1', 'a2']);
  await until(() => g.repo.nextPushJob() === undefined);
  assert.deepEqual(g.repo.incidents().map(i => i.commit_sha), ['a1']);
});

test('file tanpa patch dipindai dari isi lengkapnya', async t => {
  const g = await start(t, { commits: { a1: [{ filename: 'dir/besar.py', status: 'added', changes: 9000 }, { filename: 'foto.png', status: 'added', changes: 0 }] },
    contents: { 'dir/besar.py': `# satu\nK="${fakeAwsKey()}"\n` } });
  await deliver(g, ['a1']);
  await until(() => g.repo.incidents().length === 1);
  assert.equal(g.repo.incidents()[0].line, 2);
});

test('gangguan API dicoba ulang, dan pengiriman ulang tidak menggandakan insiden', async t => {
  const g = await start(t, { failures: 2, commits: { a1: [{ filename: 'a.py', status: 'added', changes: 1, patch: patch(`K="${fakeAwsKey()}"`) }] } });
  await deliver(g, ['a1'], { id: 'd1' });
  await until(() => g.repo.incidents().length === 1);
  assert.equal(g.errors.length, 2);
  assert.ok(!g.errors.join().includes('token-uji'));
  const calls = g.calls.length;
  await deliver(g, ['a1'], { id: 'd1' });
  await new Promise(r => setTimeout(r, 50));
  assert.equal(g.calls.length, calls);
});

test('push yang gagal diproses lagi setelah restart', async t => {
  const commits = { a1: [{ filename: 'a.py', status: 'added', changes: 1, patch: patch(`K="${fakeAwsKey()}"`) }] };
  const g = await start(t, { failures: 99, retryDelays: [60000] });
  await deliver(g, ['a1']);
  await until(() => g.errors.length === 1);
  await g.stop(); // berhenti saat menunggu percobaan ulang
  const again = await start(t, { commits, dbFile: path.join(g.dir, 'uji.db') });
  again.queue.resume();
  await until(() => again.repo.incidents().length === 1);
  await again.stop();
});

test('pesan error tidak memuat stack trace atau path laptop', async t => {
  const g = await start(t);
  const res = await fetch(`${g.url}/webhook/github`, { method: 'POST', body: 'x', headers: { 'content-encoding': 'aneh' } });
  assert.equal(res.status, 415);
  assert.deepEqual(await res.json(), { error: 'Permintaan tidak valid' });
});
