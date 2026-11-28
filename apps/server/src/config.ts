import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const workspaceRoot = fileURLToPath(new URL('../../../', import.meta.url));
const mebibyte = 1024 ** 2;

export interface UploadConfig {
  directory: string;
  maxFileBytes: number;
  maxFiles: number;
  maxTempBytes: number;
  maxPixels: number;
}

export interface ServerConfig {
  host: string;
  port: number;
  dataDir: string;
  picgoConfigPath: string;
  webDistDir: string;
  upload: UploadConfig;
  appOrigin: string;
  apiToken: string | undefined;
  sessionSecret: string;
  production: boolean;
}

export function resolveDataDir(env: NodeJS.ProcessEnv = process.env): string {
  return resolve(env.DATA_DIR || resolve(workspaceRoot, 'data'));
}

function readInteger(env: NodeJS.ProcessEnv, key: string, fallback: number, max: number): number {
  const value = env[key] ? Number(env[key]) : fallback;
  if (!Number.isInteger(value) || value < 1 || value > max) {
    throw new Error(`${key} must be an integer between 1 and ${max}`);
  }
  return value;
}

export function readConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const production = env.NODE_ENV === 'production';
  const host = env.HOST || '127.0.0.1';
  const port = readInteger(env, 'PORT', 3000, 65_535);
  const dataDir = resolveDataDir(env);
  const maxFileMegabytes = readInteger(env, 'MAX_UPLOAD_SIZE_MB', 20, 240);
  const maxTempMegabytes = readInteger(env, 'MAX_UPLOAD_TEMP_MB', 200, 240);
  if (maxFileMegabytes > maxTempMegabytes) {
    throw new Error('MAX_UPLOAD_SIZE_MB cannot exceed MAX_UPLOAD_TEMP_MB');
  }

  const appOrigin = new URL(env.APP_ORIGIN || `http://127.0.0.1:${port}`);
  if (
    !['http:', 'https:'].includes(appOrigin.protocol) ||
    appOrigin.href !== `${appOrigin.origin}/` ||
    (production && (!env.APP_ORIGIN || appOrigin.protocol !== 'https:'))
  ) {
    throw new Error('APP_ORIGIN must be an HTTP origin and must use HTTPS in production');
  }

  const apiToken = env.API_TOKEN || undefined;
  const sessionSecret = env.SESSION_SECRET || 'local-development-session-secret';
  if (apiToken && !/^[\x21-\x7e]+$/.test(apiToken)) {
    throw new Error('API_TOKEN must contain only visible ASCII characters');
  }
  if (production && (!apiToken || apiToken.length < 32 || !env.SESSION_SECRET || sessionSecret.length < 32)) {
    throw new Error('API_TOKEN and SESSION_SECRET must each have at least 32 characters in production');
  }
  if (apiToken === sessionSecret) {
    throw new Error('API_TOKEN and SESSION_SECRET must be different values');
  }

  return {
    host,
    port,
    dataDir,
    picgoConfigPath: resolve(env.PICGO_CONFIG_PATH || join(dataDir, 'picgo', 'config.json')),
    webDistDir: resolve(env.WEB_DIST_DIR || resolve(workspaceRoot, 'apps/web/dist')),
    upload: {
      directory: resolve(env.UPLOAD_TEMP_DIR || join(tmpdir(), 'picgo-web-uploads')),
      maxFileBytes: maxFileMegabytes * mebibyte,
      maxFiles: readInteger(env, 'MAX_UPLOAD_FILES', 10, 100),
      maxTempBytes: maxTempMegabytes * mebibyte,
      maxPixels: readInteger(env, 'MAX_UPLOAD_PIXELS', 40_000_000, 100_000_000),
    },
    appOrigin: appOrigin.origin,
    apiToken,
    sessionSecret,
    production,
  };
}
