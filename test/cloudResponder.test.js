'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  findIdleInstances,
  planResponse,
  runResponse,
} = require('../src/agents/cloudResponder');

const INCIDENT = { id: 101, repo_full_name: 'demo/app-dev' };

function makeFakeCloud({
  instances = [],
  afterStopStates = {},
  snapshotResult = ['snap-001'],
  snapshotError = null,
  stopError = null,
  verifyError = null,
} = {}) {
  const order = [];
  let describeCalls = 0;
  let snapshotCalls = 0;
  let stopCalls = 0;

  return {
    order,
    get counts() {
      return { describeCalls, snapshotCalls, stopCalls };
    },
    async describeInstances(filters = []) {
      describeCalls++;
      order.push({ op: 'describeInstances', filters });
      const idFilter = filters.find((f) => f.Name === 'instance-id');
      if (idFilter) {
        if (verifyError) throw verifyError;
        return idFilter.Values.map((id) => ({
          instanceId: id,
          state: afterStopStates[id] ?? 'stopped',
          tags: {},
        }));
      }
      return instances;
    },
    async snapshotInstanceVolumes(instanceId, description) {
      snapshotCalls++;
      order.push({ op: 'snapshotInstanceVolumes', instanceId, description });
      if (snapshotError) throw snapshotError;
      return snapshotResult;
    },
    async stopInstances(instanceIds) {
      stopCalls++;
      order.push({ op: 'stopInstances', instanceIds });
      if (stopError) throw stopError;
      return instanceIds.map((id) => ({
        instanceId: id,
        previousState: 'running',
        currentState: afterStopStates[id] ?? 'stopping',
      }));
    },
  };
}

test('findIdleInstances: mendeteksi idle=true sesuai project, mengabaikan tanpa idle atau idle=false', async () => {
  const cloud = makeFakeCloud({
    instances: [
      { instanceId: 'i-idle', state: 'running', tags: { project: 'demo/app-dev', idle: 'true', env: 'dev' } },
      { instanceId: 'i-no-idle', state: 'running', tags: { project: 'demo/app-dev', env: 'dev' } },
      { instanceId: 'i-false', state: 'running', tags: { project: 'demo/app-dev', idle: 'false', env: 'dev' } },
      { instanceId: 'i-stopped', state: 'stopped', tags: { project: 'demo/app-dev', idle: 'true', env: 'dev' } },
    ],
  });

  const found = await findIdleInstances(cloud, 'demo/app-dev');
  assert.deepEqual(found.map((i) => i.instanceId), ['i-idle']);
});

test('instance env=prod menghasilkan butuh_izin tanpa memanggil snapshot atau stop (dryRun true maupun false)', async () => {
  const prodInstance = {
    instanceId: 'i-prod',
    state: 'running',
    tags: { project: 'demo/app-dev', idle: 'true', env: 'prod' },
  };
  assert.equal(planResponse(prodInstance), 'butuh_izin');

  for (const dryRun of [true, false]) {
    const cloud = makeFakeCloud({ instances: [prodInstance] });
    const results = await runResponse({ cloud, incident: INCIDENT, dryRun });
    assert.equal(results.length, 1);
    assert.equal(results[0].instanceId, 'i-prod');
    assert.equal(results[0].action, 'butuh_izin');
    assert.equal(cloud.counts.snapshotCalls, 0);
    assert.equal(cloud.counts.stopCalls, 0);
  }
});

test('DRY_RUN true dan default tidak memanggil snapshot atau stop dan menghasilkan dry_run', async () => {
  const devInstance = {
    instanceId: 'i-dev',
    state: 'running',
    tags: { project: 'demo/app-dev', idle: 'true', env: 'dev' },
  };

  for (const opts of [{ dryRun: true }, {}]) {
    const cloud = makeFakeCloud({ instances: [devInstance] });
    const logs = [];
    const results = await runResponse({
      cloud,
      incident: INCIDENT,
      ...opts,
      onLog: (entry) => logs.push(entry),
    });

    assert.equal(results.length, 1);
    assert.equal(results[0].action, 'dry_run');
    assert.equal(cloud.counts.snapshotCalls, 0);
    assert.equal(cloud.counts.stopCalls, 0);
    assert.deepEqual(logs, [{ instanceId: 'i-dev', action: 'dry_run', state: 'running' }]);
  }
});

test('DRY_RUN false non-prod: urutan panggilan snapshot dulu lalu stop dan verifikasi stopped', async () => {
  const devInstance = {
    instanceId: 'i-dev-1',
    state: 'running',
    tags: { project: 'demo/app-dev', idle: 'true', env: 'dev' },
  };
  const cloud = makeFakeCloud({
    instances: [devInstance],
    afterStopStates: { 'i-dev-1': 'stopped' },
    snapshotResult: ['snap-123'],
  });

  const results = await runResponse({ cloud, incident: INCIDENT, dryRun: false });
  assert.equal(results.length, 1);
  assert.equal(results[0].action, 'stopped');
  assert.equal(results[0].state, 'stopped');
  assert.deepEqual(results[0].snapshotIds, ['snap-123']);

  const ops = cloud.order.map((e) => e.op);
  assert.deepEqual(ops, [
    'describeInstances',
    'snapshotInstanceVolumes',
    'stopInstances',
    'describeInstances',
  ]);
});

test('DRY_RUN false: snapshot melempar error -> gagal_snapshot dan stopInstances tidak dipanggil', async () => {
  const devInstance = {
    instanceId: 'i-dev-snap-err',
    state: 'running',
    tags: { project: 'demo/app-dev', idle: 'true', env: 'dev' },
  };
  const cloud = makeFakeCloud({
    instances: [devInstance],
    snapshotError: new Error('volume busy'),
  });

  const results = await runResponse({ cloud, incident: INCIDENT, dryRun: false });
  assert.equal(results.length, 1);
  assert.equal(results[0].action, 'gagal_snapshot');
  assert.match(results[0].error, /volume busy/);
  assert.equal(cloud.counts.stopCalls, 0);
});

test('DRY_RUN false: snapshot mengembalikan array kosong -> gagal_snapshot dan stopInstances tidak dipanggil', async () => {
  const devInstance = {
    instanceId: 'i-dev-snap-empty',
    state: 'running',
    tags: { project: 'demo/app-dev', idle: 'true', env: 'dev' },
  };
  const cloud = makeFakeCloud({
    instances: [devInstance],
    snapshotResult: [],
  });

  const results = await runResponse({ cloud, incident: INCIDENT, dryRun: false });
  assert.equal(results.length, 1);
  assert.equal(results[0].action, 'gagal_snapshot');
  assert.ok(results[0].error);
  assert.equal(cloud.counts.stopCalls, 0);
});

test('DRY_RUN false: stopInstances melempar error -> gagal_stop dengan error di hasil', async () => {
  const devInstance = {
    instanceId: 'i-dev-stop-err',
    state: 'running',
    tags: { project: 'demo/app-dev', idle: 'true', env: 'dev' },
  };
  const cloud = makeFakeCloud({
    instances: [devInstance],
    snapshotResult: ['snap-999'],
    stopError: new Error('api unavailable'),
  });

  const results = await runResponse({ cloud, incident: INCIDENT, dryRun: false });
  assert.equal(results.length, 1);
  assert.equal(results[0].action, 'gagal_stop');
  assert.match(results[0].error, /api unavailable/);
  assert.deepEqual(results[0].snapshotIds, ['snap-999']);
  assert.equal(cloud.counts.stopCalls, 1);
});

test('DRY_RUN false: stop berhasil tetapi verifikasi state masih running -> gagal_verifikasi', async () => {
  const devInstance = {
    instanceId: 'i-dev-stuck',
    state: 'running',
    tags: { project: 'demo/app-dev', idle: 'true', env: 'dev' },
  };
  const cloud = makeFakeCloud({
    instances: [devInstance],
    afterStopStates: { 'i-dev-stuck': 'running' },
    snapshotResult: ['snap-555'],
  });

  const results = await runResponse({ cloud, incident: INCIDENT, dryRun: false });
  assert.equal(results.length, 1);
  assert.equal(results[0].action, 'gagal_verifikasi');
  assert.equal(results[0].state, 'running');
  assert.ok(results[0].error);
  assert.equal(cloud.counts.stopCalls, 1);
});

test('instance dengan tag project proyek lain tidak disentuh sama sekali', async () => {
  const cloud = makeFakeCloud({
    instances: [
      { instanceId: 'i-other', state: 'running', tags: { project: 'demo/lain', idle: 'true', env: 'dev' } },
    ],
  });

  const results = await runResponse({ cloud, incident: INCIDENT, dryRun: false });
  assert.deepEqual(results, []);
  assert.equal(cloud.counts.snapshotCalls, 0);
  assert.equal(cloud.counts.stopCalls, 0);
});

test('opsi instanceIds memfilter hanya instance yang diminta', async () => {
  const cloud = makeFakeCloud({
    instances: [
      { instanceId: 'i-target', state: 'running', tags: { project: 'demo/app-dev', idle: 'true', env: 'dev' } },
      { instanceId: 'i-skip', state: 'running', tags: { project: 'demo/app-dev', idle: 'true', env: 'dev' } },
    ],
    afterStopStates: { 'i-target': 'stopped' },
    snapshotResult: ['snap-target'],
  });

  const results = await runResponse({
    cloud,
    incident: INCIDENT,
    dryRun: false,
    instanceIds: ['i-target'],
  });
  assert.equal(results.length, 1);
  assert.equal(results[0].instanceId, 'i-target');
  assert.equal(results[0].action, 'stopped');
  assert.equal(cloud.counts.snapshotCalls, 1);
  assert.equal(cloud.counts.stopCalls, 1);
});

test('opsi allowProd true mengizinkan stop instance env=prod, default tetap butuh_izin', async () => {
  const prodInstance = {
    instanceId: 'i-prod-ok',
    state: 'running',
    tags: { project: 'demo/app-dev', idle: 'true', env: 'prod' },
  };
  const cloudDefault = makeFakeCloud({ instances: [prodInstance] });
  const rDefault = await runResponse({ cloud: cloudDefault, incident: INCIDENT, dryRun: false });
  assert.equal(rDefault[0].action, 'butuh_izin');
  assert.equal(cloudDefault.counts.stopCalls, 0);

  const cloudAllowed = makeFakeCloud({
    instances: [prodInstance],
    afterStopStates: { 'i-prod-ok': 'stopped' },
    snapshotResult: ['snap-prod'],
  });
  const rAllowed = await runResponse({
    cloud: cloudAllowed,
    incident: INCIDENT,
    dryRun: false,
    instanceIds: ['i-prod-ok'],
    allowProd: true,
  });
  assert.equal(rAllowed[0].action, 'stopped');
  assert.equal(cloudAllowed.counts.snapshotCalls, 1);
  assert.equal(cloudAllowed.counts.stopCalls, 1);
});
