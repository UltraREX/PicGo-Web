import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import COS from 'cos-nodejs-sdk-v5';
import { IBuildInEvent, PicGo } from 'picgo';
import type { CosConfig } from '../services/storage.js';

export interface UploadInput {
  filePath: string;
  fileName: string;
  mimeType: string;
}

export interface UploadedObject {
  url: string;
  bucket: string;
  objectKey: string;
}

export interface ImageUploader {
  upload(config: CosConfig, input: UploadInput): Promise<UploadedObject>;
  test(config: CosConfig): Promise<void>;
}

interface CosRequest {
  url: string;
  strictSSL?: boolean;
  rejectUnauthorized?: boolean;
}

interface CosClient {
  on(event: 'before-send', listener: (request: CosRequest) => void): void;
  putObject(params: COS.PutObjectParams): Promise<unknown>;
  headBucket(params: COS.HeadBucketParams): Promise<unknown>;
}

interface PendingUpload {
  config: CosConfig;
  input: UploadInput;
  output: UploadedObject;
}

const uploaderId = 'picgo-web-cos';

function createCore(): PicGo {
  const directory = mkdtempSync(join(tmpdir(), 'picgo-web-core-'));
  try {
    // Core discovers third-party plugins next to its config. Give it an empty private directory.
    const configPath = join(directory, 'config.json');
    writeFileSync(configPath, JSON.stringify({
      picBed: { current: uploaderId, uploader: uploaderId, transformer: 'path' },
      picgoPlugins: {},
      silent: true,
    }), { mode: 0o600 });
    const instance = new PicGo(configPath);
    // PicGo-Core 3.1.0 registers PicGo Cloud listeners and an import hook even without a Cloud token.
    instance.removeAllListeners(IBuildInEvent.BEFORE_UPLOAD);
    instance.removeAllListeners(IBuildInEvent.AFTER_UPLOAD);
    instance.helper.afterFinishPlugins.unregister('picgo');
    return instance;
  } finally {
    // Core keeps this configuration in memory and this uploader never saves configuration through Core.
    rmSync(directory, { recursive: true, force: true });
  }
}

function assertTarget(config: CosConfig): void {
  if (config.version !== 'v5' || !/^[a-z0-9][a-z0-9-]*-\d+$/.test(config.bucket) ||
      !/^\d+$/.test(config.appId) || !config.bucket.endsWith(`-${config.appId}`) ||
      !/^[a-z0-9]+(?:-[a-z0-9]+)+$/.test(config.area) ||
      !config.secretId || !config.secretKey) {
    throw new Error('Invalid Tencent COS configuration');
  }
}

function isObjectKeySegment(segment: string): boolean {
  return !!segment && segment !== '.' && segment !== '..' && !/[\u0000-\u001f\u007f/\\]|%0[ad]/i.test(segment);
}

function objectForUpload(config: CosConfig, input: UploadInput): UploadedObject {
  const segments = config.path ? config.path.replace(/\/$/, '').split('/') : [];
  segments.push(input.fileName);
  if (!isAbsolute(input.filePath) || !segments.every(isObjectKeySegment)) {
    throw new Error('Invalid Tencent COS upload path');
  }

  const objectKey = segments.join('/');
  if (Buffer.byteLength(objectKey) > 850) {
    throw new Error('Tencent COS object key is too long');
  }

  const url = new URL(config.customUrl || `https://${config.bucket}.cos.${config.area}.myqcloud.com`);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new Error('Invalid Tencent COS image URL');
  }
  const encodedKey = segments.map((segment) => encodeURIComponent(segment)).join('/');
  url.pathname = `${url.pathname.replace(/\/+$/, '')}/${encodedKey}`;
  return { url: url.href, bucket: config.bucket, objectKey };
}

export function createPicgoUploader(makeClient: (options: COS.COSOptions) => CosClient = (options) => new COS(options)): ImageUploader {
  let core: PicGo | undefined;
  let pendingUpload: PendingUpload | undefined;

  function clientFor(config: CosConfig): CosClient {
    const client = makeClient({
      SecretId: config.secretId,
      SecretKey: config.secretKey,
      Protocol: 'https:',
      StrictSsl: true,
      FollowRedirect: false,
      AutoSwitchHost: false,
      Timeout: 30_000,
    });
    client.on('before-send', (request) => {
      if (new URL(request.url).protocol !== 'https:') throw new Error('Tencent COS requires HTTPS');
      // The COS SDK otherwise leaves this option to Node's process-wide defaults when StrictSsl is true.
      request.strictSSL = true;
      request.rejectUnauthorized = true;
    });
    return client;
  }

  function getCore(): PicGo {
    if (core) return core;
    const instance = createCore();
    instance.helper.uploader.register(uploaderId, {
      async handle(context) {
        const image = context.output[0];
        const upload = pendingUpload;
        if (!upload || !image?.buffer || context.input[0] !== upload.input.filePath) {
          throw new Error('Missing validated upload input');
        }

        try {
          await clientFor(upload.config).putObject({
            Bucket: upload.output.bucket,
            Region: upload.config.area,
            Key: upload.output.objectKey,
            Body: image.buffer,
            ContentType: upload.input.mimeType,
            ContentLength: image.buffer.byteLength,
          });
        } catch {
          throw new Error('Tencent COS upload failed');
        }
        image.imgUrl = upload.output.url;
        return context;
      },
    });
    if (!instance.helper.uploader.get(uploaderId)) throw new Error('Failed to register the Tencent COS uploader');
    core = instance;
    return core;
  }

  return {
    async upload(config, input) {
      assertTarget(config);
      const output = objectForUpload(config, input);
      if (pendingUpload) throw new Error('The Tencent COS uploader is busy');
      pendingUpload = { config, input, output };

      try {
        const result = await getCore().upload([input.filePath]);
        if (!Array.isArray(result) || !result[0]?.imgUrl) throw new Error('No uploaded image returned by PicGo');
        return output;
      } catch {
        throw new Error('Tencent COS upload failed');
      } finally {
        pendingUpload = undefined;
      }
    },

    async test(config) {
      assertTarget(config);
      try {
        await clientFor(config).headBucket({ Bucket: config.bucket, Region: config.area });
      } catch {
        throw new Error('Could not access the configured Tencent COS bucket');
      }
    },
  };
}
