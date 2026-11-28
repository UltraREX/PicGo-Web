import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export interface CosConfig {
  secretId: string;
  secretKey: string;
  bucket: string;
  appId: string;
  area: string;
  // A trailing slash is optional. The uploader inserts one separator before the filename.
  path: string;
  customUrl: string;
  version: 'v5';
}

export interface StorageConfigUpdate {
  secretId?: string;
  secretKey?: string;
  bucket: string;
  appId: string;
  area: string;
  path?: string;
  customUrl?: string;
}

// Leave room for the slash, UUID and longest image extension in the adapter's 850-byte object key.
const maxObjectPrefixBytes = 808;

class InvalidStorageConfigError extends Error {
  readonly statusCode = 400;
  readonly code = 'INVALID_STORAGE_CONFIG';
}

function fields(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function isHttpsBase(value: string): boolean {
  if (!/^https:\/\//i.test(value) || /[\s\\?#]/u.test(value)) return false;
  try {
    const url = new URL(value);
    return url.username === '' && url.password === '';
  } catch {
    return false;
  }
}

function validate(config: CosConfig): void {
  if (!/^[\x21-\x7e]+$/.test(config.secretId) || !/^[\x21-\x7e]+$/.test(config.secretKey)) {
    throw new InvalidStorageConfigError('A valid COS secret ID and secret key are required');
  }

  const suffix = `-${config.appId}`;
  const bucketName = config.bucket.slice(0, -suffix.length);
  if (!/^\d+$/.test(config.appId) || config.bucket.length > 63 || !config.bucket.endsWith(suffix) ||
      !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(bucketName)) {
    throw new InvalidStorageConfigError('COS bucket name must end with the configured APPID');
  }
  if (config.area.length > 63 || !/^[a-z0-9]+(?:-[a-z0-9]+)+$/.test(config.area)) {
    throw new InvalidStorageConfigError('A valid COS region is required');
  }
  if (/[\\\u0000-\u001f\u007f\ud800-\udfff]|%0[ad]/iu.test(config.path) ||
      Buffer.byteLength(config.path.replace(/\/$/, '')) > maxObjectPrefixBytes ||
      config.path.startsWith('/') || config.path.includes('//') ||
      config.path.split('/').some((part) => part === '.' || part === '..')) {
    throw new InvalidStorageConfigError('A valid COS object prefix is required');
  }
  if (config.customUrl && !isHttpsBase(config.customUrl)) {
    throw new InvalidStorageConfigError('COS custom URL must be an HTTPS base URL');
  }
}

export class StorageConfigStore {
  constructor(private readonly filePath: string) {}

  async read(): Promise<CosConfig | null> {
    const config = await this.readV5Fields();
    if (!config) return null;

    try {
      validate(config);
    } catch (error) {
      if (error instanceof InvalidStorageConfigError) return null;
      throw error;
    }
    return config;
  }

  async update(update: StorageConfigUpdate): Promise<CosConfig> {
    const current = await this.readV5Fields();
    const config: CosConfig = {
      secretId: update.secretId?.trim() || current?.secretId || '',
      secretKey: update.secretKey?.trim() || current?.secretKey || '',
      bucket: update.bucket.trim(),
      appId: update.appId.trim(),
      area: update.area.trim(),
      path: update.path ?? '',
      customUrl: update.customUrl?.trim() ?? '',
      version: 'v5',
    };
    validate(config);

    const directory = dirname(this.filePath);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const temporaryPath = join(directory, `.picgo-config-${randomUUID()}.tmp`);
    const file = await open(temporaryPath, 'wx', 0o600);
    try {
      try {
        await file.writeFile(`${JSON.stringify({
          picBed: { current: 'tcyun', uploader: 'tcyun', tcyun: config },
          picgoPlugins: {},
        }, null, 2)}\n`, 'utf8');
        await file.sync();
      } finally {
        await file.close();
      }
      await rename(temporaryPath, this.filePath);
    } finally {
      await rm(temporaryPath, { force: true });
    }
    return config;
  }

  private async readV5Fields(): Promise<CosConfig | null> {
    let source: string;
    try {
      source = await readFile(this.filePath, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(source);
    } catch {
      throw new Error('Invalid PicGo configuration file');
    }
    const config = fields(fields(fields(parsed)?.picBed)?.tcyun);
    if (config?.version !== 'v5') return null;

    return {
      secretId: text(config.secretId).trim(),
      secretKey: text(config.secretKey).trim(),
      bucket: text(config.bucket).trim(),
      appId: Number.isSafeInteger(config.appId) ? String(config.appId) : text(config.appId).trim(),
      area: text(config.area).trim(),
      path: text(config.path),
      customUrl: text(config.customUrl).trim(),
      version: 'v5',
    };
  }
}
