import { describe, expect, it } from 'vitest';
import type { Reasoner } from '@stylist/model-gateway';
import { describeGarment, EXTRACT_SCHEMA, EXTRACT_SYSTEM, extractGarmentStable, mergeGarments, parseGarment, type GarmentFacts } from '../src/vision-skill/extract.js';
import { ALL_TYPES, COLOURS, GARMENT_TYPES, PATTERN_MEANINGS, PATTERNS } from '../src/vision-skill/vocabulary.js';

const shirt: GarmentFacts = {
  category: 'top', type: 'shirt', colour: 'navy', shade: 'dark', secondary_colours: ['white'], pattern: 'solid', sleeve: 'full',
  neckline: 'shirt collar', length: 'cannot tell', fit: 'cannot tell', fabric_look: 'cotton', closure: 'buttons full-length',
  details: ['white buttons'], worn_by_model: false, title_conflict: '', uncertain: [],
};

describe('vision skill vocabulary and prompt', () => {
  it('gives every colour and pattern a meaning in the prompt, and the schema allows only listed words', () => {
    for (const c of Object.keys(COLOURS)) expect(EXTRACT_SYSTEM).toContain(`- ${c}: `);
    for (const p of PATTERNS) expect(EXTRACT_SYSTEM).toContain(`- ${p}: ${PATTERN_MEANINGS[p]}`);
    const props = EXTRACT_SCHEMA.schema.properties as Record<string, { enum?: string[] }>;
    expect(props.type!.enum).toEqual(ALL_TYPES);
    expect(props.colour!.enum).toEqual(Object.keys(COLOURS));
    expect(EXTRACT_SYSTEM).toMatch(/Never fill a field from what such items usually look like/);
    expect(EXTRACT_SYSTEM).toMatch(/follow the photo and write the contradiction in title_conflict/);
  });

  it('treats Indian wear as first-class types', () => {
    for (const t of ['kurta', 'kurti', 'saree', 'palazzo', 'nehru jacket', 'juttis', 'dupatta']) expect(ALL_TYPES).toContain(t);
  });
});

describe('parseGarment', () => {
  it('accepts an answer in the vocabulary and trims lists', () => {
    const g = parseGarment({ ...shirt, details: ['a', 'b', 'c', 'd', 'e', 'f'], secondary_colours: ['white', 'navy', 'nope'] })!;
    expect(g.details).toHaveLength(5);
    expect(g.secondary_colours).toEqual(['white']);
  });
  it('rejects a type outside its category and words outside the vocabulary, instead of guessing', () => {
    expect(parseGarment({ ...shirt, category: 'bottom' })).toBeNull();
    expect(parseGarment({ ...shirt, colour: 'midnight' })).toBeNull();
    expect(GARMENT_TYPES.top).toContain('shirt');
  });
  it('describes the item in one line for the render prompt, leaving out what is unknown', () => {
    expect(describeGarment(shirt)).toBe('navy (dark) with white shirt, solid cotton, full sleeves, shirt collar; white buttons');
  });
});

describe('mergeGarments (majority of three)', () => {
  it('keeps each field\'s majority and turns a split into "cannot tell", marked uncertain', () => {
    const m = mergeGarments([
      { ...shirt, fit: 'slim' },
      { ...shirt, fit: 'regular' },
      { ...shirt, fit: 'cannot tell', colour: 'black' },
    ])!;
    expect(m.colour).toBe('navy');
    expect(m.fit).toBe('cannot tell');
    expect(m.uncertain).toContain('fit');
  });
  it('ignores failed runs and returns null only when all failed', () => {
    expect(mergeGarments([null, shirt, null])!.type).toBe('shirt');
    expect(mergeGarments([null, null])).toBeNull();
  });
  it('runs the extraction several times in parallel', async () => {
    let calls = 0;
    const r: Reasoner = { provider: 'f', async reason() { calls++; return { text: '', json: shirt, model: 'm', latencyMs: 1, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0.002 } }; } };
    const out = await extractGarmentStable(r, 'm', [{ kind: 'base64', mediaType: 'image/jpeg', data: 'x' }], 'Navy shirt');
    expect(calls).toBe(3);
    expect(out.facts!.colour).toBe('navy');
    expect(out.costUsd).toBeCloseTo(0.006, 6);
  });
});
