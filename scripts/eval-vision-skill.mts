// Garment extraction: the vision skill's prompt against a plain one, on items with known answers.
//   tsx scripts/eval-vision-skill.mts <items folder> [deployment] [repeats]
// Needs `az login` (Azure OpenAI, managed by our Foundry resource). Prints accuracy per field,
// how often repeated runs agree exactly, and cost.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AzureOpenAIReasoner } from '../packages/model-gateway/src/index.ts';
import { extractGarment, extractGarmentStable } from '../apps/api/src/vision-skill/extract.ts';

const [dir, deployment = 'vision-check', rep = '3'] = process.argv.slice(2);
if (!dir) throw new Error('usage: eval-vision-skill.mts <items folder> [deployment] [repeats]');
const repeats = Number(rep);
const endpoint = process.env.AZURE_OPENAI_ENDPOINT ?? 'https://1996shivankursharma-162-resource.openai.azure.com/';
const tokenProvider = async () => execFileSync('az', ['account', 'get-access-token', '--resource', 'https://cognitiveservices.azure.com', '--query', 'accessToken', '-o', 'tsv'], { encoding: 'utf8' }).trim();
const r = new AzureOpenAIReasoner({ endpoint, tokenProvider, timeoutMs: 120_000, maxRetries: 2 });
const evals = JSON.parse(readFileSync(new URL('../apps/api/src/vision-skill/evals/garments.json', import.meta.url), 'utf8')) as {
  items: { id: string; title: string; expect: Record<string, string[]> }[];
};

// The "plain" prompt: what one would write first. Free text fields, normalised loosely when scoring.
const PLAIN_SYSTEM = 'You are a fashion expert. Describe the clothing item in the photo. Answer only with JSON.';
const PLAIN_SCHEMA = {
  name: 'garment', schema: {
    type: 'object', additionalProperties: false,
    properties: Object.fromEntries(['category', 'type', 'colour', 'pattern', 'sleeve', 'neckline', 'length', 'fit', 'fabric_look', 'closure'].map((k) => [k, { type: 'string' }])),
    required: ['category', 'type', 'colour', 'pattern', 'sleeve', 'neckline', 'length', 'fit', 'fabric_look', 'closure'],
  },
};
const loose = (got: string, want: string) => {
  const g = got.toLowerCase();
  const w = want.toLowerCase();
  return g === w || g.includes(w) || (w === 'full' && /long/.test(g)) || (w === 'not applicable' && /(n\/a|none|not applicable)/.test(g));
};

type Answer = Record<string, string>;
async function run(mode: 'plain' | 'skill' | 'skill x3', id: string, title: string): Promise<{ a: Answer | null; cost: number }> {
  const image = { kind: 'base64' as const, mediaType: 'image/jpeg' as const, data: readFileSync(join(dir!, `${id}.jpg`)).toString('base64') };
  try {
    if (mode !== 'plain') {
      const { facts, costUsd } = mode === 'skill'
        ? await extractGarment(r, deployment, [image], title, { reasoningEffort: 'low' })
        : await extractGarmentStable(r, deployment, [image], title, { reasoningEffort: 'low', samples: 3 });
      return { a: facts as unknown as Answer | null, cost: costUsd };
    }
    const out = await r.reason({ model: deployment, system: PLAIN_SYSTEM, user: `Product title: ${title}`, images: [image], jsonSchema: PLAIN_SCHEMA, maxOutputTokens: 800, reasoningEffort: 'low' });
    return { a: out.json as Answer, cost: out.usage.costUsd ?? 0 };
  } catch {
    return { a: null, cost: 0 };
  }
}

for (const mode of (process.env.MODES ?? 'plain,skill,skill x3').split(',') as ('plain' | 'skill' | 'skill x3')[]) {
  const field: Record<string, [number, number]> = {};
  let exactRepeat = 0;
  let cost = 0;
  let invalid = 0;
  const misses: string[] = [];
  await Promise.all(evals.items.map(async (it) => {
    const answers = await Promise.all(Array.from({ length: repeats }, () => run(mode, it.id, it.title)));
    cost += answers.reduce((s, x) => s + x.cost, 0);
    for (const { a } of answers) {
      if (!a) { invalid++; continue; }
      for (const [k, want] of Object.entries(it.expect)) {
        const got = String(a[k] ?? '');
        const ok = mode !== 'plain' ? want.includes(got) : want.some((w) => loose(got, w));
        const f = (field[k] ??= [0, 0]);
        f[0] += ok ? 1 : 0; f[1]++;
        if (!ok) misses.push(`${it.id}.${k}: "${got}" (want ${want.join('/')})`);
      }
    }
    const scored = answers.filter((x) => x.a).map((x) => JSON.stringify(Object.keys(it.expect).map((k) => x.a![k])));
    if (scored.length === repeats && new Set(scored).size === 1) exactRepeat++;
  }));
  const tot = Object.values(field).reduce((s, [ok, n]) => [s[0] + ok, s[1] + n], [0, 0]);
  console.log(`\n${mode.toUpperCase()} prompt: ${tot[0]}/${tot[1]} fields right (${Math.round((100 * tot[0]) / tot[1])}%), identical answers on all ${repeats} runs for ${exactRepeat}/${evals.items.length} items, ${invalid} unusable answers, $${(cost / (evals.items.length * repeats)).toFixed(4)} per item`);
  console.log('  ' + Object.entries(field).map(([k, [ok, n]]) => `${k} ${ok}/${n}`).join(' | '));
  const uniq = [...new Set(misses)];
  console.log(`  misses (${misses.length}):\n    ` + uniq.slice(0, 25).join('\n    '));
}
