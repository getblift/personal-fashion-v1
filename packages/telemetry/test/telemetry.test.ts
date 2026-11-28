import { describe, expect, it } from 'vitest';
import { analyticsFromEnv, clip, noopAnalytics, PostHogAnalytics, Trace } from '../src/index.js';

function fakeFetch(status = 200) {
  const bodies: { api_key: string; batch: { event: string; properties: Record<string, unknown>; timestamp: string }[] }[] = [];
  const urls: string[] = [];
  const f = (async (url: string, init: RequestInit) => {
    urls.push(url);
    bodies.push(JSON.parse(String(init.body)));
    return new Response('{}', { status });
  }) as unknown as typeof fetch;
  return { f, bodies, urls };
}

describe('PostHog client', () => {
  it('is off without an API key', () => {
    expect(analyticsFromEnv({})).toBe(noopAnalytics);
    expect(analyticsFromEnv({ POSTHOG_API_KEY: 'unset' })).toBe(noopAnalytics);
    expect(analyticsFromEnv({ POSTHOG_API_KEY: 'phc_x' }).enabled).toBe(true);
  });

  it('batches events to /batch/ with the distinct ID inside the properties', async () => {
    const { f, bodies, urls } = fakeFetch();
    const a = new PostHogAnalytics({ apiKey: 'phc_test', host: 'https://eu.i.posthog.com/', fetchImpl: f, flushIntervalMs: 0 });
    a.capture({ event: 'photo_uploaded', distinctId: 'u_1', properties: { bytes: 5 } });
    a.capture({ event: 'try_on_completed', distinctId: 'u_1', timestamp: '2026-11-28T10:00:00.000Z' });
    await a.flush();
    expect(urls).toEqual(['https://eu.i.posthog.com/batch/']);
    expect(bodies[0]!.api_key).toBe('phc_test');
    expect(bodies[0]!.batch.map((e) => e.event)).toEqual(['photo_uploaded', 'try_on_completed']);
    expect(bodies[0]!.batch[0]!.properties).toMatchObject({ distinct_id: 'u_1', bytes: 5 });
    expect(bodies[0]!.batch[1]!.timestamp).toBe('2026-11-28T10:00:00.000Z');
  });

  it('sends on its own once flushAt events are queued', async () => {
    const { f, bodies } = fakeFetch();
    const a = new PostHogAnalytics({ apiKey: 'k', fetchImpl: f, flushAt: 2, flushIntervalMs: 0 });
    a.capture({ event: 'a', distinctId: 'x' });
    expect(bodies).toHaveLength(0);
    a.capture({ event: 'b', distinctId: 'x' });
    await a.flush();
    expect(bodies[0]!.batch).toHaveLength(2);
  });

  it('never throws when PostHog is down, and drops the oldest events past the queue limit', async () => {
    const warnings: string[] = [];
    const down = (async () => { throw new Error('connection refused'); }) as unknown as typeof fetch;
    const a = new PostHogAnalytics({ apiKey: 'k', fetchImpl: down, flushIntervalMs: 0, flushAt: 1000, maxQueue: 3, log: { warn: (_o, m) => warnings.push(m) } });
    for (const e of ['1', '2', '3', '4', '5']) a.capture({ event: e, distinctId: 'x' });
    await expect(a.flush()).resolves.toBeUndefined();
    expect(warnings).toEqual(['analytics batch failed']);

    const { f, bodies } = fakeFetch();
    const b = new PostHogAnalytics({ apiKey: 'k', fetchImpl: f, flushIntervalMs: 0, flushAt: 1000, maxQueue: 3 });
    for (const e of ['1', '2', '3', '4', '5']) b.capture({ event: e, distinctId: 'x' });
    await b.flush();
    expect(bodies[0]!.batch.map((e) => e.event)).toEqual(['3', '4', '5']);
  });

  it('cuts very long text', () => {
    expect(clip('abc', 10)).toBe('abc');
    expect(clip('a'.repeat(20), 10)).toBe(`${'a'.repeat(10)}… [10 more characters]`);
  });
});

describe('Trace', () => {
  it('sends generations and spans as PostHog AI events under one trace ID', () => {
    const events: { event: string; properties?: Record<string, unknown> }[] = [];
    const t = new Trace({ enabled: true, capture: (e) => events.push(e), flush: async () => undefined }, 'u_1', 'try-on', {
      sessionId: 's-1', properties: { platform: 'ios' },
    });
    t.generation({ name: 'decide', model: 'm', provider: 'openrouter', system: 'sys', user: 'hello', images: ['traces/x/person.jpg'], output: '{"a":1}', latencyMs: 1500, costUsd: 0.001, inputTokens: 10, outputTokens: 5 });
    t.span({ name: 'render', input: { prompt: 'p' }, output: { image: 'traces/x/render-1.jpg' }, latencyMs: 20_000, costUsd: 0.07 });
    const summary = t.end({ input: { items: 1 }, output: { ok: true } });

    expect(events.map((e) => e.event)).toEqual(['$ai_generation', '$ai_span', '$ai_trace']);
    expect(events[0]!.properties).toMatchObject({
      $ai_trace_id: t.id, $ai_parent_id: t.id, $ai_session_id: 's-1', $ai_span_name: 'decide', $ai_model: 'm',
      $ai_latency: 1.5, $ai_total_cost_usd: 0.001, $ai_cost_passthrough: true, $ai_input_tokens: 10, platform: 'ios',
      $ai_input: [{ role: 'system', content: 'sys' }, { role: 'user', content: 'hello\n[image: traces/x/person.jpg]' }],
      $ai_output_choices: [{ role: 'assistant', content: '{"a":1}' }],
    });
    expect(events[1]!.properties).toMatchObject({ $ai_latency: 20, cost_usd: 0.07, $ai_output_state: { image: 'traces/x/render-1.jpg' } });
    expect(events[2]!.properties).toMatchObject({ $ai_trace_id: t.id, $ai_span_name: 'try-on', $ai_is_error: false });
    expect(summary.entries.map((e) => e.kind)).toEqual(['generation', 'span']);
    expect(summary).toMatchObject({ id: t.id, distinctId: 'u_1', properties: { platform: 'ios' } });
  });

  it('records a step as it was at that moment, even if the caller changes the object later', () => {
    const events: { properties?: Record<string, unknown> }[] = [];
    const t = new Trace({ enabled: true, capture: (e) => events.push(e), flush: async () => undefined }, 'u_1', 'try-on');
    const notes = ['a'];
    t.span({ name: 'plan', input: null, output: { notes }, latencyMs: 0 });
    notes.push('added later');
    expect(events[0]!.properties!.$ai_output_state).toEqual({ notes: ['a'] });
    expect(t.end({ input: null, output: null }).entries[0]).toMatchObject({ output: { notes: ['a'] } });
  });
});
