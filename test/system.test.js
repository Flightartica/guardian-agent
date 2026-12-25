const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { createApp } = require('../src/server');
const { SCENARIOS } = require('../src/demo/generator');
const { PROJECTS, RESPONDERS } = require('../src/config');

async function start(t, overrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guardian-'));
  const config = { demo: true, maxQueue: 1, workUnitMs: 5, dbFile: path.join(dir, 'uji.db'), fingerprintKey: 'uji',
    projects: PROJECTS, responders: RESPONDERS, ...overrides };
  const g = createApp(config);
  g.server.listen(0, '127.0.0.1');
  await once(g.server, 'listening');
  g.url = `http://127.0.0.1:${g.server.address().port}`;
  g.config = config;
  let closed = false;
  g.stop = async () => { if (!closed) { closed = true; await g.close(); } };
  t.after(async () => { await g.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  return g;
}
const post = (url, body, headers = {}) => fetch(url, { method: 'POST', body: JSON.stringify(body || {}),
  headers: { 'content-type': 'application/json', ...headers } });
async function until(fn) {
  for (let i = 0; i < 400; i++) { if (fn()) return; await new Promise(r => setTimeout(r, 10)); }
  assert.fail('batas waktu habis');
}

test('prod menunggu izin, lalu dilelang dan selesai setelah disetujui', async t => {
  const g = await start(t);
  const [{ incidents: [id] }] = await (await post(`${g.url}/demo/run/push`)).json();
  assert.equal(g.repo.incident(id).status, 'menunggu_izin');
  assert.ok(!g.repo.messages().some(m => m.performative === 'CFP'));
  assert.equal((await post(`${g.url}/demo/decide/${id}`, { approved: true })).status, 200);
  assert.equal((await post(`${g.url}/demo/decide/${id}`, { approved: false })).status, 409);
  await until(() => g.repo.incident(id).status === 'simulasi_selesai');
  const kinds = g.repo.messages().map(m => m.performative);
  for (const k of ['ALERT', 'REQUEST', 'AGREE', 'CFP', 'PROPOSE', 'ACCEPT', 'REJECT', 'INFORM']) assert.ok(kinds.includes(k), k);
});

test('insiden yang ditolak tidak pernah dilelang', async t => {
  const g = await start(t);
  const [{ incidents: [id] }] = await (await post(`${g.url}/demo/run/push`)).json();
  await post(`${g.url}/demo/decide/${id}`, { approved: false });
  assert.equal(g.repo.incident(id).status, 'ditolak');
  assert.ok(!g.repo.messages().some(m => m.performative === 'CFP'));
});

test('gerbang izin menolak lelang walau status dipaksa siap', async t => {
  const g = await start(t);
  const { incidents: [id] } = g.coordinator.handlePush(SCENARIOS.push()[0]);
  g.repo.updateIncident(id, { status: 'siap' });
  assert.throws(() => g.coordinator.dispatch(), /belum disetujui/);
});

test('burst memunculkan REFUSE dan semua insiden tetap selesai', async t => {
  const g = await start(t, { workUnitMs: 20 });
  await post(`${g.url}/demo/run/burst`);
  assert.ok(g.repo.messages(1000).some(m => m.performative === 'REFUSE'));
  await until(() => g.repo.incidents().length === 5 && g.repo.incidents().every(i => i.status === 'simulasi_selesai'));
});

test('saat semua penuh, insiden menunggu lalu dilelang ulang', async t => {
  const g = await start(t, { maxQueue: 0, workUnitMs: 10 });
  await post(`${g.url}/demo/run/burst`);
  assert.equal(g.repo.incidentsByStatus('siap').length, 1);
  await until(() => g.repo.incidents().every(i => i.status === 'simulasi_selesai'));
});

test('pengiriman ulang dan secret yang sama tidak menggandakan insiden', async t => {
  const g = await start(t);
  const push = SCENARIOS.push()[0];
  g.coordinator.handlePush(push);
  assert.equal(g.coordinator.handlePush(push).status, 'pengiriman_ganda');
  assert.equal(g.coordinator.handlePush({ ...push, deliveryId: 'lain' }).duplicates, 1);
  assert.equal(g.repo.incidents().length, 1);
});

test('nilai asli secret tidak tertulis di file database', async t => {
  const g = await start(t);
  const pushes = [...SCENARIOS.push(), ...SCENARIOS.burst()];
  const secrets = pushes.map(p => /AKIA\w{16}|sk-proj-\w+|admin:(\w+)@/.exec(p.files[0].patch)).map(m => m[1] || m[0]);
  for (const p of pushes) g.coordinator.handlePush(p);
  const dir = path.dirname(g.config.dbFile);
  const raw = fs.readdirSync(dir).map(f => fs.readFileSync(path.join(dir, f), 'latin1')).join('');
  assert.ok(raw.includes('web-toko'));
  for (const s of secrets) assert.ok(!raw.includes(s));
});

test('tugas yang terputus dilanjutkan setelah restart', async t => {
  const g = await start(t, { workUnitMs: 60000 });
  const { incidents: [id] } = g.coordinator.handlePush(SCENARIOS.burst()[0]);
  assert.equal(g.repo.incident(id).status, 'proses');
  await g.stop();
  const again = await start(t, { dbFile: g.config.dbFile });
  again.coordinator.resume();
  await until(() => again.repo.incident(id).status === 'simulasi_selesai');
  await again.stop();
});

test('contoh key tidak membuat insiden; endpoint demo mati di mode biasa; origin asing ditolak', async t => {
  const g = await start(t);
  assert.deepEqual((await (await post(`${g.url}/demo/run/aman`)).json())[0].incidents, []);
  assert.equal((await post(`${g.url}/demo/run/push`, {}, { origin: 'http://jahat.test' })).status, 403);
  const biasa = await start(t, { demo: false });
  assert.equal((await post(`${biasa.url}/demo/run/push`)).status, 404);
});
