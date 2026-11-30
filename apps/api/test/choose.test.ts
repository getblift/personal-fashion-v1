import { describe, expect, it } from 'vitest';
import type { Reasoner, ReasonRequest } from '@stylist/model-gateway';
import { chooseFor, describePerson, type Candidate } from '../src/choose.js';

const img = (data: string) => ({ kind: 'base64' as const, mediaType: 'image/jpeg' as const, data });
const items: Candidate[] = [{ id: 'navy', image: img('N') }, { id: 'mustard', image: img('M') }, { id: 'white', image: img('W') }];

/** Scores by the item photo; each item has a queue of scores so repeats can differ. */
function fake(scores: Record<string, (number | Error)[]>) {
  const reqs: ReasonRequest[] = [];
  const r: Reasoner = {
    provider: 'fake',
    async reason(req) {
      reqs.push(req);
      const key = (req.images![0] as { data: string }).data;
      const id = { N: 'navy', M: 'mustard', W: 'white' }[key]!;
      const next = scores[id]!.shift()!;
      if (next instanceof Error) throw next;
      return { text: '', json: { score: next, reason: `${id} ${next}` }, model: 'm', latencyMs: 1, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0.001 } };
    },
  };
  return { r, reqs };
}

describe('chooseFor', () => {
  it('scores each item on its own (one image per call), several times, and names a winner that beats the noise', async () => {
    const f = fake({ navy: [8, 8, 7], mustard: [6, 6, 7], white: [4, 5, 4] });
    const c = await chooseFor(f.r, 'm', { build: 'heavy' }, 'office', items);
    expect(f.reqs).toHaveLength(9);
    expect(f.reqs.every((q) => q.images!.length === 1)).toBe(true);
    expect(c.ranked.map((x) => x.id)).toEqual(['navy', 'mustard', 'white']);
    expect(c.winner).toBe('navy');
    expect(c.margin).toBeCloseTo(1.33, 2);
    expect(c.costUsd).toBeCloseTo(0.009, 6);
  });

  it('returns the items too close to call instead of a winner', async () => {
    const f = fake({ navy: [7, 7, 6], mustard: [7, 6, 7], white: [3, 3, 3] });
    const c = await chooseFor(f.r, 'm', {}, 'office', items);
    expect(c.winner).toBeNull();
    expect(c.close.sort()).toEqual(['mustard', 'navy']);
    expect(c.nothingSuits).toBe(false);
  });

  it('says nothing suits when even the best item is below acceptable', async () => {
    const f = fake({ navy: [4, 5, 4], mustard: [3, 4, 4], white: [2, 3, 3] });
    const c = await chooseFor(f.r, 'm', {}, 'evening wedding', items);
    expect(c.nothingSuits).toBe(true);
  });

  it('keeps going when some calls fail, and reports items it could not score at all', async () => {
    const e = new Error('down');
    const f = fake({ navy: [8, e, 8], mustard: [e, e, e], white: [5, 5, e] });
    const c = await chooseFor(f.r, 'm', {}, 'office', items);
    expect(c.unscored).toEqual(['mustard']);
    expect(c.winner).toBe('navy');
    expect(c.ranked.find((x) => x.id === 'white')!.scores).toEqual([5, 5]);
  });

  it('describes the person only from measured or stated facts, never from the photo', () => {
    const t = describePerson({ gender: 'man', build: 'heavy', heightCm: 170, skin: { L: 40, a: 12, b: 15, ita: -32, depth: 'dark', hue: 38, white_balanced: true } });
    expect(t).toMatch(/depth "dark" on the ITA scale \(-32°/);
    expect(t).toMatch(/hue 38° \(pink\/red-leaning\)/);
    expect(t).toMatch(/Height \(their own\): 170 cm/);
    expect(describePerson({})).toMatch(/Skin: not measured\.\nHeight: not given\.\nBuild: not given\./);
  });
});
