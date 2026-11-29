// Calibration run for the identity check: real try-ons on a folder of test people, every render and
// every measurement saved, so the tolerances in apps/api/src/identity.ts can be set from data.
//
//   VISION_URL=http://127.0.0.1:8090 FOUNDRY_ENDPOINT=https://<resource>.cognitiveservices.azure.com/ \
//   OPENROUTER_KEY_FILE=/root/.stylist-secrets/openrouter \
//   node_modules/.bin/tsx scripts/eval-identity.mts <set folder> <looks.json> <output folder>
//
// <set folder> has people/*.jpg and items/*.jpg. looks.json: [{"people": ["p01"], "items": ["i01-x", "i04-y"]}].
// Uses `az account get-access-token` for FLUX on Azure Foundry. Spends real money: ~$0.05-0.10 per render.
// Use synthetic or consenting people only.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FluxImageGenerator, OpenRouterReasoner } from '../packages/model-gateway/src/index.ts';
import { Trace, type AnalyticsEvent } from '../packages/telemetry/src/index.ts';
import { HttpVisionClient } from '../apps/api/src/identity.ts';
import { AccuracyError, runTryOn } from '../apps/api/src/pipeline.ts';

const [setDir, looksFile, outDir] = process.argv.slice(2);
if (!setDir || !looksFile || !outDir) throw new Error('usage: eval-identity.mts <set> <looks.json> <out>');
const looks = JSON.parse(readFileSync(looksFile, 'utf8')) as { people: string[]; items: string[] }[];

let token = { value: '', until: 0 };
const tokenProvider = async () => {
  if (Date.now() < token.until) return token.value;
  const value = execFileSync('az', ['account', 'get-access-token', '--resource', 'https://cognitiveservices.azure.com', '--query', 'accessToken', '-o', 'tsv'], { encoding: 'utf8' }).trim();
  token = { value, until: Date.now() + 30 * 60_000 };
  return value;
};
const generator = new FluxImageGenerator({ endpoint: process.env.FOUNDRY_ENDPOINT!, tokenProvider });
const reasoner = new OpenRouterReasoner({ apiKey: readFileSync(process.env.OPENROUTER_KEY_FILE!, 'utf8').trim(), appName: 'Stylist eval', timeoutMs: 75_000, maxRetries: 0 });
const vision = new HttpVisionClient(process.env.VISION_URL ?? 'http://127.0.0.1:8090', fetch, 60_000);

const jobs = looks.flatMap((l) => l.people.map((p) => ({ person: p, items: l.items })));
const rows: Record<string, unknown>[] = [];

async function one(job: { person: string; items: string[] }) {
  const id = `${job.person}__${job.items.join('+')}`;
  const dir = join(outDir!, id);
  mkdirSync(dir, { recursive: true });
  const spans: AnalyticsEvent[] = [];
  const trace = new Trace({ enabled: true, capture: (e) => { spans.push(e); }, flush: async () => undefined }, 'eval', 'try-on');
  const media = (name: string, b: Buffer) => { writeFileSync(join(dir, name), b); return name; };
  const person = readFileSync(join(setDir!, 'people', `${job.person}.jpg`));
  const garments = job.items.map((i) => ({ images: [readFileSync(join(setDir!, 'items', `${i}.jpg`))], title: i.split('-').slice(1).join(' ') }));
  const started = Date.now();
  let row: Record<string, unknown> = { id, person: job.person, items: job.items.join('+') };
  try {
    const r = await runTryOn({ generator, reasoner, check: true, maxRetries: 1, vision, strict: true, trace, media }, person, garments, { note: '' });
    writeFileSync(join(dir, 'final.jpg'), r.image);
    row = { ...row, outcome: 'shown', renders: r.renders, cost: r.estimatedCostUsd, refPx: r.referencePixels };
  } catch (err) {
    row = { ...row, outcome: err instanceof AccuracyError ? 'refused' : 'error', renders: (err as AccuracyError).renders ?? null, cost: (err as AccuracyError).costUsd ?? null, error: String(err).slice(0, 300) };
  }
  const identity = spans.filter((s) => s.properties?.$ai_span_name === 'identity').map((s) => (s.properties!.$ai_output_state as { verdict: unknown; report: unknown }));
  const checks = spans.filter((s) => s.properties?.$ai_span_name === 'check').map((s) => ({ model: s.properties!.$ai_model, out: s.properties!.$ai_output_choices, err: s.properties!.$ai_error ?? null }));
  writeFileSync(join(dir, 'spans.json'), JSON.stringify({ identity, checks }, null, 2));
  row = { ...row, seconds: Math.round((Date.now() - started) / 1000), attempts: identity };
  rows.push(row);
  console.log(id, row.outcome, row.renders, row.seconds + 's');
}

const queue = [...jobs];
await Promise.all([0, 1].map(async () => { while (queue.length) await one(queue.shift()!); }));
writeFileSync(join(outDir!, 'results.json'), JSON.stringify(rows, null, 2));
console.log('done', rows.length);
