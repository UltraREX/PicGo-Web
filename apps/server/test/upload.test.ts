import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { ImageUploader } from '../src/adapters/picgo.js';
import { buildApp } from '../src/app.js';
import { readConfig, type UploadConfig } from '../src/config.js';
import { openDatabase } from '../src/database/index.js';
import { SerialQueue } from '../src/services/serial-queue.js';

const apiToken = 'upload-test-token';
const auth = { authorization: `Bearer ${apiToken}` };
const boundary = 'picgo-test-boundary';
const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/v1sAAAAASUVORK5CYII=', 'base64');
const origin = 'https://image.example.test';
const credentials = {
  bucket: 'picgo-test-1250000000', appId: '1250000000', area: 'ap-shanghai', path: 'originals/',
  secretId: 'example-secret-id', secretKey: 'example-secret-key', customUrl: origin,
};

type App = Awaited<ReturnType<typeof buildApp>>;

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

async function fixture(context: TestContext, options: {
  upload?: Partial<UploadConfig>;
  uploader?: ImageUploader['upload'];
  queue?: SerialQueue;
} = {}) {
  const root = await mkdtemp(join(tmpdir(), 'picgo-upload-test-'));
  const config = readConfig({ DATA_DIR: root, UPLOAD_TEMP_DIR: join(root, 'spool'), API_TOKEN: apiToken });
  Object.assign(config.upload, options.upload);
  let app: App | undefined;
  context.after(async () => {
    await app?.close();
    await rm(root, { recursive: true, force: true });
  });
  const calls: string[] = [];
  app = await buildApp({
    config,
    queue: options.queue,
    uploader: {
      async upload(storage, input) {
        calls.push(input.fileName);
        assert.deepEqual(await readFile(input.filePath), image);
        assert.equal(input.mimeType, 'image/png');
        if (options.uploader) return options.uploader(storage, input);
        return { url: `${origin}/view/${input.fileName}`, bucket: storage.bucket, objectKey: `${storage.path}${input.fileName}` };
      },
      async test() {},
    },
  });

  const saved = await app.inject({ method: 'PUT', url: '/api/storage', headers: auth, payload: credentials });
  assert.equal(saved.statusCode, 200, saved.body);

  async function assertSpoolEmpty() {
    const pending = await readdir(config.upload.directory).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
      return [];
    });
    assert.deepEqual(pending, []);
  }
  return { app, config, calls, assertSpoolEmpty };
}

function multipartPayload(files: readonly [string, Buffer][], complete: boolean) {
  const parts = files.flatMap(([name, contents]) => [
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="${name}"\r\nContent-Type: application/octet-stream\r\n\r\n`),
    contents,
    Buffer.from('\r\n'),
  ]);
  return Buffer.concat(complete ? [...parts, Buffer.from(`--${boundary}--\r\n`)] : parts);
}

function sendFiles(app: App, files: readonly [string, Buffer][], headers: Record<string, string> = auth, complete = true) {
  return app.inject({
    method: 'POST', url: '/api/upload', headers: { 'content-type': `multipart/form-data; boundary=${boundary}`, ...headers },
    payload: multipartPayload(files, complete),
  });
}

test('persists valid uploads in a mixed batch and serves searchable history', async (context) => {
  const { app, calls, assertSpoolEmpty } = await fixture(context);
  const denied = await sendFiles(app, [['private.png', image]], {});
  assert.equal(denied.statusCode, 401, denied.body);

  const batch = await sendFiles(app, [['not-a-picture.png', Buffer.from('not a photo')], ['screen-shot.png', image]]);
  assert.equal(batch.statusCode, 200, batch.body);
  const { success, data: [invalid, uploaded] } = batch.json();
  assert.equal(success, false);
  assert.equal(invalid.success, false);
  assert.equal(invalid.originalName, 'not-a-picture.png');
  assert.equal(uploaded.success, true);
  assert.equal(uploaded.size, image.length);
  assert.match(uploaded.fileName, /^[0-9a-f-]{36}\.png$/);
  assert.equal(uploaded.url, `${origin}/view/${uploaded.fileName}`);
  assert.ok(uploaded.markdown.includes(uploaded.url));
  assert.ok(uploaded.html.includes(uploaded.url));
  assert.equal(calls.length, 1);

  const history = await app.inject({ url: '/api/images?q=SCREEN', headers: auth });
  assert.equal(history.statusCode, 200, history.body);
  const records = history.json().data;
  assert.equal(records.length, 1);
  const [record] = records;
  assert.equal(record.originalName, 'screen-shot.png');
  assert.equal(record.objectKey, `originals/${uploaded.fileName}`);
  assert.equal(record.bucket, credentials.bucket);
  assert.equal(record.sha256, createHash('sha256').update(image).digest('hex'));
  assert.deepEqual([record.width, record.height], [1, 1]);
  assert.equal((await app.inject({ url: '/api/images', headers: {} })).statusCode, 401);
  assert.deepEqual((await app.inject({ url: `/api/images/${record.id}`, headers: auth })).json().data, record);
  assert.deepEqual((await app.inject({ url: '/api/images?q=unknown', headers: auth })).json().data, []);
  await assertSpoolEmpty();
});

test('rejects oversized and over-count requests before uploading, allowing the exact byte boundary', async (context) => {
  const { app, calls, assertSpoolEmpty } = await fixture(context, { upload: { maxFileBytes: image.length, maxFiles: 1 } });
  const tooMany = await sendFiles(app, [['one.png', image], ['two.png', image]]);
  assert.equal(tooMany.statusCode, 413, tooMany.body);
  const tooLarge = await sendFiles(app, [['oversized.png', Buffer.concat([image, Buffer.from('x')])]]);
  assert.equal(tooLarge.statusCode, 413, tooLarge.body);
  assert.equal(calls.length, 0);
  await assertSpoolEmpty();

  const allowed = await sendFiles(app, [['same-size.png', image]]);
  assert.equal(allowed.statusCode, 200, allowed.body);
  assert.equal(allowed.json().success, true);
  await assertSpoolEmpty();
});

test('rejects a truncated multipart batch before any object is written', { timeout: 5000 }, async (context) => {
  const { app, calls, assertSpoolEmpty } = await fixture(context);
  const response = await sendFiles(app, [['complete-part.png', image], ['unfinished-part.png', image]], auth, false);
  assert.equal(response.statusCode, 400, response.body);
  assert.equal(calls.length, 0);
  await assertSpoolEmpty();
});

test('serves a streamed multipart upload and removes an interrupted batch over HTTP', {
  skip: process.env.PICGO_TEST_HTTP !== '1' && 'Set PICGO_TEST_HTTP=1 to run the loopback HTTP check',
  timeout: 5000,
}, async (context) => {
  const { app, config, calls, assertSpoolEmpty } = await fixture(context);
  const address = await app.listen({ host: '127.0.0.1', port: 0 });
  const uploadUrl = new URL('/api/upload', address);
  const form = new FormData();
  form.append('files', new Blob([image], { type: 'image/png' }), 'browser.png');
  const uploaded = await fetch(uploadUrl, { method: 'POST', headers: auth, body: form });
  assert.equal(uploaded.status, 200);
  assert.equal((await uploaded.json() as { success: boolean }).success, true);

  const disconnected = httpRequest(uploadUrl, { method: 'POST', headers: {
    ...auth, 'content-type': `multipart/form-data; boundary=${boundary}`, 'content-length': 4096,
  } });
  disconnected.on('error', () => {});
  try {
    disconnected.write(multipartPayload([['interrupted.png', image]], false));
    let started = false;
    for (let attempt = 0; attempt < 50; attempt += 1) {
      if ((await readdir(config.upload.directory)).length) {
        started = true;
        break;
      }
      await delay(20);
    }
    assert.ok(started, 'request reached the temporary staging directory');
  } finally {
    disconnected.destroy();
  }
  for (let attempt = 0; attempt < 50 && (await readdir(config.upload.directory)).length; attempt += 1) {
    await delay(20);
  }
  await assertSpoolEmpty();
  assert.equal(calls.length, 1);
});

test('releases temporary files for full and timed-out queued batches', async (context) => {
  for (const [capacity, errorCode] of [[0, 'QUEUE_FULL'], [1, 'QUEUE_TIMEOUT']] as const) {
    const queue = new SerialQueue(capacity, 30);
    const { app, calls, assertSpoolEmpty } = await fixture(context, { queue });
    const blocked = deferred();
    const running = queue.run(() => blocked.promise);
    try {
      const response = await sendFiles(app, [['pending.png', image]]);
      assert.equal(response.statusCode, 429, response.body);
      assert.equal(response.json().error.code, errorCode);
      await assertSpoolEmpty();
      assert.equal(calls.length, 0);
    } finally {
      blocked.resolve();
      await running;
    }
  }
});

test('shares the temporary-byte budget across overlapping requests', async (context) => {
  const called = deferred();
  const release = deferred();
  const { app, calls, assertSpoolEmpty } = await fixture(context, {
    upload: { maxFileBytes: image.length, maxTempBytes: image.length },
    async uploader(storage, input) {
      called.resolve();
      await release.promise;
      return { url: `${origin}/${input.fileName}`, bucket: storage.bucket, objectKey: `${storage.path}${input.fileName}` };
    },
  });
  const first = sendFiles(app, [['one.png', image]]);
  try {
    await Promise.race([called.promise, first.then((result) => assert.fail(result.body))]);
    const overloaded = await sendFiles(app, [['two.png', image]]);
    assert.equal(overloaded.statusCode, 429, overloaded.body);
    assert.equal(calls.length, 1);
  } finally {
    release.resolve();
    const response = await first;
    assert.equal(response.statusCode, 200, response.body);
  }
  await assertSpoolEmpty();
});

test('an aborted queued job does not run or occupy queue capacity', async () => {
  const queue = new SerialQueue(1);
  const blocked = deferred();
  const running = queue.run(() => blocked.promise);
  const controller = new AbortController();
  const cancelled = queue.run(async () => assert.fail('cancelled job started'), controller.signal);
  controller.abort();

  try {
    await assert.rejects(cancelled, { name: 'AbortError' });
    const accepted = queue.run(async () => 'next');
    blocked.resolve();
    assert.equal(await accepted, 'next');
  } finally {
    blocked.resolve();
    await running;
  }
});

test('reports a file-level reconciliation error when COS writes but SQLite cannot record it', async (context) => {
  const { app, config, calls, assertSpoolEmpty } = await fixture(context);
  const database = openDatabase(config.dataDir);
  try {
    database.exec(`CREATE TRIGGER test_insert_failure BEFORE INSERT ON images
      BEGIN SELECT RAISE(FAIL, 'private storage failure'); END;`);
  } finally {
    database.close();
  }
  const response = await sendFiles(app, [['will-not-be-recorded.png', image]]);
  assert.equal(response.statusCode, 200, response.body);
  const body = response.json();
  assert.equal(body.success, false);
  assert.equal(body.data[0].success, false);
  assert.equal(body.data[0].code, 'HISTORY_WRITE_FAILED');
  assert.equal(typeof body.data[0].requestId, 'string');
  assert.ok(!response.body.includes('private storage failure'));
  assert.equal(calls.length, 1);
  assert.deepEqual((await app.inject({ url: '/api/images', headers: auth })).json().data, []);
  await assertSpoolEmpty();
});
