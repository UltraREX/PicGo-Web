import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance, FastifyReply, FastifyRequest, preHandlerAsyncHookHandler } from 'fastify';
import type { ServerConfig } from '../config.js';
import { administratorPasswordMaxLength, administratorUsernameMaxLength, verifyPassword } from '../services/password.js';

declare module 'fastify' {
  interface FastifyInstance {
    authenticate: preHandlerAsyncHookHandler;
  }
}

const sessionCookie = 'picgo_session';
const sessionMaxAge = 7 * 24 * 60 * 60;

interface LoginBody {
  username: string;
  password: string;
}

function unauthorized(reply: FastifyReply) {
  return reply.code(401).send({ success: false, error: { code: 'UNAUTHORIZED', message: 'Authentication required' } });
}

function forbidden(reply: FastifyReply) {
  return reply.code(403).send({ success: false, error: { code: 'INVALID_ORIGIN', message: 'Request origin is not allowed' } });
}

export function registerAuthRoutes(app: FastifyInstance, database: DatabaseSync, config: ServerConfig): void {
  const cookieOptions = { httpOnly: true, sameSite: 'strict', secure: config.production, path: '/' } as const;
  const apiTokenDigest = config.apiToken ? createHash('sha256').update(config.apiToken).digest() : undefined;
  const findAdministrator = database.prepare('SELECT password_hash FROM administrator WHERE username = ?');
  const findSession = database.prepare('SELECT 1 FROM sessions WHERE token_hash = ? AND expires_at > ?');
  const deleteSession = database.prepare('DELETE FROM sessions WHERE token_hash = ?');
  const removeOldSessions = database.prepare('DELETE FROM sessions WHERE expires_at <= ? OR token_hash = ?');
  const insertSession = database.prepare('INSERT INTO sessions (token_hash, expires_at) VALUES (?, ?)');

  function digestSession(token: string): string {
    return createHmac('sha256', config.sessionSecret).update(token).digest('hex');
  }

  function requestSessionDigest(request: FastifyRequest): string | undefined {
    const token = request.cookies[sessionCookie];
    return token && /^[A-Za-z0-9_-]{43}$/.test(token) ? digestSession(token) : undefined;
  }

  function hasSession(sessionDigest: string | undefined): sessionDigest is string {
    return sessionDigest !== undefined && !!findSession.get(sessionDigest, Date.now());
  }

  app.decorate('authenticate', async (request: FastifyRequest, reply: FastifyReply) => {
    const authorization = request.headers.authorization;
    if (authorization !== undefined) {
      const token = /^Bearer ([\x21-\x7e]+)$/i.exec(authorization)?.[1];
      if (token && apiTokenDigest && timingSafeEqual(createHash('sha256').update(token).digest(), apiTokenDigest)) {
        return;
      }
      return unauthorized(reply);
    }

    if (!hasSession(requestSessionDigest(request))) return unauthorized(reply);
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method) && request.headers.origin !== config.appOrigin) {
      return forbidden(reply);
    }
  });

  app.post<{ Body: LoginBody }>('/api/auth/login', {
    bodyLimit: 4096,
    config: { rateLimit: { max: 8, timeWindow: '1 minute' } },
    schema: {
      body: {
        type: 'object',
        required: ['username', 'password'],
        additionalProperties: false,
        properties: {
          username: { type: 'string', minLength: 1, maxLength: administratorUsernameMaxLength },
          password: { type: 'string', minLength: 1, maxLength: administratorPasswordMaxLength },
        },
      },
    },
    async onRequest(request, reply) {
      reply.header('Cache-Control', 'no-store');
      if (request.headers.origin !== config.appOrigin) return forbidden(reply);
    },
  }, async (request, reply) => {
    const { username, password } = request.body;
    const account = findAdministrator.get(username);
    const passwordHash = typeof account?.password_hash === 'string' ? account.password_hash : undefined;
    if (!await verifyPassword(password, passwordHash)) return unauthorized(reply);

    const token = randomBytes(32).toString('base64url');
    const now = Date.now();
    database.exec('BEGIN IMMEDIATE');
    try {
      removeOldSessions.run(now, requestSessionDigest(request) ?? null);
      insertSession.run(digestSession(token), now + sessionMaxAge * 1000);
      database.exec('COMMIT');
    } catch (error) {
      database.exec('ROLLBACK');
      throw error;
    }

    return reply.setCookie(sessionCookie, token, { ...cookieOptions, maxAge: sessionMaxAge }).send({ success: true });
  });

  app.get('/api/auth/session', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    if (!hasSession(requestSessionDigest(request))) return unauthorized(reply);
    return { success: true };
  });

  app.post('/api/auth/logout', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const sessionDigest = requestSessionDigest(request);
    if (!hasSession(sessionDigest)) return unauthorized(reply);
    if (request.headers.origin !== config.appOrigin) return forbidden(reply);

    deleteSession.run(sessionDigest);
    return reply.clearCookie(sessionCookie, cookieOptions).send({ success: true });
  });
}
