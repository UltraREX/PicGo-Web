import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { buildApp } from '../src/app.js';
import { readConfig } from '../src/config.js';
import { initializeAdministrator } from '../src/services/administrator.js';

const origin = 'https://picgo.example.test';
const token = 'a'.repeat(64);
const bearer = { authorization: `Bearer ${token}` };
const url = '/api/settings';

async function fixture(context: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'picgo-settings-test-'));
  const config = readConfig({
    NODE_ENV: 'production',
    APP_ORIGIN: origin,
    API_TOKEN: token,
    SESSION_SECRET: 'b'.repeat(64),
    DATA_DIR: join(directory, 'data'),
    WEB_DIST_DIR: join(directory, 'web'),
  });
  const apps: Awaited<ReturnType<typeof buildApp>>[] = [];
  context.after(async () => {
    for (const app of apps) await app.close();
    await rm(directory, { recursive: true, force: true });
  });
  return {
    config,
    async openApp() {
      const app = await buildApp({ config });
      apps.push(app);
      return app;
    },
  };
}

test('settings default to URL and persist validated Bearer updates across restarts', async (context) => {
  const { openApp } = await fixture(context);
  const app = await openApp();
  const initial = await app.inject({ url, headers: bearer });
  assert.equal(initial.statusCode, 200);
  assert.equal(initial.headers['cache-control'], 'no-store');
  assert.deepEqual(initial.json(), { success: true, data: { linkFormat: 'url' } });

  const put = (payload: Record<string, unknown>) => app.inject({ method: 'PUT', url, headers: bearer, payload });
  const saved = await put({ linkFormat: 'markdown' });
  assert.equal(saved.statusCode, 200);
  assert.equal(saved.headers['cache-control'], 'no-store');
  assert.deepEqual(saved.json(), { success: true, data: { linkFormat: 'markdown' } });
  const updated = await put({ linkFormat: 'html' });
  assert.equal(updated.statusCode, 200);
  assert.deepEqual(updated.json(), { success: true, data: { linkFormat: 'html' } });

  for (const payload of [{}, { linkFormat: 'md' }, { linkFormat: 1 }, { linkFormat: null }, { linkFormat: 'url', other: true }]) {
    const invalid = await put(payload);
    assert.equal(invalid.statusCode, 400);
    assert.equal(invalid.headers['cache-control'], 'no-store');
  }
  await app.close();

  const reopened = await openApp();
  const persisted = await reopened.inject({ url, headers: bearer });
  assert.equal(persisted.statusCode, 200);
  assert.deepEqual(persisted.json(), { success: true, data: { linkFormat: 'html' } });
});

test('adds the settings table to an existing database and enforces session origin checks', async (context) => {
  const { config, openApp } = await fixture(context);
  const directory = join(config.dataDir, 'database');
  await mkdir(directory, { recursive: true });
  const legacy = new DatabaseSync(join(directory, 'picgo-web.db'));
  const credentials = { username: 'legacy-admin', password: 'legacy-admin-password' };
  try {
    legacy.exec(`CREATE TABLE administrator (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      username TEXT NOT NULL,
      password_hash TEXT NOT NULL
    ) STRICT`);
    assert.equal(await initializeAdministrator(legacy, credentials.username, credentials.password), true);
  } finally {
    legacy.close();
  }

  const app = await openApp();
  const put = { method: 'PUT' as const, url, payload: { linkFormat: 'markdown' } };
  for (const denial of [await app.inject(url), await app.inject(put)]) {
    assert.equal(denial.statusCode, 401);
    assert.equal(denial.headers['cache-control'], 'no-store');
  }
  const login = await app.inject({ method: 'POST', url: '/api/auth/login', headers: { origin }, payload: credentials });
  assert.equal(login.statusCode, 200);
  assert.equal(typeof login.headers['set-cookie'], 'string');
  const cookie = String(login.headers['set-cookie']).split(';', 1)[0];
  assert.deepEqual((await app.inject({ url, headers: { cookie } })).json(), { success: true, data: { linkFormat: 'url' } });

  assert.equal((await app.inject({ ...put, headers: { cookie } })).statusCode, 403);
  assert.equal((await app.inject({ ...put, headers: { cookie, origin: 'https://different.example.test' } })).statusCode, 403);
  assert.deepEqual((await app.inject({ url, headers: { cookie } })).json(), { success: true, data: { linkFormat: 'url' } });

  const sameOrigin = await app.inject({ ...put, headers: { cookie, origin } });
  assert.equal(sameOrigin.statusCode, 200);
  assert.deepEqual(sameOrigin.json(), { success: true, data: { linkFormat: 'markdown' } });
});
