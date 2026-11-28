import type { FastifyInstance, onRequestAsyncHookHandler } from 'fastify';
import type { ImageUploader } from '../adapters/picgo.js';
import type { SerialQueue } from '../services/serial-queue.js';
import type { CosConfig, StorageConfigStore, StorageConfigUpdate } from '../services/storage.js';

function storageStatus(config: CosConfig | null) {
  return {
    success: true,
    data: {
      configured: config !== null,
      bucket: config?.bucket ?? '',
      appId: config?.appId ?? '',
      area: config?.area ?? '',
      path: config?.path ?? '',
      customUrl: config?.customUrl ?? '',
      version: 'v5',
      hasSecretId: Boolean(config?.secretId),
      hasSecretKey: Boolean(config?.secretKey),
    },
  };
}

export function registerStorageRoutes(
  app: FastifyInstance,
  store: StorageConfigStore,
  queue: SerialQueue,
  uploader: Pick<ImageUploader, 'test'>,
): void {
  const authorize: onRequestAsyncHookHandler = async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    return app.authenticate(request, reply);
  };

  app.get('/api/storage', { onRequest: authorize }, async () => storageStatus(await store.read()));

  app.put<{ Body: StorageConfigUpdate }>('/api/storage', {
    onRequest: authorize,
    bodyLimit: 8192,
    schema: {
      body: {
        type: 'object',
        additionalProperties: false,
        required: ['bucket', 'appId', 'area'],
        properties: {
          secretId: { type: 'string', maxLength: 1024 },
          secretKey: { type: 'string', maxLength: 1024 },
          bucket: { type: 'string', minLength: 1, maxLength: 63 },
          appId: { type: 'string', minLength: 1, maxLength: 63 },
          area: { type: 'string', minLength: 1, maxLength: 63 },
          path: { type: 'string', maxLength: 1024 },
          customUrl: { type: 'string', maxLength: 2048 },
        },
      },
    },
  }, async (request) => storageStatus(await queue.run(() => store.update(request.body))));

  app.post('/api/storage/test', { onRequest: authorize }, async (request, reply) => {
    const result = await queue.run(async () => {
      const config = await store.read();
      if (!config) return 'unconfigured';

      try {
        await uploader.test(config);
        return 'ok';
      } catch {
        request.log.warn({ code: 'STORAGE_TEST_FAILED', requestId: request.id }, 'COS connection test failed');
        return 'failed';
      }
    });

    if (result === 'unconfigured') {
      return reply.code(409).send({
        success: false,
        error: { code: 'STORAGE_NOT_CONFIGURED', message: 'Configure COS before testing storage' },
      });
    }
    if (result === 'failed') {
      return reply.code(502).send({
        success: false,
        error: { code: 'STORAGE_TEST_FAILED', message: 'COS connection test failed' },
      });
    }
    return { success: true };
  });
}
