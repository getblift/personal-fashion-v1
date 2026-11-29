// Azure OpenAI adapter (Foundry, OpenAI v1 chat completions), signed in with the app's managed
// identity: no API key to store or rotate. Differs from OpenRouter in three ways that matter here:
// one deployment per call (no fallback list), reasoning models take `max_completion_tokens` and
// `reasoning_effort` and reject `temperature`, and the response carries no cost, so cost is worked
// out from token counts and the price list below.
import type { TokenProvider } from './azure-identity.js';
import { classify } from './openrouter.js';
import { ModelError, type ImageInput, type Reasoner, type ReasonRequest, type ReasonResult } from './types.js';

export interface AzureOpenAIOptions {
  /** Resource endpoint, e.g. https://<resource>.openai.azure.com/ (the /openai/v1 path is added). */
  endpoint: string;
  tokenProvider: TokenProvider;
  timeoutMs?: number;
  maxRetries?: number;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * USD per 1M tokens (input, output), Global Standard, from Azure's retail price list (29 Nov 2026).
 * Keyed by the model name Azure reports (deployment names are ours and can be anything).
 */
export const AZURE_PRICES: Record<string, [number, number]> = {
  'gpt-6.1-terra': [1, 5],
  'gpt-6.2-sol': [2, 10],
  'gpt-6.2-astra': [8, 40],
  'gpt-6-luna': [0.1, 0.5],
  'gpt-5-mini': [0.25, 2],
  'gpt-5-nano': [0.05, 0.4],
  'gpt-4.1-mini': [0.4, 1.6],
};

/** Price for a reported model name such as "gpt-5-mini-2025-08-07"; null when unknown. */
export function azureCostUsd(model: string, inputTokens: number, outputTokens: number): number | null {
  const key = Object.keys(AZURE_PRICES).sort((a, b) => b.length - a.length).find((k) => model.startsWith(k));
  if (!key) return null;
  const [i, o] = AZURE_PRICES[key]!;
  return (inputTokens * i + outputTokens * o) / 1e6;
}

interface ChatResponse {
  model?: string;
  choices?: { finish_reason?: string | null; message?: { content?: string | null; refusal?: string | null } }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
  error?: { message?: string; code?: string | number };
}

function imagePart(img: ImageInput): { type: 'image_url'; image_url: { url: string; detail: 'high' } } {
  const url = img.kind === 'url' ? img.url : `data:${img.mediaType};base64,${img.data}`;
  // High detail: the check looks for small things (a belt buckle, a bangle, an earring).
  return { type: 'image_url', image_url: { url, detail: 'high' } };
}

export class AzureOpenAIReasoner implements Reasoner {
  readonly provider = 'azure-openai';
  private readonly url: string;
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly opts: AzureOpenAIOptions) {
    if (!opts.endpoint) throw new ModelError('Azure OpenAI endpoint is not set', 'auth', false);
    this.url = `${opts.endpoint.replace(/\/$/, '')}/openai/v1/chat/completions`;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  async reason(req: ReasonRequest, signal?: AbortSignal): Promise<ReasonResult> {
    // fallbackModels are ignored: a deployment has its own quota, and one is enough.
    const body = {
      model: req.model,
      messages: [
        { role: 'system', content: req.system },
        { role: 'user', content: [{ type: 'text', text: req.user }, ...(req.images ?? []).map(imagePart)] },
      ],
      ...(req.reasoningEffort ? { reasoning_effort: req.reasoningEffort } : {}),
      // Reasoning tokens count against this budget, so leave room for them.
      max_completion_tokens: Math.max(req.maxOutputTokens ?? 1024, 4096),
      ...(req.jsonSchema
        ? { response_format: { type: 'json_schema', json_schema: { name: req.jsonSchema.name, strict: true, schema: req.jsonSchema.schema } } }
        : {}),
    };

    const maxRetries = this.opts.maxRetries ?? 2;
    for (let attempt = 0; ; attempt++) {
      const started = Date.now();
      const timeout = AbortSignal.timeout(this.opts.timeoutMs ?? 60_000);
      const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
      let res: Response;
      try {
        const token = await this.opts.tokenProvider('https://cognitiveservices.azure.com');
        res = await this.fetchImpl(this.url, {
          method: 'POST',
          signal: combined,
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          body: JSON.stringify(body),
        });
      } catch (err) {
        if (err instanceof ModelError) throw err;
        const isTimeout = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
        if (attempt < maxRetries && !signal?.aborted) { await this.sleep(backoff(attempt)); continue; }
        throw new ModelError(isTimeout ? 'model call timed out' : `network error: ${String(err)}`, isTimeout ? 'timeout' : 'unavailable', true);
      }

      if (res.ok) {
        const data = (await res.json()) as ChatResponse;
        if (data.error) throw classify(Number(data.error.code) || 500, data.error.message ?? 'provider error');
        const choice = data.choices?.[0];
        const text = choice?.message?.content ?? '';
        if (text.trim() === '') {
          throw new ModelError(
            `empty answer from ${data.model ?? req.model} (finish_reason=${choice?.finish_reason ?? 'unknown'}${choice?.message?.refusal ? `, refusal: ${choice.message.refusal}` : ''})`,
            'invalid_output', false);
        }
        let json: unknown | null = null;
        if (req.jsonSchema) {
          try { json = JSON.parse(text); } catch { throw new ModelError('model did not return valid JSON', 'invalid_output', false); }
        }
        const model = data.model ?? req.model;
        const inputTokens = data.usage?.prompt_tokens ?? 0;
        const outputTokens = data.usage?.completion_tokens ?? 0;
        return {
          text, json, model, latencyMs: Date.now() - started,
          usage: { inputTokens, outputTokens, costUsd: azureCostUsd(model, inputTokens, outputTokens) },
        };
      }

      const message = await res.text().catch(() => '');
      // Azure's content filter answers 400 with code content_filter: not retryable, say so plainly.
      const err = /content_filter/.test(message)
        ? new ModelError(`blocked by Azure content filter: ${message.slice(0, 200)}`, 'bad_request', false, res.status)
        : classify(res.status, message.slice(0, 300));
      if (err.retryable && attempt < maxRetries) {
        const retryAfter = Number(res.headers.get('retry-after'));
        await this.sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : backoff(attempt));
        continue;
      }
      throw err;
    }
  }
}

function backoff(attempt: number): number {
  return Math.min(8_000, 500 * 2 ** attempt);
}
