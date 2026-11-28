import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import * as sqlite from 'node:sqlite';
import { readConfig } from '../apps/server/dist/config.js';
import { openDatabase } from '../apps/server/dist/database/index.js';
import { initializeAdministrator } from '../apps/server/dist/services/administrator.js';

if (typeof sqlite.backup !== 'function') {
  throw new Error('恢复验证需要 Node.js 22.16 或更新的 22.x 版本。');
}

const origin = 'https://picgo.example.invalid';
const apiToken = 'recovery-fixture-api-token-not-for-deployment';
const sessionSecret = 'recovery-fixture-session-secret-not-for-deployment';
const administrator = { username: 'recovery-admin', password: 'disposable-recovery-password' };
const storage = {
  bucket: 'picgo-recovery-1250000000',
  appId: '1250000000',
  area: 'ap-shanghai',
  path: 'recovery/',
  customUrl: 'https://images.example.invalid',
  secretId: 'recovery-fixture-id',
  secretKey: 'recovery-fixture-key',
};
const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/v1sAAAAASUVORK5CYII=', 'base64');
const bearer = { authorization: `Bearer ${apiToken}` };
const boundary = 'picgo-recovery-fixture';

function fixtureConfig(dataDir) {
  return readConfig({
    NODE_ENV: 'production',
    DATA_DIR: dataDir,
    UPLOAD_TEMP_DIR: join(dataDir, 'spool'),
    WEB_DIST_DIR: join(dataDir, 'web'),
    APP_ORIGIN: origin,
    API_TOKEN: apiToken,
    SESSION_SECRET: sessionSecret,
  });
}

const uploader = {
  async test(config) {
    assert.deepEqual(config, { ...storage, version: 'v5' });
  },
  async upload(config, input) {
    assert.deepEqual(config, { ...storage, version: 'v5' });
    assert.equal(input.mimeType, 'image/png');
    assert.deepEqual(await readFile(input.filePath), image);
    const objectKey = `${config.path}${input.fileName}`;
    return { url: `${config.customUrl}/${objectKey}`, bucket: config.bucket, objectKey };
  },
};

async function call(app, options) {
  const response = await app.inject(options);
  assert.equal(response.statusCode, 200, `${options.method ?? 'GET'} ${options.url}: ${response.body}`);
  const result = response.json();
  assert.equal(result.success, true, `${options.method ?? 'GET'} ${options.url}: ${response.body}`);
  return result.data;
}

async function login(app) {
  const response = await app.inject({ method: 'POST', url: '/api/auth/login', headers: { origin }, payload: administrator });
  assert.equal(response.statusCode, 200, response.body);
  assert.deepEqual(response.json(), { success: true });
  const session = response.headers['set-cookie'];
  assert.equal(typeof session, 'string');
  return session.split(';', 1)[0];
}

async function uploadImage(app, filename, headers) {
  const data = await call(app, {
    method: 'POST',
    url: '/api/upload',
    headers: { ...headers, 'content-type': `multipart/form-data; boundary=${boundary}` },
    payload: Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="${filename}"\r\nContent-Type: image/png\r\n\r\n`),
      image,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]),
  });
  assert.equal(data.length, 1);
  assert.equal(data[0].success, true);
  assert.equal(data[0].size, image.length);
  return data[0];
}

function databasePath(config) {
  return join(config.dataDir, 'database', 'picgo-web.db');
}

const directory = await mkdtemp(join(tmpdir(), 'picgo-web-recovery-'));
try {
  // PicGo-Core imports dotenv during module loading. Keep that read inside this fixture too.
  const emptyEnvironment = join(directory, 'empty.env');
  await writeFile(emptyEnvironment, '', { mode: 0o600 });
  process.env.DOTENV_CONFIG_PATH = emptyEnvironment;
  const { buildApp } = await import('../apps/server/dist/app.js');

  const source = fixtureConfig(join(directory, 'source'));
  const restored = fixtureConfig(join(directory, 'restored'));
  const backupDirectory = join(directory, 'backup');
  await mkdir(backupDirectory, { mode: 0o700 });
  const databaseBackup = join(backupDirectory, 'picgo-web.db');
  const storageBackup = join(backupDirectory, 'config.json');

  const initialDatabase = openDatabase(source.dataDir);
  try {
    assert.equal(await initializeAdministrator(initialDatabase, administrator.username, administrator.password), true);
  } finally {
    initialDatabase.close();
  }

  let storageStatus;
  let savedRecord;
  let savedSettings;
  let beforeCookie;
  const sourceApp = await buildApp({ config: source, uploader });
  try {
    beforeCookie = await login(sourceApp);
    const headers = { cookie: beforeCookie, origin };
    storageStatus = await call(sourceApp, { method: 'PUT', url: '/api/storage', headers, payload: storage });
    assert.equal(storageStatus.configured, true);
    assert.equal(storageStatus.hasSecretId, true);
    assert.equal(storageStatus.hasSecretKey, true);
    savedSettings = await call(sourceApp, { method: 'PUT', url: '/api/settings', headers, payload: { linkFormat: 'markdown' } });
    assert.deepEqual(savedSettings, { linkFormat: 'markdown' });
    const uploaded = await uploadImage(sourceApp, 'before-backup.png', bearer);
    savedRecord = await call(sourceApp, { url: `/api/images/${uploaded.id}`, headers });
    assert.equal(savedRecord.originalName, 'before-backup.png');
    assert.equal(savedRecord.objectKey, `${storage.path}${uploaded.fileName}`);

    const liveDatabase = new sqlite.DatabaseSync(databasePath(source), { readOnly: true });
    try {
      assert.equal(liveDatabase.prepare('PRAGMA journal_mode').get()?.journal_mode, 'wal');
      assert.ok((await stat(`${databasePath(source)}-wal`)).size > 0, 'The fixture must contain WAL pages');
      assert.ok(await sqlite.backup(liveDatabase, databaseBackup) > 0);
      await copyFile(source.picgoConfigPath, storageBackup);
    } finally {
      liveDatabase.close();
    }

    // A later source write must not affect the point-in-time snapshot.
    const currentSettings = await call(sourceApp, { method: 'PUT', url: '/api/settings', headers, payload: { linkFormat: 'html' } });
    assert.deepEqual(currentSettings, { linkFormat: 'html' });
  } finally {
    await sourceApp.close();
  }

  await mkdir(dirname(databasePath(restored)), { recursive: true, mode: 0o700 });
  await mkdir(dirname(restored.picgoConfigPath), { recursive: true, mode: 0o700 });
  await copyFile(databaseBackup, databasePath(restored));
  await copyFile(storageBackup, restored.picgoConfigPath);

  const restoredDatabase = new sqlite.DatabaseSync(databasePath(restored), { readOnly: true });
  try {
    assert.equal(restoredDatabase.prepare('PRAGMA quick_check').get()?.quick_check, 'ok');
  } finally {
    restoredDatabase.close();
  }

  const restoredApp = await buildApp({ config: restored, uploader });
  try {
    await call(restoredApp, { url: '/api/auth/session', headers: { cookie: beforeCookie } });
    const cookie = await login(restoredApp);
    const headers = { cookie, origin };
    assert.deepEqual(await call(restoredApp, { url: '/api/storage', headers }), storageStatus);
    await call(restoredApp, { method: 'POST', url: '/api/storage/test', headers });
    assert.deepEqual(await call(restoredApp, { url: '/api/settings', headers }), savedSettings);
    assert.deepEqual(await call(restoredApp, { url: '/api/images?q=before-backup', headers: bearer }), [savedRecord]);
    assert.deepEqual(await call(restoredApp, { url: `/api/images/${savedRecord.id}`, headers }), savedRecord);

    const uploaded = await uploadImage(restoredApp, 'after-restore.png', bearer);
    const latest = await call(restoredApp, { url: `/api/images/${uploaded.id}`, headers });
    assert.equal(latest.originalName, 'after-restore.png');
    assert.equal(latest.url, uploaded.url);
    const history = await call(restoredApp, { url: '/api/images', headers });
    assert.deepEqual(new Set(history.map(({ id }) => id)), new Set([savedRecord.id, uploaded.id]));
    console.log('备份恢复验证通过，管理员登录、原有会话、图床配置、历史和默认链接格式均可恢复，恢复实例可上传新图片。');
  } finally {
    await restoredApp.close();
  }
} finally {
  await rm(directory, { recursive: true, force: true });
}
