// Product analytics and AI traces, sent to PostHog over plain HTTP (no SDK, small bundle).
// Without an API key every call is a no-op, so dev and tests need no PostHog account.
//
// Two kinds of data go out:
//   - Funnel events (sign-in, photo uploaded, try-on requested...), one per user action.
//   - AI traces: one $ai_trace per try-on, with $ai_generation (vision model calls) and
//     $ai_span (image renders) children, all carrying the same $ai_trace_id.
// Images never go to PostHog: traces carry Blob Storage paths instead (traces/<id>/...).
import { randomUUID } from 'node:crypto';

export interface AnalyticsEvent {
  event: string;
  /** Hashed user ID or hashed device ID, never an email. */
  distinctId: string;
  properties?: Record<string, unknown>;
  timestamp?: string;
}

export interface Analytics {
  readonly enabled: boolean;
  capture(e: AnalyticsEvent): void;
  /** Sends everything queued. Call before the process exits. */
  flush(): Promise<void>;
}

export const noopAnalytics: Analytics = {
  enabled: false,
  capture() { /* analytics off */ },
  async flush() { /* nothing queued */ },
};

export interface PostHogOptions {
  apiKey: string;
  /** https://us.i.posthog.com (default) or https://eu.i.posthog.com */
  host?: string;
  fetchImpl?: typeof fetch;
  /** Send when this many events are queued (default 20). */
  flushAt?: number;
  /** Send at least this often (default 5 s). 0 disables the timer (tests). */
  flushIntervalMs?: number;
  /** Oldest events are dropped beyond this, so a PostHog outage cannot exhaust memory. */
  maxQueue?: number;
  log?: { warn(o: object, m: string): void };
}

/** Largest text sent in one property; prompts and answers above this are cut. */
export const MAX_TEXT = 8000;

export function clip(s: string, max = MAX_TEXT): string {
  return s.length > max ? `${s.slice(0, max)}… [${s.length - max} more characters]` : s;
}

export class PostHogAnalytics implements Analytics {
  readonly enabled = true;
  private queue: { event: string; properties: Record<string, unknown>; timestamp: string }[] = [];
  private timer: ReturnType<typeof setInterval> | undefined;
  private sending: Promise<void> = Promise.resolve();
  private readonly host: string;

  constructor(private readonly opts: PostHogOptions) {
    this.host = (opts.host ?? 'https://us.i.posthog.com').replace(/\/$/, '');
    const every = opts.flushIntervalMs ?? 5000;
    if (every > 0) {
      this.timer = setInterval(() => { void this.flush(); }, every);
      this.timer.unref?.();
    }
  }

  capture(e: AnalyticsEvent): void {
    this.queue.push({
      event: e.event,
      properties: { ...e.properties, distinct_id: e.distinctId, $lib: 'stylist-api' },
      timestamp: e.timestamp ?? new Date().toISOString(),
    });
    const max = this.opts.maxQueue ?? 1000;
    if (this.queue.length > max) this.queue.splice(0, this.queue.length - max);
    if (this.queue.length >= (this.opts.flushAt ?? 20)) void this.flush();
  }

  flush(): Promise<void> {
    // One request at a time, so events keep their order and a slow PostHog never piles up requests.
    this.sending = this.sending.then(() => this.send());
    return this.sending;
  }

  /** Stops the timer and sends what is left. */
  async shutdown(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    await this.flush();
  }

  private async send(): Promise<void> {
    while (this.queue.length > 0) {
      const batch = this.queue.splice(0, 100);
      try {
        const res = await (this.opts.fetchImpl ?? fetch)(`${this.host}/batch/`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ api_key: this.opts.apiKey, batch }),
          signal: AbortSignal.timeout(10_000),
        });
        if (!res.ok) this.opts.log?.warn({ status: res.status, events: batch.length }, 'analytics batch rejected');
      } catch (err) {
        // Analytics must never break a request: log and drop the batch.
        this.opts.log?.warn({ err: String(err).slice(0, 200), events: batch.length }, 'analytics batch failed');
      }
    }
  }
}

export function analyticsFromEnv(env: Record<string, string | undefined>, log?: PostHogOptions['log']): Analytics {
  const key = env.POSTHOG_API_KEY ?? '';
  if (!key || key === 'unset') return noopAnalytics;
  return new PostHogAnalytics({ apiKey: key, ...(env.POSTHOG_HOST ? { host: env.POSTHOG_HOST } : {}), ...(log ? { log } : {}) });
}

// ---------- AI traces ----------

const snapshot = (v: unknown): unknown => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)) as unknown);

export interface GenerationRecord {
  name: string;
  model: string;
  provider: string;
  system: string;
  user: string;
  /** Blob paths of the images sent with the request. */
  images: string[];
  output: string;
  inputTokens?: number;
  outputTokens?: number;
  latencyMs: number;
  costUsd?: number | null;
  temperature?: number;
  maxTokens?: number;
  error?: string;
  /** Anything else worth filtering on (fallback used, attempt number...). */
  extra?: Record<string, unknown>;
}

export interface SpanRecord {
  name: string;
  input: unknown;
  output: unknown;
  latencyMs: number;
  costUsd?: number;
  error?: string;
  extra?: Record<string, unknown>;
}

export type TraceEntry =
  | ({ kind: 'generation'; id: string; at: string } & GenerationRecord)
  | ({ kind: 'span'; id: string; at: string } & SpanRecord);

export interface TraceSummary {
  id: string;
  name: string;
  distinctId: string;
  startedAt: string;
  latencyMs: number;
  input: unknown;
  output: unknown;
  error?: string;
  properties: Record<string, unknown>;
  entries: TraceEntry[];
}

/**
 * One try-on. Each generation and span is sent to analytics as it happens (so a crash still leaves
 * the earlier steps visible) and kept in memory for the full record saved next to the images.
 */
export class Trace {
  readonly id: string;
  private readonly started = Date.now();
  private readonly entries: TraceEntry[] = [];

  constructor(
    private readonly analytics: Analytics,
    readonly distinctId: string,
    readonly name: string,
    private readonly opts: { id?: string; sessionId?: string; properties?: Record<string, unknown> } = {},
  ) {
    this.id = opts.id ?? randomUUID();
  }

  private common(spanId: string, name: string): Record<string, unknown> {
    return {
      $ai_trace_id: this.id,
      $ai_span_id: spanId,
      $ai_parent_id: this.id,
      $ai_span_name: name,
      ...(this.opts.sessionId ? { $ai_session_id: this.opts.sessionId } : {}),
      ...this.opts.properties,
    };
  }

  generation(g: GenerationRecord): void {
    const id = randomUUID();
    this.entries.push({ kind: 'generation', id, at: new Date().toISOString(), ...g });
    const userContent = [g.user, ...g.images.map((p) => `[image: ${p}]`)].join('\n');
    this.analytics.capture({
      event: '$ai_generation',
      distinctId: this.distinctId,
      properties: {
        ...this.common(id, g.name),
        $ai_model: g.model,
        $ai_provider: g.provider,
        $ai_input: [{ role: 'system', content: clip(g.system) }, { role: 'user', content: clip(userContent) }],
        $ai_output_choices: g.error ? [] : [{ role: 'assistant', content: clip(g.output) }],
        $ai_latency: g.latencyMs / 1000,
        ...(g.inputTokens !== undefined ? { $ai_input_tokens: g.inputTokens } : {}),
        ...(g.outputTokens !== undefined ? { $ai_output_tokens: g.outputTokens } : {}),
        // The provider reports the real cost (OpenRouter); keep it instead of PostHog's estimate.
        ...(typeof g.costUsd === 'number' ? { $ai_total_cost_usd: g.costUsd, $ai_cost_passthrough: true } : {}),
        ...(g.temperature !== undefined ? { $ai_temperature: g.temperature } : {}),
        ...(g.maxTokens !== undefined ? { $ai_max_tokens: g.maxTokens } : {}),
        $ai_is_error: Boolean(g.error),
        ...(g.error ? { $ai_error: g.error } : {}),
        images: g.images,
        ...g.extra,
      },
    });
  }

  span(input: SpanRecord): void {
    // Copied now: callers often keep changing the objects they pass (a notes list, a decision).
    const s = { ...input, input: snapshot(input.input), output: snapshot(input.output) };
    const id = randomUUID();
    this.entries.push({ kind: 'span', id, at: new Date().toISOString(), ...s });
    this.analytics.capture({
      event: '$ai_span',
      distinctId: this.distinctId,
      properties: {
        ...this.common(id, s.name),
        $ai_input_state: s.input,
        $ai_output_state: s.output,
        $ai_latency: s.latencyMs / 1000,
        ...(s.costUsd !== undefined ? { cost_usd: s.costUsd } : {}),
        $ai_is_error: Boolean(s.error),
        ...(s.error ? { $ai_error: s.error } : {}),
        ...s.extra,
      },
    });
  }

  /** Closes the trace; returns the full record for storage. */
  end(given: { input: unknown; output: unknown; error?: string; properties?: Record<string, unknown> }): TraceSummary {
    const r = { ...given, input: snapshot(given.input), output: snapshot(given.output) };
    const latencyMs = Date.now() - this.started;
    const properties = { ...this.opts.properties, ...r.properties };
    this.analytics.capture({
      event: '$ai_trace',
      distinctId: this.distinctId,
      properties: {
        $ai_trace_id: this.id,
        $ai_span_name: this.name,
        ...(this.opts.sessionId ? { $ai_session_id: this.opts.sessionId } : {}),
        $ai_input_state: r.input,
        $ai_output_state: r.output,
        $ai_latency: latencyMs / 1000,
        $ai_is_error: Boolean(r.error),
        ...(r.error ? { $ai_error: r.error } : {}),
        ...properties,
      },
    });
    return {
      id: this.id, name: this.name, distinctId: this.distinctId,
      startedAt: new Date(this.started).toISOString(), latencyMs,
      input: r.input, output: r.output, ...(r.error ? { error: r.error } : {}), properties, entries: [...this.entries],
    };
  }
}
