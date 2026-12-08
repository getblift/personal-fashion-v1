// Signed-in routes for the Chrome extension: profile, photo (kept in our storage), try-on.
// Auth: "Authorization: Bearer <Google access token>", or "x-access-code" as a dev fallback
// while the Google OAuth client is being set up.
import { createHash } from 'node:crypto';
import { ConsentUpdate, Occasion, Profile } from '@stylist/contracts';
import { noopAnalytics, Trace, type Analytics } from '@stylist/telemetry';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { appContext, ConsentStore, registerEvents, TraceMedia, trackServer, userDistinctId } from './analytics.js';
import { registerClips, type ClipDeps } from './clips.js';
import { emailAllowed, type User, type Verifier } from './auth.js';
import type { PhotoAnalysis } from './identity.js';
import type { BlobStore } from './blob.js';
import { fingerprint, runTryOn } from './pipeline.js';
import {
  AccuracyError, clampGarments, codeMatches, decodeImage, NOT_ACCURATE_MESSAGE, NothingToWearError, outcomeBody, parseGarments, pipelineDeps,
  type DailyLimiter, type PipelineSettings,
} from './try-on.js';

export interface MeDeps extends PipelineSettings {
  verifier: Verifier;
  allowedEmails: string;
  accessCode: string;
  blobs: BlobStore | null;
  maxGarments: number;
  /** PostHog (or the no-op default). */
  analytics?: Analytics;
  /** Analytics consent for users who have not chosen yet (true only in dev). */
  analyticsDefault?: boolean;
  /** The saved tray (share-sheet clips). Omitted: no /v1/clips routes. */
  clips?: Omit<ClipDeps, 'whoIs'>;
}

/** Storage paths use a hash of the user ID, never the email. */
export function userKey(user: User): string {
  return createHash('sha256').update(user.id).digest('hex').slice(0, 32);
}

const PHOTO_ADVICE: Record<string, string> = {
  no_person: 'we couldn\'t find a person',
  more_than_one_person: 'only you should be in the photo',
  no_face: 'your face needs to be visible',
  more_than_one_face: 'only one face should be visible',
  face_too_small: 'stand a little closer so your face is clearer',
  feet_not_visible: 'your feet need to be in the photo',
  head_cut_off: 'leave a little space above your head',
  body_not_clearly_visible: 'stand facing the camera with your arms at your sides',
};

/** One friendly sentence from the photo problems, in the order the user should fix them. */
export function photoAdvice(problems: string[]): string {
  const tips = problems.map((p) => PHOTO_ADVICE[p]).filter(Boolean);
  return tips.length ? `This photo won't give an accurate try-on: ${tips.join('; ')}.` : 'This photo won\'t give an accurate try-on. Please use a full-length photo.';
}

export function registerMe(app: FastifyInstance, deps: MeDeps, limiter: DailyLimiter): void {
  const analytics = deps.analytics ?? noopAnalytics;
  const consent = new ConsentStore({ analytics, defaultConsent: deps.analyticsDefault ?? false, blobs: deps.blobs });
  const tracking = { analytics, consent };

  /** Access-code sign-in (dev fallback). */
  function codeUser(req: FastifyRequest): User | null {
    const code = req.headers['x-access-code'];
    if (typeof code !== 'string' || !codeMatches(code, deps.accessCode)) return null;
    // Each install sends its own random ID, so a test device can never overwrite someone else's
    // photo (a test did exactly that on 1 Nov while all code users shared one slot).
    const device = req.headers['x-device-id'];
    const ok = typeof device === 'string' && /^[0-9a-f-]{36}$/i.test(device);
    return ok ? { id: `access-code:${device.toLowerCase()}`, email: 'device@access-code' } : { id: 'access-code:owner', email: 'owner@access-code' };
  }

  /** Who is calling, without answering the request: null when not signed in or not allowed. */
  async function identify(req: FastifyRequest): Promise<User | null> {
    const coded = codeUser(req);
    if (coded) return coded;
    const auth = req.headers.authorization;
    const token = auth?.startsWith('Bearer ') ? auth.slice(7) : '';
    const user = token ? await deps.verifier(token).catch(() => null) : null;
    return user && emailAllowed(user.email, deps.allowedEmails) ? user : null;
  }

  async function authenticate(req: FastifyRequest, reply: FastifyReply): Promise<User | null> {
    const coded = codeUser(req);
    if (coded) return coded;
    // A wrong code is not an expired sign-in: say so, so testers don't keep retrying the same code.
    if (typeof req.headers['x-access-code'] === 'string' && !req.headers.authorization) {
      await reply.code(401).send({ error: 'That access code isn\'t right. Check it and try again.', code: 'bad_access_code' });
      return null;
    }
    const auth = req.headers.authorization;
    const token = auth?.startsWith('Bearer ') ? auth.slice(7) : '';
    const user = token ? await deps.verifier(token).catch(() => null) : null;
    if (!user) { await reply.code(401).send({ error: 'Please sign in again.' }); return null; }
    if (!emailAllowed(user.email, deps.allowedEmails)) {
      await reply.code(403).send({ error: `${user.email} is not on the access list yet.` });
      return null;
    }
    return user;
  }

  function storage(reply: FastifyReply): BlobStore | null {
    if (!deps.blobs) { void reply.code(503).send({ error: 'Storage is not configured on this server.' }); return null; }
    return deps.blobs;
  }

  app.get('/v1/me', async (req, reply) => {
    const user = await authenticate(req, reply); if (!user) return reply;
    const blobs = storage(reply); if (!blobs) return reply;
    const key = userKey(user);
    const [profile, photo] = await Promise.all([blobs.get(`exports/profiles/${key}.json`), blobs.get(`photos/${key}/person.jpg`)]);
    const choice = await consent.stored(key);
    return {
      email: user.email,
      analyticsConsent: choice,
      profile: profile ? JSON.parse(profile.toString('utf8')) as unknown : null,
      hasPhoto: photo !== null,
      remainingToday: limiter.remaining(),
      maxGarments: clampGarments(deps.maxGarments),
    };
  });

  app.put('/v1/me/profile', async (req, reply) => {
    const user = await authenticate(req, reply); if (!user) return reply;
    const parsed = Profile.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Profile is incomplete.', issues: parsed.error.issues.map((i) => i.path.join('.')) });
    const blobs = storage(reply); if (!blobs) return reply;
    await blobs.put(`exports/profiles/${userKey(user)}.json`, Buffer.from(JSON.stringify(parsed.data)), 'application/json');
    // Which fields were filled, never their values.
    await trackServer(tracking, userKey(user), req, 'profile_saved', {
      has_weight: parsed.data.weightKg !== undefined, has_undertone: parsed.data.undertone !== undefined,
      styles: parsed.data.styles.length, never_wear: parsed.data.neverWear.length, fit: parsed.data.fit,
    });
    return { ok: true };
  });

  app.put('/v1/me/photo', { bodyLimit: 4 * 1024 * 1024 }, async (req, reply) => {
    const user = await authenticate(req, reply); if (!user) return reply;
    const photo = decodeImage((req.body as { photo?: unknown } | null)?.photo);
    if (!photo) return reply.code(400).send({ error: 'Add a JPEG, PNG or WebP photo (max 2 MB).' });
    const blobs = storage(reply); if (!blobs) return reply;
    // With the measuring service, a photo that can't give a precise try-on is refused up front,
    // and its measurements are kept as the reference every try-on is judged against.
    let reference: PhotoAnalysis | null = null;
    if (deps.vision) {
      try {
        reference = await deps.vision.analyze(photo);
      } catch (err) {
        req.log.warn({ err: String(err).slice(0, 200) }, 'photo check unavailable');
        return reply.code(503).send({ error: 'We couldn\'t check your photo just now. Please try again in a minute.' });
      }
      if (reference.problems.length) {
        await trackServer(tracking, userKey(user), req, 'photo_rejected', { problems: reference.problems.join(',') });
        return reply.code(422).send({ error: photoAdvice(reference.problems), problems: reference.problems, code: 'photo_unusable' });
      }
    }
    await blobs.put(`photos/${userKey(user)}/person.jpg`, photo, 'image/jpeg');
    if (reference) {
      // Biometric data (face fingerprint, body proportions): stored next to the photo and deleted with it.
      await blobs.put(`photos/${userKey(user)}/reference.json`, Buffer.from(JSON.stringify({ face: reference.face, body: reference.body, size: reference.size })), 'application/json');
    }
    req.log.info({ user: userKey(user).slice(0, 8), photo: fingerprint(photo), bytes: photo.length }, 'profile photo saved');
    await trackServer(tracking, userKey(user), req, 'photo_uploaded', { bytes: photo.length });
    // Skin depth measured from the photo, so the app can preselect it ("What we see").
    const skin = reference?.facts?.skin;
    return { ok: true, ...(skin ? { skin: { ita: skin.ita, depth: skin.depth } } : {}) };
  });

  app.put('/v1/me/consent', async (req, reply) => {
    const user = await authenticate(req, reply); if (!user) return reply;
    const parsed = ConsentUpdate.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Send { "analytics": true } or { "analytics": false }.' });
    if (!storage(reply)) return reply;
    const key = userKey(user);
    // Recorded before switching off, so the opt-out itself is visible; nothing is sent after it.
    if (!parsed.data.analytics) await trackServer(tracking, key, req, 'consent_updated', { analytics: false });
    await consent.set(key, parsed.data.analytics);
    if (parsed.data.analytics) await trackServer(tracking, key, req, 'consent_updated', { analytics: true });
    return { ok: true, analytics: parsed.data.analytics };
  });

  registerEvents(app, { analytics, consent, identify, userKey });
  if (deps.clips) {
    registerClips(app, { ...deps.clips, whoIs: async (req) => { const u = await identify(req); return u ? `u:${userKey(u)}` : null; } });
  }

  app.post('/v1/me/try-on', { bodyLimit: 8 * 1024 * 1024 }, async (req, reply) => {
    const user = await authenticate(req, reply); if (!user) return reply;
    const blobs = storage(reply); if (!blobs) return reply;
    if (!deps.generator) return reply.code(503).send({ error: 'Try-on is not configured on this server.' });
    const body = (req.body ?? {}) as Record<string, unknown>;
    const garments = parseGarments(body.garments, clampGarments(deps.maxGarments));
    if (typeof garments === 'string') return reply.code(400).send({ error: garments });
    const occasion = Occasion.safeParse(body.occasion);
    const [person, savedProfile] = await Promise.all([
      blobs.get(`photos/${userKey(user)}/person.jpg`), blobs.get(`exports/profiles/${userKey(user)}.json`),
    ]);
    if (!person) return reply.code(409).send({ error: 'Add your full-length photo first (Profile tab).' });
    // Height, weight and fit go into the render prompt; a broken or old profile is simply ignored.
    const parsedProfile = savedProfile ? Profile.safeParse(JSON.parse(savedProfile.toString('utf8'))) : null;
    const profile = parsedProfile?.success ? parsedProfile.data : null;
    const key = userKey(user);
    const allowed = await consent.allowed(key);
    const ctx = appContext(req);
    const request = {
      items: garments.length, photos: garments.reduce((n, g) => n + g.images.length, 0),
      occasion: occasion.success ? occasion.data : null, has_note: typeof body.prompt === 'string' && body.prompt.trim() !== '', has_profile: profile !== null,
    };
    // A trace is kept only with consent: it holds the shopper's photo and the model's body description.
    const trace = allowed ? new Trace(analytics, userDistinctId(key), 'try-on', {
      ...(ctx.$session_id ? { sessionId: ctx.$session_id } : {}),
      properties: { ...(ctx.platform ? { platform: ctx.platform } : {}), ...(ctx.app_version ? { app_version: ctx.app_version } : {}) },
    }) : null;
    const media = trace ? new TraceMedia(blobs, trace.id, req.log) : null;
    const log = req.log.child({ traceId: trace?.id ?? null });
    log.info({ user: key.slice(0, 8), person: fingerprint(person), hasProfile: profile !== null }, 'try-on inputs');
    await trackServer(tracking, key, req, 'try_on_requested', { ...request, trace_id: trace?.id ?? null });
    if (!limiter.take()) {
      await trackServer(tracking, key, req, 'try_on_limit_reached', { limit: limiter.limit });
      return reply.code(429).send({ error: `Daily limit of ${limiter.limit} try-ons reached. Try again tomorrow.` });
    }

    const note = [occasion.success ? `outfit for ${occasion.data}` : '', typeof body.prompt === 'string' ? body.prompt : '']
      .filter(Boolean).join(', ');
    const finish = (summary: Parameters<TraceMedia['finish']>[0] | undefined) => { if (media && summary) void media.finish(summary); };
    try {
      const r = await runTryOn({
        ...pipelineDeps({ ...deps, generator: deps.generator }, log),
        ...(trace ? { trace } : {}), ...(media ? { media: media.save } : {}),
      }, person, garments, { note, profile });
      const result = {
        latency_ms: r.latencyMs, decide_ms: r.timings.decideMs, render_ms: r.timings.renderMs, check_ms: r.timings.checkMs,
        cost_usd: r.estimatedCostUsd, renders: r.renders, retried: r.passes.some((p) => p.retried),
        check: r.passes.some((p) => p.check === 'failed') ? 'failed' : r.passes.every((p) => p.check === 'skipped') ? 'skipped' : 'passed',
        decided_by: r.decidedBy, decide_model: r.decideModel, rendered_items: r.passes.length, mode: r.mode,
        identity_checked: r.identity !== null,
        skin_max_de: r.identity?.report.skin_max_de ?? null, pose_offset: r.identity?.report.pose_offset ?? null,
        reference_px_saved: r.referencePixels ? Math.round((1 - r.referencePixels.after / r.referencePixels.before) * 100) / 100 : null,
      };
      log.info({ ...result, passes: r.passes, via: 'app' }, 'try-on done');
      finish(trace?.end({ input: request, output: { ...result, notes: r.notes, image: `traces/${trace.id}/render-${r.renders}.jpg` } }));
      await trackServer(tracking, key, req, 'try_on_completed', { ...request, ...result, trace_id: trace?.id ?? null });
      return { ...outcomeBody(r, limiter.remaining()), traceId: trace?.id ?? null };
    } catch (err) {
      limiter.giveBack();
      const nothing = err instanceof NothingToWearError;
      const message = String(err).slice(0, 300);
      finish(trace?.end({ input: request, output: null, error: message }));
      if (err instanceof AccuracyError) {
        // Nothing was shown: every render failed a measurement or a check. The cost was still spent.
        log.warn({ failures: err.failures, renders: err.renders, costUsd: err.costUsd }, 'try-on refused: not accurate');
        await trackServer(tracking, key, req, 'try_on_failed', {
          ...request, reason: 'not_accurate', renders: err.renders, cost_usd: Math.round(err.costUsd * 10_000) / 10_000,
          failed_checks: [...new Set(err.failures.map((f) => f.split(':')[0]))].join(',').slice(0, 200), trace_id: trace?.id ?? null,
        });
        return reply.code(422).send({ error: NOT_ACCURATE_MESSAGE, code: 'not_accurate', traceId: trace?.id ?? null });
      }
      await trackServer(tracking, key, req, 'try_on_failed', { ...request, reason: nothing ? 'nothing_to_wear' : 'model_error', trace_id: trace?.id ?? null });
      if (nothing) return reply.code(400).send({ error: (err as Error).message });
      log.error({ err: message }, 'try-on failed');
      return reply.code(502).send({ error: 'The image model failed. Please try again in a minute.' });
    }
  });
}
