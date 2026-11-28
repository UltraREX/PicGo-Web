import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { buildApp } from '../src/app.js';
import { readConfig } from '../src/config.js';
import { openDatabase } from '../src/database/index.js';
import { initializeAdministrator } from '../src/services/administrator.js';

const username = 'picgo-admin';
const password = 'test-passphrase-2026';
const origin = 'https://picgo.example.test';
const apiToken = 'a'.repeat(64);

async function fixture(context: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'picgo-web-test-'));
  const config = readConfig({
    NODE_ENV: 'production',
    DATA_DIR: join(directory, 'data'),
    WEB_DIST_DIR: join(directory, 'web'),
    APP_ORIGIN: origin,
    API_TOKEN: apiToken,
    SESSION_SECRET: 'b'.repeat(64),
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

test('reports SQLite readiness and serves the SPA without masking missing API routes or assets', async (context) => {
  const { config, openApp } = await fixture(context);
  await mkdir(join(config.webDistDir, 'assets'), { recursive: true });
  await writeFile(join(config.webDistDir, 'index.html'), '<!doctype html><title>PicGo Web</title>');
  await writeFile(join(config.webDistDir, 'assets', 'main.js'), 'console.log("PicGo");');
  const app = await openApp();

  const ready = await app.inject('/healthz');
  assert.equal(ready.statusCode, 200);
  assert.deepEqual(ready.json(), { status: 'ok' });
  const probe = await app.inject({ method: 'HEAD', url: '/healthz' });
  assert.equal(probe.statusCode, 200);
  assert.equal(probe.body, '');

  assert.match((await app.inject('/')).body, /PicGo Web/);
  assert.match((await app.inject('/assets/main.js')).body, /console.log/);
  const headers = { accept: 'text/html' };
  assert.match((await app.inject({ url: '/gallery/photos', headers })).body, /PicGo Web/);
  for (const url of ['/api/missing', '/assets/missing.js', '/favicon.ico']) {
    assert.equal((await app.inject({ url, headers })).statusCode, 404, url);
  }
});

test('authenticates an administrator, persists the session, verifies origins, and revokes on logout', async (context) => {
  const { config, openApp } = await fixture(context);
  const database = openDatabase(config.dataDir);
  try {
    assert.equal(await initializeAdministrator(database, username, password), true);
    assert.equal(await initializeAdministrator(database, 'second-admin', password), false);
    const stored = database.prepare('SELECT password_hash FROM administrator').get();
    assert.match(String(stored?.password_hash), /^scrypt\$/);
    assert.ok(!String(stored?.password_hash).includes(password));
  } finally {
    database.close();
  }

  const app = await openApp();
  assert.equal((await app.inject('/api/auth/session')).statusCode, 401);

  const login = { method: 'POST' as const, url: '/api/auth/login', payload: { username, password } };
  assert.equal((await app.inject(login)).statusCode, 403);
  assert.equal((await app.inject({ ...login, headers: { origin: 'https://external.example.test' } })).statusCode, 403);
  assert.equal((await app.inject({ ...login, headers: { origin }, payload: { username, password: 'incorrect' } })).statusCode, 401);
  const session = await app.inject({ ...login, headers: { origin } });
  assert.equal(session.statusCode, 200);
  assert.deepEqual(session.json(), { success: true });
  assert.equal(session.headers['cache-control'], 'no-store');
  const setCookie = session.headers['set-cookie'];
  assert.equal(typeof setCookie, 'string');
  assert.match(String(setCookie), /; HttpOnly/);
  assert.match(String(setCookie), /; Secure/);
  assert.match(String(setCookie), /; SameSite=Strict/);
  const cookie = String(setCookie).split(';', 1)[0];
  await app.close();

  const reopened = await openApp();
  reopened.post('/api/test-protected', { onRequest: reopened.authenticate }, async () => ({ success: true }));
  assert.deepEqual((await reopened.inject({ url: '/api/auth/session', headers: { cookie } })).json(), { success: true });
  assert.equal((await reopened.inject({ method: 'POST', url: '/api/test-protected', headers: { cookie } })).statusCode, 403);
  assert.equal((await reopened.inject({ method: 'POST', url: '/api/test-protected', headers: { cookie, origin } })).statusCode, 200);
  assert.equal((await reopened.inject({ method: 'POST', url: '/api/test-protected', headers: { authorization: `Bearer ${apiToken}` } })).statusCode, 200);
  assert.equal((await reopened.inject({ method: 'POST', url: '/api/test-protected', headers: { authorization: 'Bearer invalid' } })).statusCode, 401);

  const logout = { method: 'POST' as const, url: '/api/auth/logout' };
  assert.equal((await reopened.inject({ ...logout, headers: { cookie } })).statusCode, 403);
  const signedOut = await reopened.inject({ ...logout, headers: { cookie, origin } });
  assert.equal(signedOut.statusCode, 200);
  assert.deepEqual(signedOut.json(), { success: true });
  assert.match(String(signedOut.headers['set-cookie']), /Max-Age=0/);
  assert.equal((await reopened.inject({ url: '/api/auth/session', headers: { cookie } })).statusCode, 401);
});

test('rate limits login before validating its payload', async (context) => {
  const { openApp } = await fixture(context);
  const app = await openApp();
  const login = { method: 'POST' as const, url: '/api/auth/login', headers: { origin }, payload: {} };
  for (let attempt = 0; attempt < 8; attempt += 1) {
    assert.equal((await app.inject(login)).statusCode, 400);
  }
  const limited = await app.inject(login);
  assert.equal(limited.statusCode, 429);
  assert.ok(limited.headers['retry-after']);
});

test('initializes a single administrator from password input on stdin', async (context) => {
  const { config } = await fixture(context);
  const args = ['--experimental-sqlite', '--import', 'tsx', 'src/admin-init.ts'];
  const options = {
    input: `${password}\n`,
    encoding: 'utf8' as const,
    env: { ...process.env, ADMIN_USERNAME: username, ADMIN_PASSWORD: '', DATA_DIR: config.dataDir },
  };
  const first = spawnSync(process.execPath, args, options);
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /Administrator account initialized/);
  const second = spawnSync(process.execPath, args, options);
  assert.equal(second.status, 1);
  assert.match(second.stderr, /already exists/);
});
