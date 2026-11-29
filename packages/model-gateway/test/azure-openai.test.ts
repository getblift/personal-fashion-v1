// Uses a fake fetch and a fake token: no network, no Azure, no cost.
import { describe, expect, it } from 'vitest';
import { AzureOpenAIReasoner, azureCostUsd, checkModels, ModelError, planModels } from '../src/index.js';

type Call = { url: string; init: RequestInit };

function fakeFetch(responses: Array<() => Response>) {
  const calls: Call[] = [];
  const impl = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const next = responses.shift();
    if (!next) throw new Error('no more fake responses');
    return next();
  }) as unknown as typeof fetch;
  return { impl, calls };
}

const ok = (content: string, model = 'gpt-6.1-terra-2026-10-26') => () =>
  new Response(JSON.stringify({ model, choices: [{ message: { content } }], usage: { prompt_tokens: 7000, completion_tokens: 600 } }),
    { status: 200, headers: { 'content-type': 'application/json' } });

const tokens: string[] = [];
const tokenProvider = async (resource: string) => { tokens.push(resource); return 'tok-1'; };
const noSleep = async () => undefined;

describe('AzureOpenAIReasoner', () => {
  it('calls the v1 endpoint with the managed-identity token and reasoning-model parameters, and prices the tokens', async () => {
    const f = fakeFetch([ok('{"ok":true}')]);
    const r = new AzureOpenAIReasoner({ endpoint: 'https://res.openai.azure.com/', tokenProvider, fetchImpl: f.impl, sleep: noSleep });
    const out = await r.reason({
      model: 'vision-check', fallbackModels: ['ignored'], system: 'sys', user: 'look',
      images: [{ kind: 'base64', mediaType: 'image/jpeg', data: 'AAAA' }],
      reasoningEffort: 'low', temperature: 0, maxOutputTokens: 600,
      jsonSchema: { name: 'check', schema: { type: 'object' } },
    });
    expect(f.calls[0]!.url).toBe('https://res.openai.azure.com/openai/v1/chat/completions');
    expect((f.calls[0]!.init.headers as Record<string, string>).authorization).toBe('Bearer tok-1');
    expect(tokens.at(-1)).toBe('https://cognitiveservices.azure.com');
    const body = JSON.parse(String(f.calls[0]!.init.body));
    expect(body).toMatchObject({ model: 'vision-check', reasoning_effort: 'low', max_completion_tokens: 4096 });
    expect(body).not.toHaveProperty('temperature');
    expect(body).not.toHaveProperty('models');
    expect(body.messages[1].content[1]).toEqual({ type: 'image_url', image_url: { url: 'data:image/jpeg;base64,AAAA', detail: 'high' } });
    expect(body.response_format.json_schema).toMatchObject({ name: 'check', strict: true });
    expect(out.json).toEqual({ ok: true });
    expect(out.usage.costUsd).toBeCloseTo((7000 * 1 + 600 * 5) / 1e6, 10);
  });

  it('retries throttling once, and does not retry a content-filter refusal', async () => {
    const f = fakeFetch([
      () => new Response('slow down', { status: 429, headers: { 'retry-after': '1' } }),
      ok('fine'),
      () => new Response('{"error":{"code":"content_filter","message":"filtered"}}', { status: 400 }),
    ]);
    const r = new AzureOpenAIReasoner({ endpoint: 'https://res.openai.azure.com', tokenProvider, fetchImpl: f.impl, sleep: noSleep, maxRetries: 1 });
    expect((await r.reason({ model: 'm', system: 's', user: 'u' })).text).toBe('fine');
    await expect(r.reason({ model: 'm', system: 's', user: 'u' })).rejects.toMatchObject({ kind: 'bad_request', retryable: false });
    expect(f.calls).toHaveLength(3);
  });

  it('reports an empty answer instead of returning nothing', async () => {
    const f = fakeFetch([ok('')]);
    const r = new AzureOpenAIReasoner({ endpoint: 'https://res.openai.azure.com', tokenProvider, fetchImpl: f.impl, sleep: noSleep });
    await expect(r.reason({ model: 'm', system: 's', user: 'u' })).rejects.toBeInstanceOf(ModelError);
  });

  it('prices known models by the name Azure reports, and returns null for unknown ones', () => {
    expect(azureCostUsd('gpt-5-mini-2025-08-07', 1e6, 1e6)).toBe(2.25);
    expect(azureCostUsd('gpt-6.2-astra', 1e6, 0)).toBe(8);
    expect(azureCostUsd('something-else', 1, 1)).toBeNull();
  });

  it('uses the one Azure deployment for every step unless a step names its own', () => {
    expect(planModels({ LLM_PROVIDER: 'azure', AZURE_OPENAI_DEPLOYMENT: 'terra' })).toEqual({ model: 'terra', fallbackModels: [] });
    expect(checkModels({ LLM_PROVIDER: 'azure' })).toEqual({ model: 'vision-check', fallbackModels: [] });
    expect(checkModels({ LLM_PROVIDER: 'azure', LLM_MODELS_CHECK: 'astra' }).model).toBe('astra');
  });
});
