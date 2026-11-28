import type { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance, onRequestAsyncHookHandler } from 'fastify';

const linkFormats = ['url', 'markdown', 'html'] as const;
type LinkFormat = (typeof linkFormats)[number];

function settingsResponse(linkFormat: LinkFormat) {
  return { success: true, data: { linkFormat } };
}

export function registerSettingsRoutes(app: FastifyInstance, database: DatabaseSync): void {
  const read = database.prepare('SELECT link_format FROM app_settings WHERE id = 1');
  const save = database.prepare(`
    INSERT INTO app_settings (id, link_format) VALUES (1, ?)
    ON CONFLICT (id) DO UPDATE SET link_format = excluded.link_format
  `);

  const authorize: onRequestAsyncHookHandler = async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    return app.authenticate(request, reply);
  };

  app.get('/api/settings', { onRequest: authorize }, async () => {
    const value = read.get()?.link_format as LinkFormat | undefined;
    return settingsResponse(value ?? 'url');
  });

  app.put<{ Body: { linkFormat: LinkFormat } }>('/api/settings', {
    onRequest: authorize,
    schema: {
      body: {
        type: 'object',
        additionalProperties: false,
        required: ['linkFormat'],
        properties: { linkFormat: { type: 'string', enum: linkFormats } },
      },
    },
  }, async (request) => {
    const { linkFormat } = request.body;
    save.run(linkFormat);
    return settingsResponse(linkFormat);
  });
}
