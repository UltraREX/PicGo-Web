import type { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance } from 'fastify';

const columns = `id, original_name AS originalName, file_name AS fileName, url, uploader, bucket,
  object_key AS objectKey, mime_type AS mimeType, size, width, height, sha256, created_at AS createdAt`;

export function registerImageRoutes(app: FastifyInstance, database: DatabaseSync): void {
  const list = database.prepare(`SELECT ${columns} FROM images ORDER BY created_at DESC, id DESC LIMIT 100`);
  const search = database.prepare(`SELECT ${columns} FROM images
    WHERE instr(lower(original_name), lower(?1)) > 0 OR instr(lower(file_name), lower(?1)) > 0
    ORDER BY created_at DESC, id DESC LIMIT 100`);
  const find = database.prepare(`SELECT ${columns} FROM images WHERE id = ?`);

  app.get<{ Querystring: { q?: string } }>('/api/images', {
    onRequest: app.authenticate,
    schema: {
      querystring: {
        type: 'object',
        additionalProperties: false,
        properties: { q: { type: 'string', maxLength: 256 } },
      },
    },
  }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const query = request.query.q?.trim();
    return { success: true, data: query ? search.all(query) : list.all() };
  });

  app.get<{ Params: { id: string } }>('/api/images/:id', {
    onRequest: app.authenticate,
    schema: {
      params: {
        type: 'object',
        required: ['id'],
        properties: { id: { type: 'string', maxLength: 128 } },
      },
    },
  }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const image = find.get(request.params.id);
    if (!image) {
      return reply.code(404).send({ success: false, error: { code: 'IMAGE_NOT_FOUND', message: 'Image not found' } });
    }
    return { success: true, data: image };
  });
}
