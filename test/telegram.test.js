const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { createApp } = require('../src/server');
const { SCENARIOS } = require('../src/demo/generator');
const { PROJECTS, RESPONDERS } = require('../src/config');

const TOKEN = '1:token-uji', ADMIN = 11, ADMIN2 = 22, ASING = 99;

// Bot API tiruan: mencatat panggilan dan mengirim klik lewat getUpdates.
async function fakeTelegram(t) {
  const tg = { calls: [], updates: [], failSend: 0, conflict: false };
  const server = http.createServer(async (req, res) => {
    let text = ''; for await (const c of req) text += c;
    const method = req.url.split('/').pop(), body = text ? JSON.parse(text) : {};
    const reply = (result, code = 200) => { res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify(code === 200 ? { ok: true, result } : { ok: false, error_code: code, description: 'uji ' + code })); };
    if (method === 'getMe') return reply({ id: 1, is_bot: true, first_name: 'b', username: 'uji_bot' });
    if (method === 'getUpdates') {
      if (tg.conflict) return reply(null, 409);
      await new Promise(r => setTimeout(r, 10));
      return reply(tg.updates.splice(0));
    }
    tg.calls.push({ method, ...body });
    if (method === 'sendMessage' && tg.failSend-- > 0) return reply(null, 500);
    reply(method === 'sendMessage' ? { message_id: tg.calls.length, date: 0, chat: { id: body.chat_id, type: 'private' }, text: body.text } : true);
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  let n = 0;
  const from = id => ({ id, is_bot: false, first_name: 'Orang' });
  tg.click = (user, data) => tg.updates.push({ update_id: ++n, callback_query: { id: String(n), from: from(user), chat_instance: 'x', data } });
  tg.say = (user, text) => tg.updates.push({ update_id: ++n, message: { message_id: n, date: 0, from: from(user), chat: { id: user, type: 'private' }, text,
    entities: [{ type: 'bot_command', offset: 0, length: text.length }] } });
  tg.of = m => tg.calls.filter(c => c.method === m);
  tg.root = `http://127.0.0.1:${server.address().port}`;
  return tg;
}
async function start(t, tg, { adminIds = [ADMIN], dbFile, github = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guardian-tg-')), errors = [];
  const g = createApp({ demo: true, maxQueue: 1, workUnitMs: 5, dbFile: dbFile || path.join(dir, 'uji.db'), fingerprintKey: 'uji', github,
    projects: github ? [...PROJECTS, github.project] : PROJECTS, responders: RESPONDERS,
    telegram: { token: TOKEN, adminIds, apiRoot: tg.root, retryMs: 20 }, telegramOptions: { onError: m => errors.push(m) } });
  g.telegram.start();
  Object.assign(g, { errors, dbFile: dbFile || path.join(dir, 'uji.db') });
  let closed = false;
  g.stop = async () => { if (!closed) { closed = true; await g.close(); } };
  t.after(async () => { await g.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  g.push = () => { const p = SCENARIOS.push()[0]; return { patch: p.files[0].patch, id: g.coordinator.handlePush(p).incidents[0] }; };
  return g;
}
async function until(fn) {
  for (let i = 0; i < 400; i++) { if (fn()) return; await new Promise(r => setTimeout(r, 10)); }
  assert.fail('batas waktu habis');
}

test('permintaan izin terkirim tersamar, lalu Setujui menyelesaikan insiden dan memperbarui pesan', async t => {
  const tg = await fakeTelegram(t), g = await start(t, tg);
  const { id, patch } = g.push();
  await until(() => tg.of('sendMessage').length === 1);
  const [m] = tg.of('sendMessage'), key = /AKIA\w{16}/.exec(patch)[0];
  assert.equal(m.chat_id, ADMIN);
  assert.ok(m.text.includes(`${key.slice(0, 4)}****`) && !JSON.stringify(tg.calls).includes(key));
  assert.deepEqual(m.reply_markup.inline_keyboard[0].map(b => b.callback_data), [`ya:${id}`, `tidak:${id}`]);
  tg.click(ADMIN, `ya:${id}`);
  await until(() => tg.of('editMessageText').some(e => e.text.includes('dry-run selesai')));
  assert.equal(g.repo.incident(id).status, 'simulasi_selesai');
  assert.match(g.repo.approval(id).decided_by, /Telegram 11/);
  assert.ok(tg.of('editMessageText').every(e => !e.reply_markup));
});

test('Tolak menutup insiden tanpa lelang', async t => {
  const tg = await fakeTelegram(t), g = await start(t, tg);
  const { id } = g.push();
  tg.click(ADMIN, `tidak:${id}`);
  await until(() => g.repo.incident(id).status === 'ditolak');
  assert.ok(!g.repo.messages().some(m => m.performative === 'CFP'));
});

test('klik user tidak terdaftar ditolak', async t => {
  const tg = await fakeTelegram(t), g = await start(t, tg);
  const { id } = g.push();
  tg.click(ASING, `ya:${id}`);
  await until(() => tg.of('answerCallbackQuery').length === 1);
  assert.match(tg.of('answerCallbackQuery')[0].text, /tidak terdaftar/);
  assert.equal(g.repo.incident(id).status, 'menunggu_izin');
});

test('dua pemberi izin: keputusan pertama berlaku dan kedua pesan diperbarui', async t => {
  const tg = await fakeTelegram(t), g = await start(t, tg, { adminIds: [ADMIN, ADMIN2] });
  const { id } = g.push();
  await until(() => tg.of('sendMessage').length === 2);
  tg.click(ADMIN2, `tidak:${id}`); tg.click(ADMIN, `ya:${id}`);
  await until(() => tg.of('answerCallbackQuery').length === 2 && tg.of('editMessageText').length === 2);
  assert.match(tg.of('answerCallbackQuery')[1].text, /sudah diputuskan/);
  assert.equal(g.repo.incident(id).status, 'ditolak');
  assert.deepEqual(tg.of('editMessageText').map(e => e.chat_id).sort(), [ADMIN, ADMIN2]);
});

test('pengiriman gagal dicoba ulang tanpa membocorkan token', async t => {
  const tg = await fakeTelegram(t); tg.failSend = 2;
  const g = await start(t, tg); g.push();
  await until(() => g.repo.activeTelegramMessages().length === 1);
  assert.equal(tg.of('sendMessage').length, 3);
  assert.ok(g.errors.length > 0 && !g.errors.join().includes('token-uji'));
});

test('restart: yang belum terkirim dikirim, yang sudah terkirim tidak diulang', async t => {
  const tg = await fakeTelegram(t), g = await start(t, tg);
  const first = g.push().id;
  await until(() => g.repo.activeTelegramMessages().length === 1);
  await g.telegram.stop();
  const second = g.push().id; // terjadi saat bot mati
  await g.stop();
  const again = await start(t, tg, { dbFile: g.dbFile });
  await until(() => again.repo.activeTelegramMessages().length === 2);
  assert.equal(tg.of('sendMessage').length, 2);
  tg.click(ADMIN, `ya:${first}`); tg.click(ADMIN, `tidak:${second}`);
  await until(() => again.repo.incident(first).status === 'simulasi_selesai' && again.repo.incident(second).status === 'ditolak');
  await again.stop();
});

test('/start memberi tahu ID dan status pendaftaran', async t => {
  const tg = await fakeTelegram(t); await start(t, tg);
  tg.say(ASING, '/start'); tg.say(ADMIN, '/start');
  await until(() => tg.of('sendMessage').length === 2);
  assert.match(tg.of('sendMessage').find(m => m.chat_id === ASING).text, /ID Anda: 99/);
  assert.match(tg.of('sendMessage').find(m => m.chat_id === ADMIN).text, /Anda terdaftar/);
});

test('bot yang dipakai server lain dilaporkan, server tetap hidup', async t => {
  const tg = await fakeTelegram(t); tg.conflict = true;
  const g = await start(t, tg);
  await until(() => g.errors.some(e => e.includes('server lain')));
});

test('dashboard tidak bisa memberi izin untuk repo GitHub saat Telegram aktif', async t => {
  const project = { id: 'tim/sandbox', repo: 'tim/sandbox', env: 'prod', shared: 0 };
  const tg = await fakeTelegram(t), g = await start(t, tg, { github: { repo: project.repo, token: 'x', secret: 'x', project } });
  g.server.listen(0, '127.0.0.1'); await once(g.server, 'listening');
  const { incidents: [id] } = g.coordinator.handlePush({ ...SCENARIOS.push()[0], repo: project.repo });
  const decide = i => fetch(`http://127.0.0.1:${g.server.address().port}/demo/decide/${i}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"approved":true}' });
  assert.equal((await decide(id)).status, 403);
  assert.equal(g.repo.incident(id).status, 'menunggu_izin');
  assert.equal((await decide(g.push().id)).status, 200); // proyek demo tetap bisa
});

test('mode nyata: tombol dry-run lama ditolak, pesan diperbarui, hasil PR dikirim sebagai pesan baru', async t => {
  const tg = await fakeTelegram(t), g = await start(t, tg);
  const { id } = g.push();
  await until(() => g.repo.activeTelegramMessages().length === 1);
  // Setara dengan server yang dijalankan ulang dengan DRY_RUN=false.
  g.coordinator.actions = { projectId: 'web-toko', handle: async () => ({ status: 'menunggu_merge', pr_url: 'https://github.com/a/b/pull/1', issue_url: 'https://github.com/a/b/issues/2' }) };
  tg.click(ADMIN, `ya:${id}`);
  await until(() => tg.of('answerCallbackQuery').length === 1 && tg.of('editMessageText').length === 1);
  assert.match(tg.of('answerCallbackQuery')[0].text, /Mode aksi sudah berubah/);
  assert.equal(g.repo.incident(id).status, 'menunggu_izin');
  const edit = tg.of('editMessageText')[0];
  assert.match(edit.text, /Pull Request/);
  assert.equal(edit.reply_markup.inline_keyboard[0][0].callback_data, `ya:${id}:nyata`);
  tg.click(ADMIN, `ya:${id}:nyata`);
  await until(() => tg.of('sendMessage').length === 2 && g.repo.activeTelegramMessages()[0].state === 'menunggu_merge');
  assert.match(tg.of('sendMessage')[1].text, /PR siap ditinjau[\s\S]*pull\/1/);
  assert.equal(g.repo.approval(id).real, 1);
});

test('konfirmasi rotasi lewat tombol, hanya oleh yang terdaftar', async t => {
  const tg = await fakeTelegram(t), g = await start(t, tg), { id } = g.push();
  await until(() => g.repo.activeTelegramMessages().length === 1);
  g.coordinator.decide(id, true, 'uji');
  await until(() => g.repo.incident(id).status === 'simulasi_selesai');
  const { id: second } = g.push();
  await until(() => g.repo.activeTelegramMessages().some(m => m.incident_id === second));
  g.coordinator.cleaned(second, { merged: true });
  await until(() => g.repo.activeTelegramMessages().some(m => m.state === 'menunggu_rotasi'));
  const ask = tg.of('sendMessage').at(-1);
  assert.equal(ask.reply_markup.inline_keyboard[0][0].callback_data, `rotasi:${second}`);
  tg.click(ASING, `rotasi:${second}`);
  await until(() => tg.of('answerCallbackQuery').length === 1);
  assert.equal(g.repo.incident(second).status, 'menunggu_rotasi');
  tg.click(ADMIN, `rotasi:${second}`);
  await until(() => g.repo.incident(second).status === 'selesai' && tg.of('editMessageText').some(e => e.text.includes('key sudah dirotasi') && !e.reply_markup));
  // Yang diperbarui adalah pesan bertombol, bukan pesan izin yang pertama.
  const last = tg.of('editMessageText').findLast(e => e.text.includes('selesai, key sudah dirotasi'));
  assert.equal(last.message_id, tg.calls.indexOf(ask) + 1);
});

test('selama belum ada pemberi izin terdaftar, dashboard demo tetap bisa memutuskan', async t => {
  const project = { id: 'tim/sandbox', repo: 'tim/sandbox', env: 'prod', shared: 0 };
  const g = await start(t, await fakeTelegram(t), { adminIds: [], github: { repo: project.repo, token: 't', secret: 's', project } });
  g.server.listen(0, '127.0.0.1');
  await once(g.server, 'listening');
  const [id] = g.coordinator.handlePush({ ...SCENARIOS.push()[0], repo: project.repo }).incidents;
  const res = await fetch(`http://127.0.0.1:${g.server.address().port}/demo/decide/${id}`, { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: '{"approved":true}' });
  assert.equal(res.status, 200);
});
