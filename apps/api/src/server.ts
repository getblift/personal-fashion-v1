import type { Health } from '@stylist/contracts';
import { ping } from '@stylist/db';
import Fastify, { type FastifyInstance } from 'fastify';
import type pg from 'pg';
import { registerAffiliate, type AffiliateDeps } from './affiliate.js';
import { registerMe, type MeDeps } from './me.js';
import { registerModelTryOn, type ModelTryOnDeps } from './model-try-on.js';
import { registerProducts, type PreviewDeps } from './products.js';
import { createDailyLimiter, registerTryOn, type TryOnDeps } from './try-on.js';

export interface ServerDeps {
  /** Null when no database is configured yet (dev before Neon is set up). */
  pool: pg.Pool | null;
  version: string;
  logger?: boolean;
  tryOn?: TryOnDeps;
  me?: MeDeps;
  /** Shopping links and sales postbacks (mobile app). */
  affiliate?: AffiliateDeps;
  /** Link previews for products shared into the app. */
  products?: PreviewDeps & { now?: () => number };
  /** Origins allowed to call with CORS (the Chrome extension). */
  extensionOrigins?: string[];
  /** Pre-sign-in try-on on a model (onboarding). */
  modelTryOn?: ModelTryOnDeps;
}

export function buildServer(deps: ServerDeps): FastifyInstance {
  const app = Fastify({
    logger: deps.logger === false ? false : {
      level: process.env.LOG_LEVEL ?? 'info',
      // Never log credentials, tokens or photos.
      redact: ['req.headers.authorization', 'req.headers.cookie'],
      // Postback URLs carry a shared secret in ?token=; keep it out of the request log.
      serializers: {
        req: (r) => ({
          method: r.method, url: r.url.replace(/([?&]token=)[^&]*/g, '$1***'), hostname: r.hostname, remoteAddress: r.ip, remotePort: r.socket?.remotePort ?? 0,
        }),
      },
    },
    bodyLimit: 64 * 1024, // event batches are capped at 64 KB
    // Behind Container Apps ingress: trust its one hop only, so req.ip is the real client address
    // and a client can't choose its own by sending X-Forwarded-For.
    trustProxy: (_addr: string, hop: number) => hop === 0,
  });

  app.addHook('onSend', async (_req, reply) => {
    reply.header('x-content-type-options', 'nosniff');
    reply.header('cache-control', 'no-store');
  });

  // Liveness: the process is up. Never touches the database, so a database outage
  // does not make the platform restart healthy containers.
  app.get('/healthz', async () => ({ status: 'ok' }));

  // Readiness: the platform calls this every 10 s. Pinging the database each time would keep a
  // free serverless database (Neon) awake 24/7 and use up its free compute, so the database is
  // only checked on request: /readyz?deep=1 (used by the release smoke test).
  app.get<{ Querystring: { deep?: string } }>('/readyz', async (req, reply) => {
    const deep = req.query.deep === '1';
    const database: Health['database'] = deps.pool === null
      ? 'not_configured'
      : !deep ? 'ok' : (await ping(deps.pool)) ? 'ok' : 'down';
    const body: Health = {
      status: database === 'down' ? 'degraded' : 'ok',
      version: deps.version,
      database,
    };
    return reply.code(database === 'down' ? 503 : 200).send(body);
  });

  app.get('/v1/version', async () => ({ version: deps.version }));

  // Landing response, so opening the bare address in a browser shows the service is up.
  app.get('/', async () => ({
    service: 'stylist-api',
    status: 'ok',
    version: deps.version,
    routes: ['/try', '/healthz', '/readyz', '/v1/version'],
  }));

  const limiter = createDailyLimiter(deps.tryOn?.dailyLimit ?? 30, deps.tryOn?.now);
  if (deps.tryOn) registerTryOn(app, deps.tryOn, limiter);
  // The Chrome extension calls the API from its own origin. With its host permission Chrome lets
  // it through without CORS, but if a user limits the extension's site access ("on click"),
  // Chrome falls back to CORS, so the extension's origin is allowed here too. Nothing else is.
  const extensionOrigins = new Set(deps.extensionOrigins ?? ['chrome-extension://hpclhbchhihihiamgekdojdhpknhggna']);
  app.addHook('onRequest', async (req, reply) => {
    const origin = req.headers.origin;
    if (!origin || !extensionOrigins.has(origin)) return;
    reply.header('access-control-allow-origin', origin);
    reply.header('vary', 'Origin');
    if (req.method === 'OPTIONS') {
      reply.header('access-control-allow-methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      reply.header('access-control-allow-headers', 'authorization, content-type, x-access-code, x-device-id');
      reply.header('access-control-max-age', '600');
      return reply.code(204).send();
    }
  });
  if (deps.me) registerMe(app, deps.me, limiter);
  if (deps.affiliate) registerAffiliate(app, deps.affiliate);
  if (deps.products) registerProducts(app, deps.products);
  if (deps.modelTryOn) registerModelTryOn(app, deps.modelTryOn, limiter);

  return app;
}
