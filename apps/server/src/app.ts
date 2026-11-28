import { existsSync } from 'node:fs';
import { extname, join } from 'node:path';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyError } from 'fastify';
import { createPicgoUploader, type ImageUploader } from './adapters/picgo.js';
import { readConfig, type ServerConfig } from './config.js';
import { openDatabase } from './database/index.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerImageRoutes } from './routes/images.js';
import { registerSettingsRoutes } from './routes/settings.js';
import { registerStorageRoutes } from './routes/storage.js';
import { registerUploadRoute } from './routes/upload.js';
import { SerialQueue } from './services/serial-queue.js';
import { StorageConfigStore } from './services/storage.js';

export interface AppOptions {
  config?: ServerConfig;
  logger?: boolean;
  uploader?: ImageUploader;
  queue?: SerialQueue;
}

export async function buildApp({
  config = readConfig(),
  logger = false,
  uploader = createPicgoUploader(),
  queue = new SerialQueue(),
}: AppOptions = {}) {
  const app = Fastify({
    logger: logger ? {
      serializers: { req: (request) => ({ method: request.method }) },
    } : false,
    requestTimeout: 120_000,
    ajv: { customOptions: { coerceTypes: false, removeAdditional: false } },
  });
  app.setErrorHandler<Partial<FastifyError> | undefined>((error, request, reply) => {
    const status = typeof error?.statusCode === 'number' && error.statusCode >= 400 ? error.statusCode : 500;
    if (status >= 500) {
      request.log.error({ code: error?.code, requestId: request.id }, 'Request failed');
      return reply.code(status).send({ success: false, error: { code: 'INTERNAL_ERROR', message: 'Request failed' } });
    }
    const messages: Record<number, string> = {
      400: 'Invalid request',
      413: 'Request too large',
      415: 'Unsupported content type',
      429: 'Too many requests',
    };
    return reply.code(status).send({
      success: false,
      error: { code: error?.code ?? `HTTP_${status}`, message: messages[status] ?? 'Request rejected' },
    });
  });
  const database = openDatabase(config.dataDir);
  app.addHook('onClose', async () => database.close());

  try {
    await app.register(cookie);
    await app.register(rateLimit, { global: false });
    registerAuthRoutes(app, database, config);
    const storage = new StorageConfigStore(config.picgoConfigPath);
    registerStorageRoutes(app, storage, queue, uploader);
    registerUploadRoute(app, { config: config.upload, database, queue, uploader, storage });
    registerImageRoutes(app, database);
    registerSettingsRoutes(app, database);

    const readiness = database.prepare('SELECT id FROM administrator WHERE id = 1');
    app.get('/healthz', async (_request, reply) => {
      reply.header('Cache-Control', 'no-store');
      try {
        readiness.get();
        return { status: 'ok' };
      } catch {
        return reply.code(503).send({ status: 'unavailable' });
      }
    });

    const servesWeb = existsSync(join(config.webDistDir, 'index.html'));
    if (servesWeb) {
      await app.register(fastifyStatic, { root: config.webDistDir, index: false });
      app.get('/', async (_request, reply) => reply.sendFile('index.html'));
    }

    app.setNotFoundHandler(async (request, reply) => {
      const path = request.url.split('?', 1)[0];
      const reserved = /^\/(api|assets|healthz|upload|heartbeat)(\/|$)/.test(path);
      const navigates = request.method === 'GET' || request.method === 'HEAD';
      if (servesWeb && navigates && request.headers.accept?.includes('text/html') && !reserved && !extname(path)) {
        return reply.sendFile('index.html');
      }
      return reply.code(404).send({ success: false, error: { code: 'NOT_FOUND', message: 'Resource not found' } });
    });

    return app;
  } catch (error) {
    await app.close();
    throw error;
  }
}
