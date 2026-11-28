import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildApp } from '../apps/server/dist/app.js';
import { readConfig } from '../apps/server/dist/config.js';

const dataDir = await mkdtemp(join(tmpdir(), 'picgo-web-smoke-'));
let app;
try {
  app = await buildApp({ config: readConfig({ DATA_DIR: dataDir }) });

  const health = await app.inject({ method: 'GET', url: '/healthz' });
  assert.equal(health.statusCode, 200);
  assert.deepEqual(health.json(), { status: 'ok' });

  const page = await app.inject({ method: 'GET', url: '/' });
  assert.equal(page.statusCode, 200);
  assert.match(page.headers['content-type'] ?? '', /^text\/html/);
  const script = page.body.match(/\bsrc="(\/assets\/[^"\s]+\.js)"/);
  assert.ok(script, '构建产物应包含可加载的前端入口脚本');

  const asset = await app.inject({ method: 'GET', url: script[1] });
  assert.equal(asset.statusCode, 200);
  assert.match(asset.headers['content-type'] ?? '', /javascript/);

  const unknownApi = await app.inject({ method: 'GET', url: '/api/missing', headers: { accept: 'text/html' } });
  assert.equal(unknownApi.statusCode, 404);
  assert.equal(unknownApi.json().error.code, 'NOT_FOUND');
  console.log('运行检查通过，SQLite 健康端点、编译后的网页和前端资源均可访问。');
} finally {
  try {
    await app?.close();
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
}
