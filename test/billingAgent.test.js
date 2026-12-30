'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Repository } = require('../src/db/repository');
const {
  loadBillingConfig,
  estimateCost,
  evaluateProject,
  runOnce,
} = require('../src/agents/billingAgent');

const TEST_PROJECT = { id: 'proj-a', repo: 'demo/proj-a', env: 'prod', shared: 0 };

function createTempRepo(t, projects = [TEST_PROJECT]) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guardian-billing-'));
  const dbPath = path.join(dir, 'test.db');
  const repo = new Repository(dbPath, projects);
  t.after(() => {
    try {
      repo.close();
    } catch {
      // Sudah ditutup di dalam tes simulasi restart
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { dir, dbPath, repo };
}

function makeFakeCloud(instanceListRef) {
  return {
    calls: [],
    async describeInstances(filters = []) {
      this.calls.push(filters);
      return instanceListRef();
    },
  };
}

function runningInstances(count, repoName = TEST_PROJECT.repo) {
  return Array.from({ length: count }, (_, idx) => ({
    instanceId: `i-${idx + 1}`,
    state: 'running',
    tags: { project: repoName },
  }));
}

test('estimateCost: 3 instance running sesuai tag dan 1 stopped menghasilkan 3 x tarif', async () => {
  const instances = [
    ...runningInstances(3, 'demo/proj-a'),
    { instanceId: 'i-stop', state: 'stopped', tags: { project: 'demo/proj-a' } },
  ];
  const cloud = makeFakeCloud(() => instances);
  const res = await estimateCost(cloud, 'demo/proj-a', 0.5);

  assert.equal(res.instanceCount, 3);
  assert.equal(res.costValue, 1.5);
  assert.deepEqual(cloud.calls[0], [
    { Name: 'tag:project', Values: ['demo/proj-a'] },
    { Name: 'instance-state-name', Values: ['running'] },
  ]);
});

test('estimateCost: instance tanpa tag project atau milik proyek lain tidak ikut dihitung', async () => {
  const instances = [
    { instanceId: 'i-1', state: 'running', tags: { project: 'demo/proj-a' } },
    { instanceId: 'i-untagged', state: 'running', tags: {} },
    { instanceId: 'i-other', state: 'running', tags: { project: 'demo/proj-lain' } },
  ];
  const cloud = makeFakeCloud(() => instances);
  const res = await estimateCost(cloud, 'demo/proj-a', 0.75);

  assert.equal(res.instanceCount, 1);
  assert.equal(res.costValue, 0.75);
});

test('batas baseline: kurang dari N menghasilkan collecting, tepat N menghasilkan normal tanpa ALERT', async (t) => {
  const { repo } = createTempRepo(t);
  const alerts = [];
  const cloud = makeFakeCloud(() => runningInstances(2));
  const config = { hourlyRate: 0.5, threshold: 1.0, baselineSamples: 3 };
  const sendMessage = (msg) => {
    repo.addMessage(msg);
    alerts.push(msg);
  };

  const r1 = await runOnce({ cloud, repo, sendMessage, config, now: 1000 });
  const r2 = await runOnce({ cloud, repo, sendMessage, config, now: 2000 });
  const r3 = await runOnce({ cloud, repo, sendMessage, config, now: 3000 });

  assert.equal(r1[0].decision, 'collecting');
  assert.equal(r2[0].decision, 'collecting');
  assert.equal(r3[0].decision, 'normal');
  assert.equal(r3[0].baseline, 1.0);
  assert.equal(alerts.length, 0);
});

test('evaluateProject: biaya normal menghasilkan normal dan satu snapshot tinggi tidak memicu ALERT', () => {
  const baseState = {
    baselineSamples: 3,
    threshold: 1.0,
    baselineValues: [1.0, 1.0, 1.0],
    consecutiveHigh: 0,
    alerted: false,
  };

  const normal = evaluateProject(baseState, 1.5);
  assert.equal(normal.decision, 'normal');
  assert.equal(normal.nextState.consecutiveHigh, 0);

  const highOnce = evaluateProject(baseState, 2.5);
  assert.equal(highOnce.decision, 'normal');
  assert.equal(highOnce.nextState.consecutiveHigh, 1);
  assert.equal(highOnce.nextState.alerted, false);
});

test('dua snapshot berturut-turut di atas ambang memicu tepat satu ALERT dan snapshot tinggi ketiga tidak mengulang', async (t) => {
  const { repo } = createTempRepo(t);
  const alerts = [];
  let count = 2; // biaya 1.0 (baseline)
  const cloud = makeFakeCloud(() => runningInstances(count));
  const config = { hourlyRate: 0.5, threshold: 1.0, baselineSamples: 3 };
  const sendMessage = (msg) => {
    repo.addMessage(msg);
    alerts.push(msg);
  };

  // Baseline 3 snapshot (1.0, 1.0, 1.0) -> limit 2.0
  await runOnce({ cloud, repo, sendMessage, config, now: 1000 });
  await runOnce({ cloud, repo, sendMessage, config, now: 2000 });
  await runOnce({ cloud, repo, sendMessage, config, now: 3000 });

  count = 6; // biaya 3.0 (> 2.0)
  const s4 = await runOnce({ cloud, repo, sendMessage, config, now: 4000 });
  const s5 = await runOnce({ cloud, repo, sendMessage, config, now: 5000 });
  const s6 = await runOnce({ cloud, repo, sendMessage, config, now: 6000 });

  assert.equal(s4[0].decision, 'normal');
  assert.equal(s5[0].decision, 'alert');
  assert.equal(s6[0].decision, 'normal');
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].incidentId, null);
  assert.equal(alerts[0].from, 'billing');
  assert.equal(alerts[0].to, 'coordinator');
  assert.equal(alerts[0].performative, 'ALERT');
  assert.equal(alerts[0].payload.projectId, TEST_PROJECT.id);
  assert.equal(alerts[0].payload.snapshotId, s5[0].snapshotId);
  assert.equal(alerts[0].payload.costValue, 3.0);
  assert.equal(alerts[0].payload.baseline, 1.0);
  assert.equal(alerts[0].payload.threshold, 1.0);
  assert.equal(alerts[0].payload.hourlyRate, 0.5);
});

test('simulasi restart: setelah ALERT tersimpan di agent_messages, snapshot tinggi berikutnya tidak mengirim ALERT kedua', async (t) => {
  const { dbPath, repo: repo1 } = createTempRepo(t);
  const alerts = [];
  let count = 2; // biaya 1.0
  const cloud = makeFakeCloud(() => runningInstances(count));
  const config = { hourlyRate: 0.5, threshold: 1.0, baselineSamples: 3 };
  const makeSender = (r) => (msg) => {
    r.addMessage(msg);
    alerts.push(msg);
  };

  await runOnce({ cloud, repo: repo1, sendMessage: makeSender(repo1), config, now: 1000 });
  await runOnce({ cloud, repo: repo1, sendMessage: makeSender(repo1), config, now: 2000 });
  await runOnce({ cloud, repo: repo1, sendMessage: makeSender(repo1), config, now: 3000 });

  count = 6; // biaya 3.0
  await runOnce({ cloud, repo: repo1, sendMessage: makeSender(repo1), config, now: 4000 });
  const trigger = await runOnce({ cloud, repo: repo1, sendMessage: makeSender(repo1), config, now: 5000 });
  assert.equal(trigger[0].decision, 'alert');
  assert.equal(alerts.length, 1);

  // Tutup dan buat ulang koneksi Repository (simulasi restart)
  repo1.close();
  const repo2 = new Repository(dbPath, [TEST_PROJECT]);
  try {
    const afterRestart = await runOnce({
      cloud,
      repo: repo2,
      sendMessage: makeSender(repo2),
      config,
      now: 6000,
    });
    assert.equal(afterRestart[0].decision, 'normal');
    assert.equal(alerts.length, 1);
  } finally {
    repo2.close();
  }
});

test('episode baru dengan timestamp now yang sama memicu tepat satu ALERT baru (independen waktu)', async (t) => {
  const { repo } = createTempRepo(t);
  const alerts = [];
  let count = 2; // biaya 1.0
  const cloud = makeFakeCloud(() => runningInstances(count));
  const config = { hourlyRate: 0.5, threshold: 1.0, baselineSamples: 3 };
  const sendMessage = (msg) => {
    repo.addMessage(msg);
    alerts.push(msg);
  };
  const SAME_NOW = 1700000000000;

  // Baseline 3 snapshot (1.0)
  await runOnce({ cloud, repo, sendMessage, config, now: SAME_NOW });
  await runOnce({ cloud, repo, sendMessage, config, now: SAME_NOW });
  await runOnce({ cloud, repo, sendMessage, config, now: SAME_NOW });

  // Normal
  await runOnce({ cloud, repo, sendMessage, config, now: SAME_NOW });

  // Naik dua kali -> ALERT #1
  count = 6;
  await runOnce({ cloud, repo, sendMessage, config, now: SAME_NOW });
  const firstAlert = await runOnce({ cloud, repo, sendMessage, config, now: SAME_NOW });
  assert.equal(firstAlert[0].decision, 'alert');
  assert.equal(alerts.length, 1);

  // Kembali normal
  count = 2;
  const recovered = await runOnce({ cloud, repo, sendMessage, config, now: SAME_NOW });
  assert.equal(recovered[0].decision, 'normal');

  // Naik dua kali lagi -> ALERT #2
  count = 6;
  const highAgain1 = await runOnce({ cloud, repo, sendMessage, config, now: SAME_NOW });
  const highAgain2 = await runOnce({ cloud, repo, sendMessage, config, now: SAME_NOW });
  assert.equal(highAgain1[0].decision, 'normal');
  assert.equal(highAgain2[0].decision, 'alert');
  assert.equal(alerts.length, 2);
  assert.equal(alerts[1].payload.snapshotId, highAgain2[0].snapshotId);
  assert.ok(alerts[1].payload.snapshotId > alerts[0].payload.snapshotId);
});

test('urutan runOnce: snapshot baru tidak dihitung dua kali dan baseline tidak bergeser', async (t) => {
  const { repo } = createTempRepo(t);
  const alerts = [];
  let count = 2; // biaya 1.0
  const cloud = makeFakeCloud(() => runningInstances(count));
  const config = { hourlyRate: 0.5, threshold: 1.0, baselineSamples: 3 };
  const sendMessage = (msg) => {
    repo.addMessage(msg);
    alerts.push(msg);
  };

  // Jika snapshot baru dihitung dua kali, snapshot ke-2 akan dianggap lengkap.
  const s1 = await runOnce({ cloud, repo, sendMessage, config, now: 1000 });
  const s2 = await runOnce({ cloud, repo, sendMessage, config, now: 2000 });
  const s3 = await runOnce({ cloud, repo, sendMessage, config, now: 3000 });
  assert.equal(s1[0].decision, 'collecting');
  assert.equal(s2[0].decision, 'collecting');
  assert.equal(s3[0].decision, 'normal');
  assert.equal(s3[0].baseline, 1.0);

  // Jika snapshot tinggi ke-4 dihitung dua kali, consecutiveHigh menjadi 2 dan langsung ALERT.
  count = 10; // biaya 5.0 (jauh di atas baseline 1.0)
  const s4 = await runOnce({ cloud, repo, sendMessage, config, now: 4000 });
  assert.equal(s4[0].decision, 'normal');
  assert.equal(s4[0].baseline, 1.0);
  assert.equal(alerts.length, 0);

  // Snapshot ke-5 juga tinggi -> baru ALERT, baseline tetap 1.0 (tidak bergeser ke rata-rata baru).
  const s5 = await runOnce({ cloud, repo, sendMessage, config, now: 5000 });
  assert.equal(s5[0].decision, 'alert');
  assert.equal(s5[0].baseline, 1.0);
  assert.equal(alerts.length, 1);
  assert.equal(repo.billingSnapshots(TEST_PROJECT.id).length, 5);
});

test('loadBillingConfig: membaca env BILLING_HOURLY_RATE & BILLING_THRESHOLD dan memakai default bila kosong', () => {
  const defaults = loadBillingConfig({});
  assert.equal(defaults.hourlyRate, 0.5);
  assert.equal(defaults.threshold, 1.0);
  assert.equal(defaults.baselineSamples, 3);

  const custom = loadBillingConfig({
    BILLING_HOURLY_RATE: '1.25',
    BILLING_THRESHOLD: '2.5',
    BILLING_BASELINE_SAMPLES: '4',
  });
  assert.equal(custom.hourlyRate, 1.25);
  assert.equal(custom.threshold, 2.5);
  assert.equal(custom.baselineSamples, 4);
});
