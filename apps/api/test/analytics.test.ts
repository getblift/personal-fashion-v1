import type { GenerateRequest, ImageGenerator } from '@stylist/model-gateway';
import type { Analytics, AnalyticsEvent } from '@stylist/telemetry';
import { describe, expect, it } from 'vitest';
import { deviceDistinctId, userDistinctId } from '../src/analytics.js';
import type { Verifier } from '../src/auth.js';
import { MemoryBlobStore } from '../src/blob.js';
import { userKey } from '../src/me.js';
import { buildServer } from '../src/server.js';

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(50, 7)]).toString('base64');
const me = { id: 'google:123', email: 'me@example.com' };
const verifier: Verifier = async (t) => (t === 'good-token' ? me : null);
const auth = { authorization: 'Bearer good-token' };
const DEVICE = '0f8fad5b-d9cb-469f-a165-70867728950e';
const SESSION = '7c9e6679-7425-40de-944b-e07fc1f90ae7';

function setup(opts: { analyticsDefault?: boolean; failGenerate?: boolean } = {}) {
  const blobs = new MemoryBlobStore();
  const events: AnalyticsEvent[] = [];
  const analytics: Analytics = { enabled: true, capture: (e) => { events.push(e); }, flush: async () => undefined };
  const calls: GenerateRequest[] = [];
  const generator: ImageGenerator = {
    provider: 'fake',
    async generate(req) {
      calls.push(req);
      if (opts.failGenerate) throw new Error('FLUX 500');
      return { image: Buffer.from([0xff, 0xd8, 9]), model: req.model, latencyMs: 1, estimatedCostUsd: 0.06, responseKeys: [] };
    },
  };
  const app = buildServer({
    pool: null, version: 't', logger: false,
    me: {
      verifier, allowedEmails: 'me@example.com', accessCode: 'code-1', blobs, generator, maxGarments: 3,
      analytics, analyticsDefault: opts.analyticsDefault ?? false,
    },
  });
  return { app, blobs, events, calls };
}

const batch = (over: Record<string, unknown> = {}) => ({
  consent: true,
  device: { platform: 'ios', appVersion: '1.0.0' },
  events: [
    { name: 'app_opened', at: '2026-11-28T10:00:00.000Z', sessionId: SESSION },
    { name: 'screen_left', at: '2026-11-28T10:00:05.000Z', sessionId: SESSION, props: { screen: 'photo', duration_ms: 5000 } },
  ],
  ...over,
});

describe('POST /v1/events (mobile app)', () => {
  it('accepts signed-out events keyed to a hashed device ID', async () => {
    const { app, events } = setup();
    const r = await app.inject({ method: 'POST', url: '/v1/events', headers: { 'x-device-id': DEVICE }, payload: batch() });
    expect(r.statusCode).toBe(202);
    expect(r.json()).toEqual({ accepted: 2 });
    expect(events.map((e) => [e.event, e.distinctId])).toEqual([['app_opened', deviceDistinctId(DEVICE)], ['screen_left', deviceDistinctId(DEVICE)]]);
    expect(events[1]!.properties).toMatchObject({ screen: 'photo', duration_ms: 5000, $session_id: SESSION, platform: 'ios', app_version: '1.0.0', source: 'app' });
    expect(JSON.stringify(events)).not.toContain(DEVICE);
  });

  it('joins the device history to the account on the first signed-in batch', async () => {
    const { app, events } = setup({ analyticsDefault: true });
    const headers = { ...auth, 'x-device-id': DEVICE };
    await app.inject({ method: 'POST', url: '/v1/events', headers, payload: batch() });
    await app.inject({ method: 'POST', url: '/v1/events', headers, payload: batch() });
    const ids = events.filter((e) => e.event === '$identify');
    expect(ids).toHaveLength(1);
    expect(ids[0]).toMatchObject({ distinctId: userDistinctId(userKey(me)), properties: { $anon_distinct_id: deviceDistinctId(DEVICE) } });
    expect(events.filter((e) => e.event === 'app_opened').every((e) => e.distinctId === userDistinctId(userKey(me)))).toBe(true);
  });

  it('rejects batches without consent, unknown event names, personal free text and bad IDs', async () => {
    const { app, events } = setup();
    const post = (payload: unknown, headers: Record<string, string> = { 'x-device-id': DEVICE }) => app.inject({ method: 'POST', url: '/v1/events', headers, payload: payload as object });
    expect((await post(batch({ consent: false }))).statusCode).toBe(400);
    expect((await post(batch({ events: [{ name: 'made_up', at: '2026-11-28T10:00:00.000Z', sessionId: SESSION }] }))).statusCode).toBe(400);
    expect((await post(batch({ events: [{ name: 'error_shown', at: '2026-11-28T10:00:00.000Z', sessionId: SESSION, props: { message: 'x'.repeat(201) } }] }))).statusCode).toBe(400);
    expect((await post(batch({ events: [{ name: 'error_shown', at: '2026-11-28T10:00:00.000Z', sessionId: SESSION, props: { Photo: 'x' } }] }))).statusCode).toBe(400);
    expect((await post(batch(), {})).statusCode).toBe(400);
    expect(events).toHaveLength(0);
  });

  it('drops events from a signed-in user who said no, even if the app sends them', async () => {
    const { app, events } = setup({ analyticsDefault: true });
    expect((await app.inject({ method: 'PUT', url: '/v1/me/consent', headers: auth, payload: { analytics: false } })).statusCode).toBe(200);
    events.length = 0;
    const r = await app.inject({ method: 'POST', url: '/v1/events', headers: { ...auth, 'x-device-id': DEVICE }, payload: batch() });
    expect(r.json()).toEqual({ accepted: 0 });
    expect(events).toHaveLength(0);
  });

  it('caps one install at 600 events an hour', async () => {
    const { app } = setup();
    const many = Array.from({ length: 50 }, () => ({ name: 'item_viewed', at: '2026-11-28T10:00:00.000Z', sessionId: SESSION }));
    const codes: number[] = [];
    for (let i = 0; i < 13; i++) codes.push((await app.inject({ method: 'POST', url: '/v1/events', headers: { 'x-device-id': DEVICE }, payload: batch({ events: many }) })).statusCode);
    expect(codes.slice(0, 12).every((c) => c === 202)).toBe(true);
    expect(codes[12]).toBe(429);
  });
});

describe('consent and server-side funnel events', () => {
  it('tracks nothing for a user who has not agreed (default off)', async () => {
    const { app, events, blobs } = setup();
    await app.inject({ method: 'PUT', url: '/v1/me/photo', headers: auth, payload: { photo: JPEG } });
    const r = await app.inject({ method: 'POST', url: '/v1/me/try-on', headers: auth, payload: { garments: [JPEG] } });
    expect(r.statusCode).toBe(200);
    expect(r.json().traceId).toBeNull();
    expect(events).toHaveLength(0);
    expect([...blobs.items.keys()].some((k) => k.startsWith('traces/'))).toBe(false);
    expect((await app.inject({ url: '/v1/me', headers: auth })).json().analyticsConsent).toBeNull();
  });

  it('after consent: funnel events with step timings, and a trace stored with its images', async () => {
    const { app, events, blobs } = setup();
    expect((await app.inject({ method: 'PUT', url: '/v1/me/consent', headers: auth, payload: { analytics: true } })).statusCode).toBe(200);
    expect(blobs.items.has(`consent/${userKey(me)}.json`)).toBe(true);
    expect((await app.inject({ url: '/v1/me', headers: auth })).json().analyticsConsent).toBe(true);

    const app_ = { 'x-app-platform': 'android', 'x-app-version': '1.2.0', 'x-session-id': SESSION };
    await app.inject({ method: 'PUT', url: '/v1/me/profile', headers: { ...auth, ...app_ }, payload: { heightCm: 178, weightKg: 70, fit: 'slim' } });
    await app.inject({ method: 'PUT', url: '/v1/me/photo', headers: { ...auth, ...app_ }, payload: { photo: JPEG } });
    const r = await app.inject({ method: 'POST', url: '/v1/me/try-on', headers: { ...auth, ...app_ }, payload: { garments: [{ images: [JPEG], title: 'Blue jeans' }], occasion: 'office' } });
    expect(r.statusCode).toBe(200);
    const traceId = r.json().traceId as string;
    expect(traceId).toMatch(/^[0-9a-f-]{36}$/);

    const names = events.map((e) => e.event);
    expect(names).toEqual(expect.arrayContaining(['consent_updated', 'profile_saved', 'photo_uploaded', 'try_on_requested', '$ai_span', '$ai_trace', 'try_on_completed']));
    const profile = events.find((e) => e.event === 'profile_saved')!;
    expect(profile.properties).toMatchObject({ has_weight: true, fit: 'slim', platform: 'android', app_version: '1.2.0', $session_id: SESSION, source: 'server' });
    expect(JSON.stringify(profile)).not.toContain('178'); // which fields, never the values
    const done = events.find((e) => e.event === 'try_on_completed')!;
    expect(done.properties).toMatchObject({ items: 1, occasion: 'office', renders: 1, decided_by: 'rules', trace_id: traceId });
    expect(done.properties).toHaveProperty('render_ms');
    expect(done.properties).toHaveProperty('decide_ms');
    expect(events.every((e) => !e.distinctId.includes('example.com'))).toBe(true);

    await new Promise((res) => setTimeout(res, 20)); // trace.json is written after the response
    const stored = [...blobs.items.keys()].filter((k) => k.startsWith(`traces/${traceId}/`)).sort();
    expect(stored).toEqual(['item-1-photo-1.jpg', 'person.jpg', 'render-1.jpg', 'trace.json'].map((n) => `traces/${traceId}/${n}`));
    const record = JSON.parse(blobs.items.get(`traces/${traceId}/trace.json`)!.toString('utf8'));
    expect(record.entries.map((e: { name: string }) => e.name)).toEqual(['plan', 'render']);
    expect(record.output).toMatchObject({ renders: 1, image: `traces/${traceId}/render-1.jpg` });
  });

  it('records a failed try-on with the reason, and closes the trace as an error', async () => {
    const { app, events, blobs } = setup({ analyticsDefault: true, failGenerate: true });
    await app.inject({ method: 'PUT', url: '/v1/me/photo', headers: auth, payload: { photo: JPEG } });
    const r = await app.inject({ method: 'POST', url: '/v1/me/try-on', headers: auth, payload: { garments: [JPEG] } });
    expect(r.statusCode).toBe(502);
    expect(events.find((e) => e.event === 'try_on_failed')!.properties).toMatchObject({ reason: 'model_error' });
    expect(events.find((e) => e.event === '$ai_trace')!.properties).toMatchObject({ $ai_is_error: true });
    expect(events.find((e) => e.event === '$ai_span' && e.properties!.$ai_span_name === 'render')!.properties).toMatchObject({ $ai_is_error: true });
    await new Promise((res) => setTimeout(res, 20));
    expect([...blobs.items.keys()].some((k) => k.endsWith('/trace.json'))).toBe(true);
  });

  it('opting out records that once and then stops all tracking', async () => {
    const { app, events } = setup({ analyticsDefault: true });
    await app.inject({ method: 'PUT', url: '/v1/me/consent', headers: auth, payload: { analytics: false } });
    expect(events.map((e) => [e.event, e.properties?.analytics])).toEqual([['consent_updated', false]]);
    await app.inject({ method: 'PUT', url: '/v1/me/photo', headers: auth, payload: { photo: JPEG } });
    expect(events).toHaveLength(1);
    expect((await app.inject({ method: 'PUT', url: '/v1/me/consent', headers: auth, payload: { analytics: 'yes' } })).statusCode).toBe(400);
  });
});
