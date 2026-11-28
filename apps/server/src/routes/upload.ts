import multipart from '@fastify/multipart';
import type { FastifyInstance } from 'fastify';
import { QueueUnavailableError } from '../services/serial-queue.js';
import { createUploadService, UploadRequestError, type UploadDependencies } from '../services/upload.js';

export function registerUploadRoute(app: FastifyInstance, dependencies: UploadDependencies): void {
  const service = createUploadService(dependencies);
  const { maxFileBytes, maxFiles } = dependencies.config;

  app.register(async (scope) => {
    await scope.register(multipart, {
      throwFileSizeLimit: false,
      limits: { files: maxFiles, parts: maxFiles + 2, fields: 1, fieldSize: 1024, fileSize: maxFileBytes + 1 },
    });

    scope.post('/api/upload', { onRequest: scope.authenticate }, async (request, reply) => {
      function reject(status: number, code: string, message: string) {
        return reply.code(status).send({ success: false, error: { code, message } });
      }

      reply.header('Cache-Control', 'no-store');
      if (!request.isMultipart()) {
        return reject(400, 'MULTIPART_REQUIRED', 'Send image files as multipart form data');
      }
      const boundaryMatch = /(?:^|;)\s*boundary\s*=\s*(?:"([^"]+)"|([^;\s]+))/i.exec(request.headers['content-type'] ?? '');
      const boundary = boundaryMatch?.[1] ?? boundaryMatch?.[2];
      if (!boundary || boundary.length > 70) {
        return reject(400, 'INVALID_MULTIPART', 'The multipart form has an invalid boundary');
      }

      // The multipart plugin may end iteration without reporting a missing closing delimiter.
      const closingBoundary = Buffer.from(`\r\n--${boundary}--`);
      const overlap = closingBoundary.length - 1;
      let tail: Buffer = Buffer.from('\r\n');
      let complete = false;
      function observeChunk(chunk: Buffer) {
        if (complete) return;
        const splitBoundary = Buffer.concat([tail, chunk.subarray(0, overlap)]);
        complete = chunk.includes(closingBoundary) || splitBoundary.includes(closingBoundary);
        tail = chunk.length >= overlap ? chunk.subarray(-overlap) : splitBoundary.subarray(-overlap);
      }

      const controller = new AbortController();
      const onDisconnect = () => { if (!reply.raw.writableFinished) controller.abort(); };
      request.raw.once('aborted', onDisconnect);
      reply.raw.once('close', onDisconnect);
      if (request.raw.aborted || reply.raw.destroyed) controller.abort();
      request.raw.pause();
      request.raw.on('data', observeChunk);

      try {
        return await service.upload(request.parts(), {
          signal: controller.signal, requestId: request.id, log: request.log, isComplete: () => complete,
        });
      } catch (error) {
        if (!request.raw.readableEnded && !request.raw.destroyed) {
          request.raw.unpipe();
          request.raw.resume();
        }
        if (controller.signal.aborted) return;
        if (error instanceof UploadRequestError) return reject(error.statusCode, error.code, error.message);
        if (error instanceof QueueUnavailableError) return reject(429, error.code, error.message);

        const { FilesLimitError, PartsLimitError, FieldsLimitError } = scope.multipartErrors;
        if (error instanceof FilesLimitError || error instanceof PartsLimitError) {
          return reject(413, 'UPLOAD_FILE_COUNT_LIMIT', 'The batch contains too many files');
        }
        if (error instanceof FieldsLimitError) {
          return reject(400, 'INVALID_UPLOAD_FIELD', 'Send image files in the files form field');
        }
        if (error instanceof Error && (/multipart|part terminated early/i.test(error.message) ||
            ('code' in error && error.code === 'ERR_STREAM_PREMATURE_CLOSE') ||
            ('statusCode' in error && error.statusCode === 400))) {
          return reject(400, 'INVALID_MULTIPART', 'The multipart form could not be parsed');
        }
        throw error;
      } finally {
        request.raw.removeListener('aborted', onDisconnect);
        request.raw.removeListener('data', observeChunk);
        reply.raw.removeListener('close', onDisconnect);
      }
    });
  });
}
