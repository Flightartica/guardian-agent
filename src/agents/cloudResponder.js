'use strict';

async function findIdleInstances(cloud, projectRepoFullName) {
  const instances = await cloud.describeInstances([
    { Name: 'tag:project', Values: [projectRepoFullName] },
    { Name: 'instance-state-name', Values: ['running'] },
  ]);
  return instances.filter(
    (inst) =>
      inst.state === 'running' &&
      inst.tags?.project === projectRepoFullName &&
      inst.tags?.idle === 'true'
  );
}

function planResponse(instance) {
  return instance.tags?.env === 'prod' ? 'butuh_izin' : 'stop_idle';
}

function buildSnapshotDescription(incident) {
  return incident?.id != null
    ? `guardian snapshot sebelum stop insiden #${incident.id}`
    : 'guardian snapshot sebelum stop';
}

async function runResponse({ cloud, incident, dryRun = true, onLog = () => {} }) {
  const projectRepoFullName = incident?.repo_full_name ?? incident?.repo;
  if (!projectRepoFullName) {
    throw new Error('incident harus memuat repo_full_name atau repo');
  }

  const idleInstances = await findIdleInstances(cloud, projectRepoFullName);
  const description = buildSnapshotDescription(incident);
  const results = [];

  for (const instance of idleInstances) {
    const { instanceId, state } = instance;
    const plan = planResponse(instance);

    let result;
    if (plan === 'butuh_izin') {
      result = { instanceId, action: 'butuh_izin', state };
    } else if (dryRun) {
      result = { instanceId, action: 'dry_run', state };
    } else {
      let snapshotIds;
      let snapshotError = null;
      try {
        snapshotIds = await cloud.snapshotInstanceVolumes(instanceId, description);
        if (!Array.isArray(snapshotIds) || snapshotIds.length === 0) {
          snapshotError = 'Snapshot volume tidak menghasilkan SnapshotId';
        }
      } catch (err) {
        snapshotError = err.message;
      }

      if (snapshotError) {
        result = {
          instanceId,
          action: 'gagal_snapshot',
          state,
          error: snapshotError,
        };
      } else {
        let stopError = null;
        try {
          await cloud.stopInstances([instanceId]);
        } catch (err) {
          stopError = err.message;
        }

        if (stopError) {
          result = {
            instanceId,
            action: 'gagal_stop',
            state,
            snapshotIds,
            error: stopError,
          };
        } else {
          let verifiedState = null;
          let verifyError = null;
          try {
            const after = await cloud.describeInstances([
              { Name: 'instance-id', Values: [instanceId] },
            ]);
            const found = after.find((i) => i.instanceId === instanceId);
            verifiedState = found?.state ?? null;
          } catch (err) {
            verifyError = err.message;
          }

          if (!verifyError && (verifiedState === 'stopped' || verifiedState === 'stopping')) {
            result = {
              instanceId,
              action: 'stopped',
              state: verifiedState,
              snapshotIds,
            };
          } else {
            result = {
              instanceId,
              action: 'gagal_verifikasi',
              state: verifiedState,
              snapshotIds,
              error:
                verifyError ??
                `State setelah stop tidak sesuai: ${verifiedState ?? 'tidak ditemukan'}`,
            };
          }
        }
      }
    }

    onLog({
      instanceId: result.instanceId,
      action: result.action,
      state: result.state,
    });
    results.push(result);
  }

  return results;
}

module.exports = {
  findIdleInstances,
  planResponse,
  runResponse,
};
