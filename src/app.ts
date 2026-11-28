import Fastify, { type FastifyError } from 'fastify';
import formbody from '@fastify/formbody';
import cookie from '@fastify/cookie';
import { ZodError } from 'zod';
import type { Db } from './db.js';
import { config } from './config.js';
import { HttpError } from './util.js';
import { apiRoutes } from './routes/api.js';
import { publicRoutes } from './routes/public.js';
import { dashboardRoutes } from './routes/dashboard.js';
import { registerSecurity } from './security.js';

export async function buildApp(db: Db, opts: { logger?: boolean } = {}) {
  const app = Fastify({ logger: opts.logger ?? false, trustProxy: (_addr: string, hop: number) => hop < config.trustProxyHops, bodyLimit: 1_048_576 });

  // Conserve le corps brut (nécessaire pour vérifier la signature des webhooks Wave)
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (req, body, done) => {
    (req as any).rawBody = body;
    if (!body) return done(null, {});
    try {
      done(null, JSON.parse(body as string));
    } catch {
      done(new HttpError(400, 'JSON invalide', 'invalid_json') as any, undefined);
    }
  });
  registerSecurity(app);
  await app.register(formbody);
  await app.register(cookie, { secret: config.sessionSecret });

  app.setErrorHandler((err: FastifyError | HttpError | ZodError, req, reply) => {
    if (err instanceof ZodError) {
      return reply.code(422).send({
        error: 'validation_error',
        message: err.issues.map((i) => `${i.path.join('.') || 'corps'} : ${i.message}`).join(' · '),
        issues: err.issues,
      });
    }
    if (err instanceof HttpError) return reply.code(err.status).send({ error: err.code, message: err.message });
    const status = (err as FastifyError).statusCode ?? 500;
    if (status >= 500) req.log.error(err);
    return reply.code(status).send({ error: 'error', message: status >= 500 ? 'Erreur interne' : err.message });
  });

  app.get('/health', async () => {
    await db.query('SELECT 1');
    return { status: 'ok', service: 'nafa-billing' };
  });

  await app.register(apiRoutes, { prefix: '/v1', db });
  await app.register(publicRoutes, { db });
  await app.register(dashboardRoutes, { db });
  return app;
}
