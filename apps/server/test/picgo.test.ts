import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buffer } from 'node:stream/consumers';
import { test, type TestContext } from 'node:test';
import type { TLSSocket } from 'node:tls';
import COS from 'cos-nodejs-sdk-v5';
import { createPicgoUploader } from '../src/adapters/picgo.js';
import type { CosConfig } from '../src/services/storage.js';

const config: CosConfig = {
  secretId: 'fixture-id',
  secretKey: 'fixture-secret',
  bucket: 'picgo-1250000000',
  appId: '1250000000',
  area: 'ap-shanghai',
  path: 'images/待 发/',
  customUrl: 'https://images.example.test/public/',
  version: 'v5',
};
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aC/0AAAAASUVORK5CYII=', 'base64');

async function fixture(context: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'picgo-cos-test-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const filePath = join(directory, 'upload.tmp');
  await writeFile(filePath, png);
  return { directory, input: { filePath, fileName: 'uuid #1.png', mimeType: 'image/png' } };
}

test('uses PicGo Core and sends the original image with an exact COS key', async (context) => {
  const { input } = await fixture(context);
  const puts: COS.PutObjectParams[] = [];
  const heads: COS.HeadBucketParams[] = [];
  const uploader = createPicgoUploader((options) => {
    assert.equal(options.Protocol, 'https:');
    assert.equal(options.StrictSsl, true);
    assert.equal(options.FollowRedirect, false);
    assert.equal(options.AutoSwitchHost, false);
    assert.equal(options.Domain, undefined);
    return {
      on(_event, listener) {
        const request = { url: 'https://example.test', strictSSL: false, rejectUnauthorized: false };
        listener(request);
        assert.equal(request.strictSSL, true);
        assert.equal(request.rejectUnauthorized, true);
        assert.throws(() => listener({ url: 'http://example.test' }), /requires HTTPS/);
      },
      async putObject(params) { puts.push(params); },
      async headBucket(params) { heads.push(params); },
    };
  });

  await uploader.test(config);
  assert.deepEqual(heads, [{ Bucket: config.bucket, Region: config.area }]);
  const result = await uploader.upload(config, input);
  assert.deepEqual(result, {
    bucket: config.bucket,
    objectKey: 'images/待 发/uuid #1.png',
    url: 'https://images.example.test/public/images/%E5%BE%85%20%E5%8F%91/uuid%20%231.png',
  });
  assert.deepEqual(puts, [{
    Bucket: config.bucket,
    Region: config.area,
    Key: result.objectKey,
    Body: png,
    ContentType: 'image/png',
    ContentLength: png.length,
  }]);

  const defaultUrl = await uploader.upload({ ...config, path: 'images', customUrl: '' }, input);
  assert.equal(defaultUrl.url, 'https://picgo-1250000000.cos.ap-shanghai.myqcloud.com/images/uuid%20%231.png');
  await assert.rejects(() => uploader.upload({ ...config, path: 'images/../other' }, input), /Invalid Tencent COS upload path/);
  await assert.rejects(() => uploader.upload(config, { ...input, fileName: 'subdirectory/name.png' }), /Invalid Tencent COS upload path/);
  assert.equal(puts.length, 2);
});

test('returns stable errors without exposing COS SDK error data and recovers on retry', async (context) => {
  const { input } = await fixture(context);
  let failUpload = true;
  const uploader = createPicgoUploader(() => ({
    on() {},
    async putObject() {
      if (failUpload) throw new Error(`authorization secret ${config.secretKey}`);
    },
    async headBucket() { throw new Error(`authorization id ${config.secretId}`); },
  }));

  await assert.rejects(() => uploader.test(config), { message: 'Could not access the configured Tencent COS bucket' });
  await assert.rejects(() => uploader.upload(config, input), { message: 'Tencent COS upload failed' });
  failUpload = false;
  assert.equal((await uploader.upload(config, input)).objectKey, 'images/待 发/uuid #1.png');
});

test('uses real HTTPS with the COS SDK and rejects an untrusted certificate', {
  skip: process.env.PICGO_TEST_TLS !== '1' && 'Set PICGO_TEST_TLS=1 to run the loopback HTTPS check',
  timeout: 10_000,
}, async (context) => {
  const { directory, input } = await fixture(context);
  const certPath = join(directory, 'test-cert.pem');
  const keyPath = join(directory, 'test-key.pem');
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-sha256', '-nodes', '-days', '1',
    '-subj', '/CN=picgo.test', '-addext', 'subjectAltName=IP:127.0.0.1',
    '-out', certPath, '-keyout', keyPath,
  ], { stdio: 'pipe' });
  const [cert, key] = await Promise.all([readFile(certPath), readFile(keyPath)]);
  const received: Array<{ method?: string; url?: string; authorization?: string; tls: boolean; body: Buffer }> = [];
  const server = createServer({ key, cert }, async (request, reply) => {
    received.push({
      method: request.method,
      url: request.url,
      authorization: request.headers.authorization,
      tls: (request.socket as TLSSocket).encrypted,
      body: await buffer(request),
    });
    reply.setHeader('Connection', 'close');
    reply.end();
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  context.after(() => new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));

  const domain = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  const untrusted = createPicgoUploader((options) => new COS({ ...options, Domain: domain }));
  await assert.rejects(() => untrusted.test(config), { message: 'Could not access the configured Tencent COS bucket' });
  assert.equal(received.length, 0);

  const trusted = createPicgoUploader((options) => {
    const client = new COS({ ...options, Domain: domain });
    client.on('before-send', (request) => { request.ca = cert; });
    return client;
  });
  await trusted.test(config);
  const result = await trusted.upload(config, input);
  assert.deepEqual(received.map(({ method, url, tls }) => ({ method, url: decodeURI(url ?? ''), tls })), [
    { method: 'HEAD', url: '/', tls: true },
    { method: 'PUT', url: '/images/待 发/uuid %231.png', tls: true },
  ]);
  assert.equal(decodeURIComponent(received[1].url ?? ''), `/${result.objectKey}`);
  assert.match(received[0].authorization ?? '', /q-signature=/);
  assert.match(received[1].authorization ?? '', /q-signature=/);
  assert.deepEqual(received[1].body, png);
});
