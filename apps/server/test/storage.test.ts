import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import { registerStorageRoutes } from '../src/routes/storage.js';
import { SerialQueue } from '../src/services/serial-queue.js';
import { StorageConfigStore, type CosConfig } from '../src/services/storage.js';

const headers = { authorization: 'Bearer fixture-only' };
const location = {
  bucket: 'test-picgo-1250000000',
  appId: '1250000000',
  area: 'ap-shanghai',
  path: '图片 archives/',
  customUrl: 'https://img.example.test/static',
};
const credentials = { secretId: 'fake-storage-id', secretKey: 'fake-storage-key' };
const configured: CosConfig = { ...location, ...credentials, version: 'v5' };

async function fixture(
  context: TestContext,
  testConnection: (config: CosConfig) => Promise<void> = async () => {},
  queue = new SerialQueue(),
) {
  const directory = await mkdtemp(join(tmpdir(), 'picgo-storage-test-'));
  const filePath = join(directory, 'picgo', 'config.json');
  const store = new StorageConfigStore(filePath);
  const app = Fastify({ ajv: { customOptions: { coerceTypes: false, removeAdditional: false } } });

  context.after(async () => {
    await app.close();
    await rm(directory, { recursive: true, force: true });
  });
  app.decorate('authenticate', async (request: FastifyRequest, reply: FastifyReply) => {
    if (request.headers.authorization !== headers.authorization) return reply.code(401).send();
  });
  registerStorageRoutes(app, store, queue, { test: testConnection });

  return {
    app,
    store,
    filePath,
    get: () => app.inject({ url: '/api/storage', headers }),
    put: (payload: Record<string, unknown>) => app.inject({ method: 'PUT', url: '/api/storage', headers, payload }),
    testStorage: () => app.inject({ method: 'POST', url: '/api/storage/test', headers }),
  };
}

test('protects all storage endpoints and reports an unconfigured store', async (context) => {
  const { app, get, put, testStorage, store } = await fixture(context);

  assert.equal((await app.inject('/api/storage')).statusCode, 401);
  assert.equal((await app.inject({ method: 'PUT', url: '/api/storage', payload: configured })).statusCode, 401);
  assert.equal((await app.inject({ method: 'POST', url: '/api/storage/test' })).statusCode, 401);
  const unconfigured = await get();
  assert.equal(unconfigured.statusCode, 200);
  assert.equal(unconfigured.headers['cache-control'], 'no-store');
  assert.deepEqual(unconfigured.json(), {
    success: true,
    data: {
      configured: false,
      bucket: '', appId: '', area: '', path: '', customUrl: '', version: 'v5',
      hasSecretId: false, hasSecretKey: false,
    },
  });
  const invalid = await put({ ...location, secretId: credentials.secretId });
  assert.equal(invalid.statusCode, 400);
  assert.equal(await store.read(), null);
  const testResult = await testStorage();
  assert.equal(testResult.statusCode, 409);
  assert.equal(testResult.json().error.code, 'STORAGE_NOT_CONFIGURED');
});

test('saves native configuration privately and never returns credential values', async (context) => {
  const { filePath, get, put } = await fixture(context);
  const saved = await put({ ...location, ...credentials });
  assert.equal(saved.statusCode, 200, saved.body);
  assert.deepEqual(saved.json(), {
    success: true,
    data: { ...location, configured: true, version: 'v5', hasSecretId: true, hasSecretKey: true },
  });
  assert.equal((await stat(filePath)).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(await readFile(filePath, 'utf8')), {
    picBed: { current: 'tcyun', uploader: 'tcyun', tcyun: configured },
    picgoPlugins: {},
  });

  const updated = await put({ ...location, area: 'ap-beijing', secretId: ' \t ' });
  assert.equal(updated.statusCode, 200);
  const restored = await new StorageConfigStore(filePath).read();
  assert.deepEqual(restored, { ...configured, area: 'ap-beijing' });
  const fetched = await get();
  assert.deepEqual(fetched.json(), updated.json());
  for (const response of [saved, updated, fetched]) {
    assert.ok(!response.body.includes(credentials.secretId));
    assert.ok(!response.body.includes(credentials.secretKey));
  }

  const [changedId, changedKey] = await Promise.all([
    put({ ...location, secretId: 'new-fake-id' }),
    put({ ...location, secretKey: 'new-fake-key' }),
  ]);
  assert.equal(changedId.statusCode, 200);
  assert.equal(changedKey.statusCode, 200);
  assert.deepEqual(await new StorageConfigStore(filePath).read(), {
    ...configured, secretId: 'new-fake-id', secretKey: 'new-fake-key',
  });
  assert.deepEqual(await readdir(dirname(filePath)), ['config.json']);
});

test('migrates native v5 fields without carrying over other uploaders or plugins', async (context) => {
  const { filePath, store, put } = await fixture(context);
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, JSON.stringify({
    picBed: {
      current: 'another-storage-provider',
      tcyun: { ...configured, appId: Number(location.appId), extra: 'ignore this field' },
      another: { option: 'ignore this uploader' },
    },
    picgoPlugins: { 'picgo-plugin-example': true },
    'picgo-plugin-example': { option: 'ignore this plugin configuration' },
  }), 'utf8');

  assert.deepEqual(await store.read(), configured);
  assert.equal((await put(location)).statusCode, 200);
  assert.deepEqual(JSON.parse(await readFile(filePath, 'utf8')), {
    picBed: { current: 'tcyun', uploader: 'tcyun', tcyun: configured },
    picgoPlugins: {},
  });
});

test('rejects invalid public fields while leaving the stored configuration intact', async (context) => {
  const { filePath, put } = await fixture(context);
  assert.equal((await put({ ...location, ...credentials })).statusCode, 200);
  const original = await readFile(filePath, 'utf8');

  for (const input of [
    { appId: '1250000001' },
    { area: 'invalid' },
    { area: 'ap-shanghai/redirect' },
    { path: 'photos/../' },
    { path: 'photos/%0a/' },
    { path: '图'.repeat(270) },
    { customUrl: 'http://img.example.test' },
    { customUrl: 'https://extra:user@app.example.test' },
    { customUrl: 'https://img.example.test/?token=fixture' },
    { secretKey: 'broken\ncredential' },
    { version: 'v4' },
    { picgoPlugins: { 'picgo-plugin-example': true } },
  ]) {
    assert.equal((await put({ ...location, ...input })).statusCode, 400);
    assert.equal(await readFile(filePath, 'utf8'), original);
  }
});

test('connection tests use the saved configuration and redact adapter errors', async (context) => {
  let fail = false;
  const tested: CosConfig[] = [];
  const { put, testStorage } = await fixture(context, async (config) => {
    tested.push(config);
    if (fail) throw new Error(`adapter diagnostic includes ${config.secretKey}`);
  });

  assert.equal((await put({ ...location, ...credentials })).statusCode, 200);
  const passed = await testStorage();
  assert.equal(passed.statusCode, 200);
  assert.deepEqual(passed.json(), { success: true });
  fail = true;
  const failed = await testStorage();
  assert.equal(failed.statusCode, 502);
  assert.equal(failed.json().error.code, 'STORAGE_TEST_FAILED');
  assert.ok(!failed.body.includes(credentials.secretKey));
  assert.deepEqual(tested, [configured, configured]);
});

test('configuration updates and connection tests share the upload queue', async (context) => {
  const queue = new SerialQueue(0);
  const { get, put, testStorage, store } = await fixture(context, async () => {}, queue);
  let finish!: () => void;
  const upload = queue.run(() => new Promise<void>((resolve) => { finish = resolve; }));
  try {
    const deniedUpdate = await put({ ...location, ...credentials });
    assert.equal(deniedUpdate.statusCode, 429);
    assert.equal(deniedUpdate.json().code, 'QUEUE_FULL');
    const deniedTest = await testStorage();
    assert.equal(deniedTest.statusCode, 429);
    assert.equal(deniedTest.json().code, 'QUEUE_FULL');
    assert.equal((await get()).statusCode, 200);
    assert.equal(await store.read(), null);
  } finally {
    finish();
    await upload;
  }
});
