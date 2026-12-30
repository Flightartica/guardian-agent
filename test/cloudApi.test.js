'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  IAMClient,
  CreateUserCommand,
  CreateAccessKeyCommand,
} = require('@aws-sdk/client-iam');
const { createCloudApi } = require('../src/adapters/cloudApi');

test('menolak endpoint AWS sungguhan', () => {
  assert.throws(
    () => createCloudApi({ endpoint: 'https://iam.amazonaws.com' }),
    /ditolak/
  );
});

test('menerima endpoint localhost', () => {
  const api = createCloudApi({ endpoint: 'http://127.0.0.1:5000/' });
  assert.equal(api.endpoint, 'http://127.0.0.1:5000');
});

async function motoRunning() {
  try {
    await fetch('http://127.0.0.1:5000/moto-api/');
    return true;
  } catch {
    return false;
  }
}

test('access key bocor dinonaktifkan di Moto', async (t) => {
  if (!(await motoRunning())) {
    return t.skip('moto_server tidak berjalan di 127.0.0.1:5000');
  }

  const config = {
    region: 'us-east-1',
    endpoint: 'http://127.0.0.1:5000',
    credentials: { accessKeyId: 'testing', secretAccessKey: 'testing' },
  };
  const seed = new IAMClient(config);
  const userName = `uji-${Date.now()}`;
  await seed.send(new CreateUserCommand({ UserName: userName }));
  const key = await seed.send(new CreateAccessKeyCommand({ UserName: userName }));
  const keyId = key.AccessKey.AccessKeyId;

  const api = createCloudApi();
  let keys = await api.listAccessKeys(userName);
  assert.equal(keys.find((k) => k.accessKeyId === keyId).status, 'Active');

  await api.deactivateAccessKey(userName, keyId);

  keys = await api.listAccessKeys(userName);
  assert.equal(keys.find((k) => k.accessKeyId === keyId).status, 'Inactive');
});