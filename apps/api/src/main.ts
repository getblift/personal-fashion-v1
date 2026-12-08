import { createPool, isDatabaseConfigured } from '@stylist/db';
import { AzureOpenAIReasoner, FluxImageGenerator, managedIdentityTokenProvider, OpenRouterReasoner } from '@stylist/model-gateway';
import { analyticsFromEnv } from '@stylist/telemetry';
import { HttpVisionClient, limitsFromEnv } from './identity.js';
import { MemoryClipStore, PgClipStore } from './clips.js';
import { resolveProduct } from './products.js';
import { affiliateConfigFromEnv, MemoryAffiliateStore, PgAffiliateStore } from './affiliate.js';
import { googleVerifier } from './auth.js';
import { AzureBlobStore } from './blob.js';
import { buildServer } from './server.js';

const url = process.env.DATABASE_URL;
const pool = isDatabaseConfigured(url) ? createPool(url) : null;
const foundry = process.env.FOUNDRY_ENDPOINT;
const hasIdentity = Boolean(process.env.IDENTITY_ENDPOINT);
const tokens = managedIdentityTokenProvider();
const generator = foundry && hasIdentity ? new FluxImageGenerator({ endpoint: foundry, tokenProvider: tokens }) : null;
const account = process.env.STORAGE_ACCOUNT;
const blobs = account && hasIdentity ? new AzureBlobStore(account, tokens) : null;
const accessCode = process.env.TRY_ACCESS_CODE ?? '';
const maxGarments = Number(process.env.TRY_MAX_GARMENTS ?? 3);
// Vision model for the decision and check steps.
// - LLM_PROVIDER=azure: an Azure OpenAI deployment (AZURE_OPENAI_ENDPOINT, AZURE_OPENAI_DEPLOYMENT),
//   signed in with the managed identity. One retry on throttling or a dropped connection.
// - otherwise OpenRouter (LLM_API_KEY). Free models: the body-reading decision call took over 30 s
//   live (31 Oct), so allow 75 s; no provider-level retry, because the pipeline moves on to the
//   next model and then falls back to title rules.
const llmKey = process.env.LLM_API_KEY ?? '';
const azureLlm = process.env.LLM_PROVIDER === 'azure' ? process.env.AZURE_OPENAI_ENDPOINT ?? '' : '';
const reasoner = azureLlm && hasIdentity
  ? new AzureOpenAIReasoner({ endpoint: azureLlm, tokenProvider: tokens, timeoutMs: 75_000, maxRetries: 1 })
  : llmKey && llmKey !== 'unset' && process.env.LLM_PROVIDER !== 'azure'
    ? new OpenRouterReasoner({ apiKey: llmKey, appName: 'Stylist', timeoutMs: 75_000, maxRetries: 0, ...(process.env.LLM_BASE_URL ? { baseUrl: process.env.LLM_BASE_URL } : {}) })
    : null;
// PostHog: off without POSTHOG_API_KEY. Users who have not chosen are tracked only where
// ANALYTICS_DEFAULT=on (dev); everywhere else tracking starts when the user agrees.
const analytics = analyticsFromEnv(process.env, { warn: (o, m) => console.warn(JSON.stringify({ ...o, msg: m })) });
const analyticsDefault = process.env.ANALYTICS_DEFAULT === 'on';
// Identity check sidecar (apps/vision). Without VISION_URL try-ons run as before (no measuring, no refusal).
const vision = process.env.VISION_URL ? new HttpVisionClient(process.env.VISION_URL) : null;
const pipeline = {
  generator,
  reasoner,
  check: process.env.TRY_CHECK !== 'off',
  maxRetries: Number(process.env.TRY_MAX_RETRIES ?? 1),
  mode: process.env.TRY_MODE === 'per-item' ? 'per-item' as const : 'oneshot' as const,
  vision,
  identityLimits: limitsFromEnv(process.env),
  strict: vision !== null && process.env.IDENTITY_STRICT !== 'off',
};
const app = buildServer({
  pool,
  version: process.env.GIT_SHA ?? 'dev',
  tryOn: {
    ...pipeline,
    accessCode,
    dailyLimit: Number(process.env.TRY_DAILY_LIMIT ?? 30),
    maxGarments,
  },
  me: {
    // GOOGLE_CLIENT_IDS: comma-separated OAuth client IDs whose ID tokens the mobile app may send.
    verifier: googleVerifier(fetch, undefined, { clientIds: (process.env.GOOGLE_CLIENT_IDS ?? '').split(',') }),
    allowedEmails: process.env.ALLOWED_EMAILS ?? '',
    accessCode,
    blobs,
    ...pipeline,
    maxGarments,
    analytics,
    analyticsDefault,
    // Without a database the tray is kept in memory (dev only; lost on restart).
    clips: { store: pool ? new PgClipStore(pool) : new MemoryClipStore(), readPage: (url) => resolveProduct(url) },
  },
  affiliate: {
    config: affiliateConfigFromEnv(process.env),
    // Without a database, clicks are kept in memory (dev only; lost on restart).
    store: pool ? new PgAffiliateStore(pool) : new MemoryAffiliateStore(),
    publicUrl: process.env.PUBLIC_URL ?? `http://localhost:${process.env.PORT ?? 8080}`,
  },
  products: {},
  modelTryOn: { ...pipeline, blobs, maxGarments },
});

const port = Number(process.env.PORT ?? 8080);
await app.listen({ host: '0.0.0.0', port });

// Container Apps sends SIGTERM before stopping a replica: finish in-flight requests, then exit.
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    app.log.info({ signal }, 'shutting down');
    void app.close()
      .then(() => analytics.flush())
      .then(() => pool?.end())
      .then(() => process.exit(0))
      .catch(() => process.exit(1));
  });
}
