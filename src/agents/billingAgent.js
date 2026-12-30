'use strict';

const PROVIDER = 'moto-ec2';
const DEFAULT_HOURLY_RATE = 0.5;
const DEFAULT_THRESHOLD = 1.0;
const DEFAULT_BASELINE_SAMPLES = 3;

function parseNumberEnv(env, name, fallback, { integer = false, min = 0 } = {}) {
  const raw = env[name];
  if (raw === undefined || String(raw).trim() === '') return fallback;
  const n = Number(raw);
  const valid = integer ? Number.isInteger(n) : Number.isFinite(n);
  if (!valid || n < min) {
    const kind = integer ? 'bilangan bulat' : 'angka';
    throw new Error(`${name} harus ${kind} >= ${min}, bukan "${raw}"`);
  }
  return n;
}

function loadBillingConfig(env = process.env) {
  return {
    hourlyRate: parseNumberEnv(env, 'BILLING_HOURLY_RATE', DEFAULT_HOURLY_RATE, { min: 0 }),
    threshold: parseNumberEnv(env, 'BILLING_THRESHOLD', DEFAULT_THRESHOLD, { min: 0 }),
    baselineSamples: parseNumberEnv(env, 'BILLING_BASELINE_SAMPLES', DEFAULT_BASELINE_SAMPLES, {
      integer: true,
      min: 1,
    }),
  };
}

function average(values) {
  return values.reduce((sum, v) => sum + v, 0) / values.length;
}

async function estimateCost(cloud, projectRepoFullName, hourlyRate = DEFAULT_HOURLY_RATE) {
  const instances = await cloud.describeInstances([
    { Name: 'tag:project', Values: [projectRepoFullName] },
    { Name: 'instance-state-name', Values: ['running'] },
  ]);
  const matched = instances.filter(
    (inst) => inst.state === 'running' && inst.tags?.project === projectRepoFullName
  );
  const instanceCount = matched.length;
  return {
    instanceCount,
    costValue: instanceCount * hourlyRate,
  };
}

function buildProjectState(snapshots, lastAlertSnapshotId, { baselineSamples, threshold }) {
  const baselineValues = snapshots.slice(0, baselineSamples).map((s) => s.cost_value);
  const baseline = baselineValues.length === baselineSamples ? average(baselineValues) : null;
  const limit = baseline !== null ? baseline + threshold : null;
  const postBaseline = snapshots.slice(baselineSamples);

  let consecutiveHigh = 0;
  let lastNormalSnapshotId = null;

  if (limit !== null) {
    for (let i = postBaseline.length - 1; i >= 0; i--) {
      if (postBaseline[i].cost_value > limit) {
        consecutiveHigh++;
      } else {
        break;
      }
    }
    for (const s of postBaseline) {
      if (s.cost_value <= limit) {
        lastNormalSnapshotId = s.id;
      }
    }
  }

  const alerted =
    lastAlertSnapshotId !== null &&
    (lastNormalSnapshotId === null || lastAlertSnapshotId > lastNormalSnapshotId);

  return {
    baselineSamples,
    threshold,
    baselineValues,
    baseline,
    limit,
    consecutiveHigh,
    alerted,
  };
}

function evaluateProject(state, costValue) {
  const baselineSamples = state.baselineSamples ?? DEFAULT_BASELINE_SAMPLES;
  const threshold = state.threshold ?? DEFAULT_THRESHOLD;
  const prevBaselineValues = Array.isArray(state.baselineValues) ? state.baselineValues : [];
  const prevConsecutiveHigh = state.consecutiveHigh ?? 0;
  const prevAlerted = Boolean(state.alerted);

  if (prevBaselineValues.length < baselineSamples) {
    const baselineValues = [...prevBaselineValues, costValue];
    const complete = baselineValues.length === baselineSamples;
    const baseline = complete ? average(baselineValues) : null;
    const limit = baseline !== null ? baseline + threshold : null;
    return {
      decision: complete ? 'normal' : 'collecting',
      nextState: {
        baselineSamples,
        threshold,
        baselineValues,
        baseline,
        limit,
        consecutiveHigh: 0,
        alerted: false,
      },
    };
  }

  const baselineValues = prevBaselineValues.slice(0, baselineSamples);
  const baseline = average(baselineValues);
  const limit = baseline + threshold;

  let consecutiveHigh = 0;
  let alerted = false;
  let decision = 'normal';

  if (costValue > limit) {
    consecutiveHigh = prevConsecutiveHigh + 1;
    if (consecutiveHigh >= 2 && !prevAlerted) {
      decision = 'alert';
      alerted = true;
    } else {
      alerted = prevAlerted;
    }
  }

  return {
    decision,
    nextState: {
      baselineSamples,
      threshold,
      baselineValues,
      baseline,
      limit,
      consecutiveHigh,
      alerted,
    },
  };
}

async function runOnce({
  cloud,
  repo,
  sendMessage,
  config = loadBillingConfig(),
  now = Date.now(),
  onLog = () => {},
}) {
  const cfg = {
    hourlyRate: config.hourlyRate ?? DEFAULT_HOURLY_RATE,
    threshold: config.threshold ?? DEFAULT_THRESHOLD,
    baselineSamples: config.baselineSamples ?? DEFAULT_BASELINE_SAMPLES,
  };

  const results = [];
  for (const project of repo.projects()) {
    // a. Ambil estimasi biaya dari cloud adapter.
    const { instanceCount, costValue } = await estimateCost(
      cloud,
      project.repo_full_name,
      cfg.hourlyRate
    );

    // b. Baca state dari DB sebelum menyimpan snapshot baru.
    const snapshots = repo.billingSnapshots(project.id);
    const lastAlertSnapshotId = repo.latestBillingAlert(project.id);
    const state = buildProjectState(snapshots, lastAlertSnapshotId, cfg);

    // c. Evaluasi snapshot saat ini (costValue).
    const { decision, nextState } = evaluateProject(state, costValue);

    // d. Simpan snapshot baru ke billing_snapshots.
    const saved = repo.addBillingSnapshot({
      projectId: project.id,
      provider: PROVIDER,
      costValue,
      capturedAt: now,
    });

    // e. Kirim ALERT dengan payload.snapshotId = saved.id bila keputusan 'alert'.
    if (decision === 'alert') {
      await sendMessage({
        incidentId: null,
        from: 'billing',
        to: 'coordinator',
        performative: 'ALERT',
        payload: {
          kind: 'billing',
          projectId: project.id,
          repo: project.repo_full_name,
          provider: PROVIDER,
          snapshotId: saved.id,
          instanceCount,
          costValue,
          baseline: nextState.baseline,
          threshold: cfg.threshold,
          hourlyRate: cfg.hourlyRate,
          capturedAt: now,
        },
        at: now,
      });
    }

    onLog({
      project: project.repo_full_name,
      instanceCount,
      costValue,
      decision,
    });

    results.push({
      projectId: project.id,
      repo: project.repo_full_name,
      snapshotId: saved.id,
      instanceCount,
      costValue,
      baseline: nextState.baseline,
      decision,
    });
  }

  return results;
}

module.exports = {
  PROVIDER,
  DEFAULT_HOURLY_RATE,
  DEFAULT_THRESHOLD,
  DEFAULT_BASELINE_SAMPLES,
  loadBillingConfig,
  estimateCost,
  buildProjectState,
  evaluateProject,
  runOnce,
};
