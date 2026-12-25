const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const Database = require('better-sqlite3');
const { createApp } = require('../src/server');
const { Repository } = require('../src/db/repository');
const { SCENARIOS, fakeAwsKey } = require('../src/demo/generator');
const { PROJECTS, RESPONDERS } = require('../src/config');

const REPO = 'tim/sandbox';

// GitHub tiruan yang menyimpan branch, commit, PR, dan Issue. gh.fail(method, path) bisa mengembalikan kode error.
async function fakeGitHub(t, files) {
  const gh = { writes: [], pulls: [], issues: [], blobs: {}, trees: {}, commits: {}, branches: {}, fail: () => 0 };
  const id = () => crypto.randomBytes(20).toString('hex');
  gh.tree = f => { const sha = id(); gh.trees[sha] = f; return sha; };
  gh.commit = f => { const sha = id(); gh.commits[sha] = gh.tree(f); return sha; };
  gh.files = branch => gh.trees[gh.commits[gh.branches[branch]]];
  gh.branches.main = gh.commit(files);
  gh.set = (branch, f) => { gh.branches[branch] = gh.commit(f); };
  gh.merge = n => { const pr = gh.pulls[n - 1]; gh.set(pr.base, { ...gh.files(pr.base), ...gh.files(pr.head) }); Object.assign(pr, { merged: true, state: 'closed' }); };
  const server = http.createServer(async (req, res) => {
    let text = ''; for await (const c of req) text += c;
    const body = text ? JSON.parse(text) : {}, url = new URL(req.url, 'http://x'), p = decodeURIComponent(url.pathname).replace(`/repos/${REPO}`, '');
    const send = (data, code = 200) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(data)); };
    const code = gh.fail(req.method, p);
    if (code) return send({ message: 'uji ' + code }, code);
    if (req.method === 'POST') gh.writes.push(p);
    if (p === '') return send({ default_branch: 'main' });
    if (p.startsWith('/branches/')) {
      const sha = gh.branches[p.slice(10)];
      return sha ? send({ commit: { sha, commit: { tree: { sha: gh.commits[sha] } } } }) : send({ message: 'Not Found' }, 404);
    }
    if (p.startsWith('/git/trees/')) return send({ sha: p.slice(11), truncated: false, tree: Object.entries(gh.trees[p.slice(11)]).map(([f, c]) => {
      const sha = id(); gh.blobs[sha] = c; return { path: f, mode: '100644', type: 'blob', sha }; }) });
    if (p.startsWith('/git/blobs/')) return send({ content: Buffer.from(gh.blobs[p.slice(11)]).toString('base64'), encoding: 'base64' });
    if (p === '/git/trees') {
      const next = { ...gh.trees[body.base_tree] };
      for (const e of body.tree) if (e.sha === null) delete next[e.path]; else next[e.path] = e.content;
      return send({ sha: gh.tree(next) }, 201);
    }
    if (p === '/git/commits') { const sha = id(); gh.commits[sha] = body.tree; return send({ sha }, 201); }
    if (p === '/git/refs') { gh.branches[body.ref.replace('refs/heads/', '')] = body.sha; return send({}, 201); }
    if (/^\/pulls\/\d+$/.test(p)) return send({ merged: false, state: 'open', ...gh.pulls[p.slice(7) - 1] });
    const list = p === '/pulls' ? gh.pulls : gh.issues;
    if (req.method === 'POST') { list.push({ ...body, html_url: `https://github.com/${REPO}${p.replace('pulls', 'pull')}/${list.length + 1}` }); return send(list.at(-1), 201); }
    send(p === '/pulls' ? list.filter(x => `tim:${x.head}` === url.searchParams.get('head')) : list);
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  gh.root = `http://127.0.0.1:${server.address().port}`;
  return gh;
}
async function start(t, gh, { dryRun = false, env = 'prod', dbFile } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guardian-aksi-'));
  const project = { id: REPO, repo: REPO, env, shared: 0 };
  const file = dbFile || path.join(dir, 'uji.db');
  const errors = [];
  const g = createApp({ demo: true, dryRun, evaluatorOptions: { intervalMs: 15, onError: m => errors.push(m) }, maxQueue: 1, workUnitMs: 5, dbFile: file, fingerprintKey: 'uji', projects: [...PROJECTS, project],
    responders: RESPONDERS, actionOptions: { retryDelays: [5, 5] }, github: { repo: REPO, token: 'token-uji', secret: 's', project, baseUrl: gh.root } });
  let closed = false;
  g.file = file; g.errors = errors;
  g.stop = async () => { if (!closed) { closed = true; await g.close(); } };
  t.after(async () => { await g.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  return g;
}
const push = (g, filename, text, extra = {}) => g.coordinator.handlePush({ deliveryId: crypto.randomUUID(), repo: REPO, sha: 'c'.repeat(40), author: 'uji',
  files: [{ filename, patch: '@@ -0,0 +1 @@\n' + text.split('\n').map(l => '+' + l).join('\n') }], ...extra }).incidents[0];
async function until(fn) {
  for (let i = 0; i < 400; i++) { if (fn()) return; await new Promise(r => setTimeout(r, 10)); }
  assert.fail('batas waktu habis');
}
const status = (g, id, s) => until(() => g.repo.incident(id).status === s);

test('izin nyata menghasilkan PR tanpa secret dan satu Issue', async t => {
  const key = fakeAwsKey(), text = `AWS_ACCESS_KEY_ID = "${key}"\n`;
  const gh = await fakeGitHub(t, { 'config.py': text, 'README.md': 'x' }), g = await start(t, gh);
  const id = push(g, 'config.py', text);
  assert.equal(gh.writes.length, 0);
  g.coordinator.decide(id, true, 'uji', { real: true });
  await status(g, id, 'menunggu_merge');
  const i = g.repo.incident(id), head = gh.pulls[0].head;
  assert.deepEqual([gh.pulls.length, gh.issues.length, gh.pulls[0].base, i.dry_run], [1, 1, 'main', 0]);
  assert.match(gh.files(head)['config.py'], /os\.environ\["AWS_ACCESS_KEY_ID"\]/);
  assert.equal(gh.files(head)['README.md'], 'x');
  assert.equal(gh.files('main')['config.py'], text); // branch utama tidak disentuh
  assert.ok(g.repo.isFixCommit(gh.branches[head]));
  assert.ok(!JSON.stringify([gh.pulls, gh.issues, g.repo.messages(), i]).includes(key));
  assert.equal(push(g, 'config.py', text), undefined); // masih terbuka, tidak digandakan
});

test('izin yang diberikan saat dry-run tidak pernah menjadi aksi nyata', async t => {
  const text = `K = "${fakeAwsKey()}"`, gh = await fakeGitHub(t, { 'a.py': text }), g = await start(t, gh);
  const id = push(g, 'a.py', text);
  g.coordinator.decide(id, true, 'uji');
  await status(g, id, 'simulasi_selesai');
  assert.equal(gh.writes.length, 0);
});

test('DRY_RUN dan proyek demo tidak menyentuh GitHub', async t => {
  const text = `K = "${fakeAwsKey()}"`, gh = await fakeGitHub(t, { 'a.py': text });
  const dry = await start(t, gh, { dryRun: true }), id = push(dry, 'a.py', text);
  dry.coordinator.decide(id, true, 'uji', { real: true });
  await status(dry, id, 'simulasi_selesai');
  const g = await start(t, gh), demo = g.coordinator.handlePush(SCENARIOS.push()[0]).incidents[0];
  g.coordinator.decide(demo, true, 'uji', { real: true });
  await status(g, demo, 'simulasi_selesai');
  assert.equal(gh.writes.length, 0);
});

test('proyek dev tanpa izin langsung membuat PR; .env dihapus dari branch asalnya', async t => {
  const text = `AWS=${fakeAwsKey()}`, gh = await fakeGitHub(t, {});
  gh.branches.fitur = gh.commit({ '.env': text, 'a.js': '1' });
  const g = await start(t, gh, { env: 'dev' }), id = push(g, '.env', text, { branch: 'fitur' });
  await status(g, id, 'menunggu_merge');
  assert.equal(gh.pulls[0].base, 'fitur');
  assert.deepEqual(gh.files(gh.pulls[0].head), { 'a.js': '1', '.gitignore': '/.env\n' });
});

test('format yang tidak didukung hanya dibuatkan Issue', async t => {
  const text = `k: "${fakeAwsKey()}"`, gh = await fakeGitHub(t, { 'a.yml': text }), g = await start(t, gh, { env: 'dev' });
  const id = push(g, 'a.yml', text);
  await status(g, id, 'perlu_manual');
  assert.deepEqual(gh.writes, ['/issues']);
  assert.match(g.repo.incident(id).note, /belum bisa diperbaiki otomatis/);
});

test('gangguan di setiap langkah tulis tidak menggandakan branch, PR, atau Issue', async t => {
  const text = `K = "${fakeAwsKey()}"`, gh = await fakeGitHub(t, { 'a.py': text }), failed = new Set();
  // Tiap langkah gagal sekali; langkah sebelumnya sudah berhasil, jadi harus dipakai lagi.
  gh.fail = (m, p) => { if (m !== 'POST' || !['/pulls', '/issues'].includes(p) || failed.has(p)) return 0; failed.add(p); return 502; };
  const g = await start(t, gh, { env: 'dev' }), id = push(g, 'a.py', text);
  await status(g, id, 'menunggu_merge');
  assert.deepEqual([gh.writes.filter(w => w === '/git/refs').length, gh.pulls.length, gh.issues.length, failed.size], [1, 1, 1, 2]);
});

test('token tanpa izin: status gagal, lalu berhasil setelah restart', async t => {
  const text = `K = "${fakeAwsKey()}"`, gh = await fakeGitHub(t, { 'a.py': text }), g = await start(t, gh, { env: 'dev' });
  gh.fail = m => (m === 'POST' ? 403 : 0);
  const id = push(g, 'a.py', text);
  await status(g, id, 'gagal');
  assert.match(g.repo.incident(id).note, /403/);
  assert.ok(!g.repo.incident(id).note.includes('token-uji'));
  await g.stop();
  gh.fail = () => 0;
  const again = await start(t, gh, { env: 'dev', dbFile: g.file });
  again.coordinator.resume();
  await status(again, id, 'menunggu_merge');
  await again.stop();
});

test('database versi lama ditambah kolomnya tanpa kehilangan data', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guardian-lama-')), file = path.join(dir, 'lama.db');
  const schema = fs.readFileSync(path.join(__dirname, '../src/db/schema.sql'), 'utf8')
    .replace(/  finished_at INTEGER,[\s\S]*?\n\);/, '  finished_at INTEGER\n);')
    .replace(/  decided_at INTEGER,\r?\n[^\n]*\n\)/, '  decided_at INTEGER\n)');
  const old = new Database(file); old.exec(schema);
  assert.ok(!old.pragma('table_info(incidents)').some(c => c.name === 'pr_url') && !old.pragma('table_info(approvals)').some(c => c.name === 'real'));
  old.exec("INSERT INTO deliveries VALUES ('d', 1)"); old.close();
  const repo = new Repository(file, PROJECTS);
  assert.ok(repo.db.pragma('table_info(incidents)').some(c => c.name === 'pr_url') && repo.db.pragma('table_info(approvals)').some(c => c.name === 'real'));
  assert.equal(repo.recordDelivery('d', 2), false);
  repo.close(); fs.rmSync(dir, { recursive: true, force: true });
});

// ---------- Evaluator ----------
const approve = (g, id) => g.coordinator.decide(id, true, 'uji', { real: true });

test('siklus penuh: verifikasi bersih, merge, rotasi, selesai', async t => {
  const text = `K = "${fakeAwsKey()}"`, gh = await fakeGitHub(t, { 'a.py': text, 'b.txt': 'aman' }), g = await start(t, gh);
  g.evaluator.start();
  const id = push(g, 'a.py', text, { branch: 'main' });
  approve(g, id);
  await until(() => g.repo.incident(id).verified_at);
  assert.equal(g.repo.incident(id).status, 'menunggu_merge');
  assert.match(g.repo.incident(id).note, /tidak ada secret/);
  assert.equal(g.coordinator.confirmRotation(id, 'uji'), false); // belum merge
  gh.merge(1);
  await status(g, id, 'menunggu_rotasi');
  assert.equal(g.coordinator.confirmRotation(id, 'uji'), true);
  const i = g.repo.incident(id);
  assert.ok(i.status === 'selesai' && i.merged_at && i.rotated_at);
  assert.equal(g.repo.incidents().length, 1);
});

test('key yang sama di file kedua memicu re-plan prioritas 4 yang tetap butuh izin', async t => {
  const key = fakeAwsKey(), a = `K = "${key}"`, b = `const k = "${key}";`;
  const gh = await fakeGitHub(t, { 'a.py': a, 'b.js': b }), g = await start(t, gh);
  g.evaluator.start();
  const id = push(g, 'a.py', a);
  approve(g, id);
  await until(() => g.repo.incidents().length === 2);
  const child = g.repo.incidents().find(i => i.parent_id === id);
  assert.deepEqual([child.kind, child.priority, child.file_path, child.status, child.depth, child.detected_by], ['related', 4, 'b.js', 'menunggu_izin', 1, 'Evaluator']);
  assert.match(g.repo.incident(id).note, new RegExp(`Re-plan: #${child.id}`));
  assert.equal(gh.pulls.length, 1); // belum disetujui
  approve(g, child.id);
  await until(() => g.repo.incident(child.id).verified_at);
  // Induk masih terbuka di main, jadi tidak dibuatkan insiden lagi.
  assert.equal(g.repo.incidents().length, 2);
  assert.ok(!JSON.stringify([g.repo.incidents(), g.repo.messages(), gh.pulls, gh.issues]).includes(key));
});

test('re-plan berhenti setelah dua tingkat dan meminta penanganan manual', async t => {
  const line = () => `K = "${fakeAwsKey()}"`, first = line(), gh = await fakeGitHub(t, { 'a.py': first }), g = await start(t, gh, { env: 'dev' });
  g.evaluator.start();
  // Setiap PR baru membawa secret baru, seolah kebocoran terus bertambah.
  const create = g.coordinator.actions.github.createCommit.bind(g.coordinator.actions.github);
  let n = 0;
  g.coordinator.actions.github.createCommit = async (name, base, changes, message) => {
    const extra = { path: `baru${++n}.py`, content: line() };
    gh.set('main', { ...gh.files('main'), [extra.path]: extra.content });
    return create(name, base, [...changes, extra], message);
  };
  push(g, 'a.py', first);
  await until(() => g.repo.incidents().length === 3 && g.repo.incidents().every(i => i.verified_at));
  await new Promise(r => setTimeout(r, 60));
  assert.deepEqual(g.repo.incidents().map(i => i.depth), [2, 1, 0]);
  assert.match(g.repo.incidents()[0].note, /batas re-plan tercapai.*baru3\.py/);
});

test('temuan yang ditolak atau sudah dirotasi tidak diajukan lagi, dan jumlah re-plan dibatasi', async t => {
  const files = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`f${i}.py`, `K = "${fakeAwsKey()}"`]));
  const gh = await fakeGitHub(t, files), g = await start(t, gh);
  const ditolak = push(g, 'f1.py', files['f1.py']), dirotasi = push(g, 'f2.py', files['f2.py']);
  g.coordinator.decide(ditolak, false, 'uji');
  g.repo.updateIncident(dirotasi, { status: 'selesai' });
  g.evaluator.start();
  const id = push(g, 'f0.py', files['f0.py']);
  approve(g, id);
  await until(() => g.repo.incident(id).verified_at);
  const children = g.repo.incidents().filter(i => i.parent_id === id).map(i => i.file_path).sort();
  assert.deepEqual(children, ['f3.py', 'f4.py', 'f5.py', 'f6.py', 'f7.py']);
  assert.match(g.repo.incident(id).note, /1 secret lain di f8\.py/);
});

test('PR ditutup tanpa merge menjadi manual, lalu lanjut ke rotasi setelah dibersihkan sendiri', async t => {
  const text = `K = "${fakeAwsKey()}"`, gh = await fakeGitHub(t, { 'a.py': text }), g = await start(t, gh, { env: 'dev' });
  g.evaluator.start();
  const id = push(g, 'a.py', text);
  await until(() => g.repo.incident(id).verified_at);
  gh.pulls[0].state = 'closed';
  await status(g, id, 'perlu_manual');
  gh.set('main', { 'a.py': 'K = None' });
  await status(g, id, 'menunggu_rotasi');
});

test('merge yang mengembalikan secret tidak dianggap bersih', async t => {
  const text = `K = "${fakeAwsKey()}"`, gh = await fakeGitHub(t, { 'a.py': text }), g = await start(t, gh, { env: 'dev' });
  g.evaluator.start();
  const id = push(g, 'a.py', text);
  await until(() => g.repo.incident(id).verified_at);
  Object.assign(gh.pulls[0], { merged: true, state: 'closed' }); // main tidak berubah
  await status(g, id, 'perlu_manual');
  assert.match(g.repo.incident(id).note, /masih ada/);
});

test('gangguan API saat verifikasi dicoba lagi, dan PR lama tanpa verifikasi ikut diperiksa', async t => {
  const text = `K = "${fakeAwsKey()}"`, gh = await fakeGitHub(t, { 'a.py': text }), g = await start(t, gh, { env: 'dev' });
  const id = push(g, 'a.py', text); // evaluator belum jalan, seperti PR dari versi sebelumnya
  await status(g, id, 'menunggu_merge');
  gh.fail = (m, p) => (p.startsWith('/git/trees/') ? 502 : 0);
  g.evaluator.start();
  await until(() => g.errors.length > 0);
  assert.equal(g.repo.incident(id).verified_at, null);
  gh.fail = () => 0;
  await until(() => g.repo.incident(id).verified_at);
});

test('secret yang sama di branch lain mendapat insiden sendiri', async t => {
  const text = `K = "${fakeAwsKey()}"`, gh = await fakeGitHub(t, { 'a.py': text }), g = await start(t, gh);
  assert.ok(push(g, 'a.py', text, { branch: 'main' }));
  assert.equal(push(g, 'a.py', text, { branch: 'main' }), undefined);
  assert.ok(push(g, 'a.py', text, { branch: 'fitur' }));
});

test('izin nyata yang belum tuntas tidak ditutup sebagai simulasi saat kembali ke dry-run', async t => {
  const text = `K = "${fakeAwsKey()}"`, gh = await fakeGitHub(t, { 'a.py': text }), g = await start(t, gh);
  gh.fail = m => (m === 'POST' ? 403 : 0);
  const id = push(g, 'a.py', text);
  approve(g, id);
  await status(g, id, 'gagal');
  await g.stop();
  gh.fail = () => 0;
  const dry = await start(t, gh, { dryRun: true, dbFile: g.file });
  dry.coordinator.resume();
  assert.equal(dry.repo.incident(id).status, 'gagal');
  await dry.stop();
  const real = await start(t, gh, { dbFile: g.file });
  real.coordinator.resume();
  await status(real, id, 'menunggu_merge');
  await real.stop();
});

test('repo tanpa fitur Issues tetap mendapat PR', async t => {
  const text = `K = "${fakeAwsKey()}"`, gh = await fakeGitHub(t, { 'a.py': text }), g = await start(t, gh, { env: 'dev' });
  gh.fail = (m, p) => (p === '/issues' ? 410 : 0);
  const id = push(g, 'a.py', text);
  await status(g, id, 'menunggu_merge');
  assert.equal(gh.pulls.length, 1);
  assert.match(g.repo.incident(id).note, /Issues dimatikan/);
});

test('aksi nyata yang masih menunggu lelang atau sudah punya PR tidak disimulasikan saat dry-run', async t => {
  const text = `K = "${fakeAwsKey()}"`, gh = await fakeGitHub(t, { 'a.py': text }), g = await start(t, gh);
  g.coordinator.stopped = true; // disetujui, tetapi server mati sebelum dilelang
  const waiting = push(g, 'a.py', text);
  approve(g, waiting);
  assert.equal(g.repo.incident(waiting).status, 'siap');
  const started = push(g, 'b.py', `K = "${fakeAwsKey()}"`);
  g.repo.db.prepare('UPDATE incidents SET needs_approval = 0 WHERE id = ?').run(started);
  g.repo.updateIncident(started, { status: 'proses', pr_url: `https://github.com/${REPO}/pull/9` });
  await g.stop();
  const dry = await start(t, gh, { dryRun: true, dbFile: g.file });
  dry.coordinator.resume();
  assert.deepEqual([waiting, started].map(id => dry.repo.incident(id).status), ['gagal', 'gagal']);
  await dry.stop();
});
