// Onboarding step 6 ("Dressing a model"): before sign-in, the look the shopper picked is put on a
// model, so they see Blift work before giving a photo. One per device, and the same look on the
// same model is served from a cache so it costs nothing the second time.
//
// The model photos live in storage (products/models/men.jpg and women.jpg); the app can only choose
// which one, never send its own, so this can't become a free anonymous try-on of anyone's photo.
import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { BlobStore } from './blob.js';
import {
  AccuracyError, clampGarments, NOT_ACCURATE_MESSAGE, NothingToWearError, outcomeBody, parseGarments, pipelineDeps,
  type DailyLimiter, type PipelineSettings,
} from './try-on.js';
import { runTryOn } from './pipeline.js';
import { createDailyLimiter } from './try-on.js';
import { ipLimiter } from './ratelimit.js';

export interface ModelTryOnDeps extends PipelineSettings {
  blobs: BlobStore | null;
  maxGarments: number;
  /** Free model try-ons per device (default 1). */
  perDevice?: number;
  /** New (not cached) model renders per day for everyone together, so anonymous use can never
   *  use up the signed-in users' daily try-ons (default 15). */
  anonDailyLimit?: number;
  /** New model renders per client address per day (default 3). Device IDs are made up by the
   *  app, so they alone can't stop a script. */
  perAddressPerDay?: number;
  now?: () => number;
}

const DEVICE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function registerModelTryOn(app: FastifyInstance, deps: ModelTryOnDeps, limiter: DailyLimiter): void {
  const perDevice = deps.perDevice ?? 1;
  const nowMs = deps.now ?? Date.now;
  const anon = createDailyLimiter(deps.anonDailyLimit ?? 15, () => new Date(nowMs()));
  const perAddress = ipLimiter(deps.perAddressPerDay ?? 3, 86_400_000, nowMs);

  app.post('/v1/model-try-on', { bodyLimit: 8 * 1024 * 1024 }, async (req, reply) => {
    const device = req.headers['x-device-id'];
    if (typeof device !== 'string' || !DEVICE.test(device)) return reply.code(400).send({ error: 'Missing device ID.' });
    const body = (req.body ?? {}) as { model?: unknown; garments?: unknown };
    const model = body.model === 'women' ? 'women' : body.model === 'men' ? 'men' : null;
    if (!model) return reply.code(400).send({ error: 'Choose men or women.' });
    const garments = parseGarments(body.garments, clampGarments(deps.maxGarments));
    if (typeof garments === 'string') return reply.code(400).send({ error: garments });
    const blobs = deps.blobs;
    if (!blobs || !deps.generator) return reply.code(503).send({ error: 'Try-on is not configured on this server.' });

    const person = await blobs.get(`products/models/${model}.jpg`);
    if (!person) return reply.code(503).send({ error: 'Model photos are not set up on this server.' });

    // Same model + same item photos = same result.
    const h = createHash('sha256').update(model);
    for (const g of garments) for (const img of g.images) h.update(img);
    const cacheKey = `results/model-looks/${h.digest('hex').slice(0, 40)}.json`;
    const cached = await blobs.get(cacheKey);
    if (cached) return { ...(JSON.parse(cached.toString('utf8')) as object), cached: true, remainingToday: limiter.remaining() };

    const usedKey = `results/model-devices/${device.toLowerCase()}.json`;
    const used = Number((await blobs.get(usedKey))?.toString('utf8') ?? 0);
    if (used >= perDevice) return reply.code(429).send({ error: 'Sign in to keep trying looks on.', code: 'sign_in' });
    if (!perAddress.take(req.ip) || !anon.take()) return reply.code(429).send({ error: 'Sign in to see a look on a model.', code: 'sign_in' });
    if (!limiter.take()) { anon.giveBack(); return reply.code(429).send({ error: `Today's try-ons are used up. Try again tomorrow.` }); }

    try {
      const r = await runTryOn(pipelineDeps({ ...deps, generator: deps.generator, vision: null, strict: false }, req.log), person, garments, { note: '' });
      const out = outcomeBody(r, limiter.remaining());
      await blobs.put(usedKey, Buffer.from(String(used + 1)), 'text/plain');
      await blobs.put(cacheKey, Buffer.from(JSON.stringify({ image: out.image, advice: out.advice, styling: out.styling, notes: out.notes })), 'application/json');
      return { ...out, cached: false };
    } catch (err) {
      limiter.giveBack();
      anon.giveBack();
      if (err instanceof NothingToWearError) return reply.code(400).send({ error: err.message });
      if (err instanceof AccuracyError) return reply.code(422).send({ error: NOT_ACCURATE_MESSAGE, code: 'not_accurate' });
      req.log.error({ err: String(err).slice(0, 300) }, 'model try-on failed');
      return reply.code(502).send({ error: 'The image model failed. Please try again in a minute.' });
    }
  });
}
