import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const directory = await mkdtemp(join(tmpdir(), 'picgo-browser-'));
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aC/0AAAAASUVORK5CYII=', 'base64');
const imageOrigin = 'https://images.picgo-browser.test';
const apiToken = randomBytes(32).toString('hex');
const password = randomBytes(16).toString('hex');
let app;
let browser;
let releaseUploads;

try {
  process.env.DOTENV_CONFIG_PATH = join(directory, 'empty.env');
  await writeFile(process.env.DOTENV_CONFIG_PATH, '');
  const { buildApp } = await import('../apps/server/dist/app.js');
  const { readConfig } = await import('../apps/server/dist/config.js');
  const { openDatabase } = await import('../apps/server/dist/database/index.js');
  const { initializeAdministrator } = await import('../apps/server/dist/services/administrator.js');
  const config = readConfig({ DATA_DIR: directory, UPLOAD_TEMP_DIR: join(directory, 'spool'), API_TOKEN: apiToken });
  const database = openDatabase(config.dataDir);
  try {
    assert.equal(await initializeAdministrator(database, 'browser-admin', password), true);
  } finally {
    database.close();
  }

  let storageChecks = 0;
  const uploadGate = new Promise((resolve) => { releaseUploads = resolve; });
  app = await buildApp({ config, uploader: {
    async upload(target, input) {
      await uploadGate;
      return { url: `${imageOrigin}/${input.fileName}`, bucket: target.bucket, objectKey: `test/${input.fileName}` };
    },
    async test(target) {
      assert.equal(target.secretKey, 'browser-test-key');
      storageChecks += 1;
    },
  } });
  config.appOrigin = await app.listen({ host: '127.0.0.1', port: 0 });
  const launchOptions = process.env.CHROME_EXECUTABLE
    ? { executablePath: process.env.CHROME_EXECUTABLE }
    : { channel: 'chrome' };
  browser = await chromium.launch({ ...launchOptions, headless: true });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: config.appOrigin });
  await context.route(`${imageOrigin}/**`, (route) => route.fulfill({ contentType: 'image/png', body: png }));
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.setDefaultTimeout(5000);
  const navigate = (name) => page.getByRole('navigation').getByRole('button', { name, exact: true }).click();

  await page.goto(config.appOrigin);
  await page.getByLabel('用户名').fill('browser-admin');
  await page.getByLabel('密码', { exact: true }).fill(password);
  await page.getByRole('button', { name: '登录', exact: true }).click();

  await navigate('图床配置');
  const storage = page.getByRole('region', { name: '图床配置' });
  await storage.getByLabel('Bucket', { exact: true }).fill('picgo-browser-1250000000');
  await storage.getByLabel('APPID', { exact: true }).fill('1250000000');
  await storage.getByLabel('地域', { exact: true }).fill('ap-shanghai');
  await storage.getByLabel('SecretId', { exact: true }).fill('browser-test-id');
  await storage.getByLabel('SecretKey', { exact: true }).fill('browser-test-key');
  await storage.getByRole('button', { name: '保存配置', exact: true }).click();
  await storage.getByText('图床配置已保存。', { exact: true }).waitFor();
  assert.equal(await storage.getByLabel('SecretId', { exact: true }).inputValue(), '');
  assert.equal(await storage.getByLabel('SecretKey', { exact: true }).inputValue(), '');
  await storage.getByRole('button', { name: '测试已保存配置' }).click();
  await storage.getByText('已连接到腾讯云 COS 存储桶。', { exact: true }).waitFor();
  assert.equal(storageChecks, 1);

  await navigate('系统设置');
  await page.getByRole('radio', { name: 'Markdown', exact: true }).check();
  await page.getByRole('button', { name: '保存设置', exact: true }).click();
  await page.getByText('已保存默认链接格式。', { exact: true }).waitFor();
  await page.getByText('服务与本地数据库已就绪', { exact: true }).waitFor();

  await navigate('图片上传');
  const upload = page.getByRole('region', { name: '图片上传' });
  await upload.locator('input[type=file]').setInputFiles([
    { name: '选中的截图.png', mimeType: 'image/png', buffer: png },
    { name: '损坏文件.png', mimeType: 'image/png', buffer: Buffer.from('invalid image') },
  ]);
  await upload.locator('.drop-area').evaluate((element, bytes) => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File([new Uint8Array(bytes)], '拖入的截图.png', { type: 'image/png' }));
    element.dispatchEvent(new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true }));
  }, [...png]);
  await upload.evaluate((element, bytes) => {
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File([new Uint8Array(bytes)], '粘贴的截图.png', { type: 'image/png' }));
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
  }, [...png]);
  await upload.getByRole('button', { name: '上传 4 张', exact: true }).click();
  await upload.getByText(/图床处理中/).first().waitFor();
  assert.equal(await upload.getByLabel('选中的截图.png 的传输进度').getAttribute('value'), '100');
  releaseUploads();
  for (const name of ['选中的截图.png', '拖入的截图.png', '粘贴的截图.png']) {
    await upload.getByLabel(`${name} 的 Markdown 链接`, { exact: true }).waitFor();
  }
  await upload.getByText('文件内容不是有效的 PNG、JPEG、WebP 或 GIF 图片。', { exact: true }).waitFor();
  const firstLink = upload.getByLabel('选中的截图.png 的 Markdown 链接', { exact: true });
  const linkText = await firstLink.inputValue();
  assert.match(linkText, /^!\[\]\(https:\/\/images\.picgo-browser\.test\//);
  await firstLink.locator('..').getByRole('button', { name: '复制 Markdown', exact: true }).click();
  await upload.getByText('链接已复制。', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), linkText);

  const formatChoice = upload.getByLabel('链接格式', { exact: true });
  for (const [format, label, pattern] of [['url', 'URL', /^https:\/\//], ['html', 'HTML', /^<img src="https:\/\//]]) {
    await formatChoice.selectOption(format);
    const link = upload.getByLabel(`选中的截图.png 的 ${label} 链接`, { exact: true });
    const value = await link.inputValue();
    assert.match(value, pattern);
    await link.locator('..').getByRole('button', { name: `复制 ${label}`, exact: true }).click();
    await page.waitForFunction(async (expected) => (await navigator.clipboard.readText()) === expected, value);
  }

  await page.evaluate(() => Object.defineProperty(navigator.clipboard, 'writeText', {
    value: () => Promise.reject(new Error('Clipboard access denied by the test')),
  }));
  await upload.getByLabel('选中的截图.png 的 HTML 链接', { exact: true }).locator('..')
    .getByRole('button', { name: '复制 HTML', exact: true }).click();
  assert.match(await upload.getByLabel('手动复制链接', { exact: true }).inputValue(), /^<img src=/);

  await navigate('图片管理');
  const gallery = page.getByRole('region', { name: '图片管理' });
  await gallery.getByLabel('按文件名搜索上传历史').fill('拖入');
  await gallery.getByRole('button', { name: '搜索', exact: true }).click();
  await gallery.getByText('显示 1 张图片', { exact: true }).waitFor();
  await gallery.getByRole('button', { name: '查看 拖入的截图.png 的详情', exact: true }).click();
  const detail = page.getByRole('dialog', { name: '图片详情' });
  await detail.getByText('1 × 1 px', { exact: true }).waitFor();
  await page.waitForFunction(() => document.querySelector('dialog img')?.naturalWidth === 1);
  assert.match(await detail.getByLabel('图片链接').inputValue(), /^!\[\]\(/);
  await detail.getByRole('button', { name: '关闭', exact: true }).click();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);

  await page.reload();
  await navigate('系统设置');
  assert.equal(await page.getByRole('radio', { name: 'Markdown', exact: true }).isChecked(), true);
  await page.getByRole('button', { name: '退出登录', exact: true }).click();
  await page.getByRole('heading', { name: '管理员登录', exact: true }).waitFor();

  const apiUpload = await context.request.post(`${config.appOrigin}/api/upload`, {
    headers: { authorization: `Bearer ${apiToken}` },
    multipart: { files: { name: 'automation.png', mimeType: 'image/png', buffer: png } },
  });
  assert.equal(apiUpload.status(), 200);
  assert.equal((await apiUpload.json()).success, true);
  const apiBatch = new FormData();
  apiBatch.append('files', new Blob([png], { type: 'image/png' }), 'batch.png');
  apiBatch.append('files', new Blob(['invalid image'], { type: 'image/png' }), 'invalid.png');
  const batch = await fetch(`${config.appOrigin}/api/upload`, {
    method: 'POST', headers: { authorization: `Bearer ${apiToken}` }, body: apiBatch,
  });
  assert.equal(batch.status, 200);
  const batchResult = await batch.json();
  assert.equal(batchResult.success, false);
  assert.deepEqual(batchResult.data.map((item) => item.success), [true, false]);
  assert.deepEqual(pageErrors, []);
  console.log('浏览器检查通过，覆盖登录、COS 配置、设置持久化、选择/拖放/粘贴、链接复制、相册详情与 Bearer 上传。');
} finally {
  releaseUploads?.();
  try {
    await browser?.close();
    await app?.close();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
