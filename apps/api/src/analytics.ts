// Analytics for signed-in routes and the mobile app's POST /v1/events.
//   - Consent: stored per user (consent/<key>.json). Without a stored choice, ANALYTICS_DEFAULT decides
//     ('on' in dev for testing, 'off' elsewhere, so nothing is tracked before the user agrees).
//   - IDs: users are "u_<hashed user ID>", signed-out devices "d_<hashed device ID>". No emails.
//   - Try-on traces: images and the full record go to traces/<trace id>/ in Blob Storage (deleted
//     after 30 days by the storage lifecycle rule); PostHog only gets text and those paths.
import { createHash } from 'node:crypto';
import { ClientEventBatch, ConsentUpdate } from '@stylist/contracts';
import type { Analytics, TraceSummary } from '@stylist/telemetry';
import type { FastifyBaseLogger, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { User } from './auth.js';
import type { BlobStore } from './blob.js';

export interface AnalyticsDeps {
  analytics: Analytics;
  /** Consent for users who have not chosen yet. */
  defaultConsent: boolean;
  blobs: BlobStore | null;
  now?: () => number;
}

export const userDistinctId = (key: string) => `u_${key}`;
export const deviceDistinctId = (deviceId: string) => `d_${createHash('sha256').update(deviceId.toLowerCase()).digest('hex').slice(0, 32)}`;

const DEVICE_ID = /^[0-9a-f-]{36}$/i;
const SESSION_ID = /^[0-9a-f-]{36}$/i;

/** App context sent as headers on every request, so server events line up with app events. */
export function appContext(req: FastifyRequest): Record<string, string> {
  const h = (name: string, re: RegExp) => { const v = req.headers[name]; return typeof v === 'string' && re.test(v) ? v : null; };
  const platform = h('x-app-platform', /^(ios|android|web)$/);
  const version = h('x-app-version', /^[\w.+-]{1,20}$/);
  const session = h('x-session-id', SESSION_ID);
  return {
    ...(platform ? { platform } : {}),
    ...(version ? { app_version: version } : {}),
    ...(session ? { $session_id: session } : {}),
  };
}

export class ConsentStore {
  private cache = new Map<string, { value: boolean | null; until: number }>();
  constructor(private readonly deps: AnalyticsDeps) {}

  private now() { return this.deps.now?.() ?? Date.now(); }

  /** The stored choice, or null when the user has not chosen. Cached for 5 minutes. */
  async stored(key: string): Promise<boolean | null> {
    const hit = this.cache.get(key);
    if (hit && hit.until > this.now()) return hit.value;
    let value: boolean | null = null;
    try {
      const raw = await this.deps.blobs?.get(`consent/${key}.json`);
      if (raw) {
        const parsed = ConsentUpdate.safeParse(JSON.parse(raw.toString('utf8')));
        value = parsed.success ? parsed.data.analytics : null;
      }
    } catch { value = null; }
    this.cache.set(key, { value, until: this.now() + 5 * 60_000 });
    if (this.cache.size > 5000) this.cache.delete(this.cache.keys().next().value!);
    return value;
  }

  async allowed(key: string): Promise<boolean> {
    return (await this.stored(key)) ?? this.deps.defaultConsent;
  }

  async set(key: string, analytics: boolean): Promise<void> {
    if (!this.deps.blobs) throw new Error('storage not configured');
    await this.deps.blobs.put(`consent/${key}.json`, Buffer.from(JSON.stringify({ analytics, at: new Date(this.now()).toISOString() })), 'application/json');
    this.cache.set(key, { value: analytics, until: this.now() + 5 * 60_000 });
  }
}

/** Saves try-on images and the finished trace. Writes run in the background; failures are only logged. */
export class TraceMedia {
  private writes: Promise<unknown>[] = [];
  constructor(private readonly blobs: BlobStore, readonly traceId: string, private readonly log: FastifyBaseLogger) {}

  save = (name: string, image: Buffer): string => {
    const path = `traces/${this.traceId}/${name}`;
    this.writes.push(this.blobs.put(path, image, 'image/jpeg').catch((err: unknown) => this.log.warn({ path, err: String(err).slice(0, 200) }, 'trace image not saved')));
    return path;
  };

  /** Waits for the images, then writes trace.json. Never throws. */
  async finish(summary: TraceSummary): Promise<void> {
    await Promise.allSettled(this.writes);
    await this.blobs.put(`traces/${this.traceId}/trace.json`, Buffer.from(JSON.stringify(summary, null, 2)), 'application/json')
      .catch((err: unknown) => this.log.warn({ traceId: this.traceId, err: String(err).slice(0, 200) }, 'trace record not saved'));
  }
}

/** Simple per-ID cap so one misbehaving app install cannot flood analytics: 600 events an hour. */
export function createEventLimiter(perHour = 600, now: () => number = Date.now) {
  const used = new Map<string, { hour: number; n: number }>();
  return (id: string, count: number): boolean => {
    const hour = Math.floor(now() / 3_600_000);
    const cur = used.get(id);
    const n = cur && cur.hour === hour ? cur.n : 0;
    if (n + count > perHour) return false;
    used.set(id, { hour, n: n + count });
    if (used.size > 10_000) used.delete(used.keys().next().value!);
    return true;
  };
}

export interface EventRouteDeps {
  analytics: Analytics;
  consent: ConsentStore;
  /** Returns the signed-in user, or null without answering the request (events work signed out). */
  identify(req: FastifyRequest): Promise<User | null>;
  userKey(user: User): string;
  now?: () => number;
}

export function registerEvents(app: FastifyInstance, deps: EventRouteDeps): void {
  const limit = createEventLimiter(600, deps.now);
  const merged = new Set<string>();

  app.post('/v1/events', async (req: FastifyRequest, reply: FastifyReply) => {
    const parsed = ClientEventBatch.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid event batch.', issues: parsed.error.issues.slice(0, 5).map((i) => `${i.path.join('.')}: ${i.message}`) });
    }
    const device = req.headers['x-device-id'];
    const deviceId = typeof device === 'string' && DEVICE_ID.test(device) ? deviceDistinctId(device) : null;
    const user = await deps.identify(req);
    const key = user ? deps.userKey(user) : null;
    if (!key && !deviceId) return reply.code(400).send({ error: 'Send x-device-id (a UUID) or sign in.' });
    // The app only sends with consent, but a stored "no" from the account wins.
    if (key && (await deps.consent.stored(key)) === false) return reply.code(202).send({ accepted: 0 });

    const distinctId = key ? userDistinctId(key) : deviceId!;
    const batch = parsed.data;
    if (!limit(distinctId, batch.events.length)) return reply.code(429).send({ error: 'Too many events; try again later.' });

    // First signed-in batch from a device: join its signed-out history to the account.
    if (key && deviceId && !merged.has(`${deviceId}:${key}`)) {
      merged.add(`${deviceId}:${key}`);
      deps.analytics.capture({ event: '$identify', distinctId, properties: { $anon_distinct_id: deviceId } });
    }
    const latest = (deps.now?.() ?? Date.now()) + 5 * 60_000;
    for (const e of batch.events) {
      const at = Math.min(Date.parse(e.at), latest); // a phone with a wrong clock cannot post into the future
      deps.analytics.capture({
        event: e.name,
        distinctId,
        timestamp: new Date(at).toISOString(),
        properties: { ...e.props, $session_id: e.sessionId, platform: batch.device.platform, app_version: batch.device.appVersion, source: 'app' },
      });
    }
    return reply.code(202).send({ accepted: batch.events.length });
  });
}

/** Funnel event from the server side (photo uploaded, try-on completed...), when the user allows it. */
export async function trackServer(
  deps: { analytics: Analytics; consent: ConsentStore }, key: string, req: FastifyRequest, event: string, properties: Record<string, unknown> = {},
): Promise<void> {
  if (!deps.analytics.enabled || !(await deps.consent.allowed(key))) return;
  deps.analytics.capture({ event, distinctId: userDistinctId(key), properties: { ...appContext(req), ...properties, source: 'server' } });
}
