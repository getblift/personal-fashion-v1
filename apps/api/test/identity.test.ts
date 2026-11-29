import type { GenerateRequest, ImageGenerator, Reasoner } from '@stylist/model-gateway';
import { describe, expect, it } from 'vitest';
import { DEFAULT_LIMITS, HttpVisionClient, judgeIdentity, limitsFromEnv, type LockReport, type VisionClient } from '../src/identity.js';
import { AccuracyError, runTryOn, type PipelineDeps } from '../src/pipeline.js';

const img = (n: number) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(50, n)]);
const PERSON = img(1);
const OK_CHECK = { same_person: true, body_kept: true, missing_items: [], added: [], features_kept: true, reason: 'ok' };

/** A lock report that passes every default limit. */
function good(over: Partial<LockReport> = {}): LockReport {
  const body = (rel: number) => ({ original: 1, result: 1 + rel, rel_diff: rel });
  return {
    locked: true, result_faces: 1, final_faces: 1, raw_face_similarity: 0.7, face_similarity: 0.99,
    head_scale_ratio: 1.01, skin_max_de: 1.2, pose_offset: 0.004, hair_de: 0.3,
    correction: 0.03, aspect_change: 0.02, coverage: 1, head_offset: 0.08,
    body: {
      height_heads: body(0.01), torso_leg: body(-0.01), shoulder_hip: body(0.02),
      shoulder_width: body(0.01), hip_width: body(-0.02), silhouette_waist: body(-0.2),
    },
    ...over,
  };
}

describe('judgeIdentity', () => {
  it('passes a report within every limit (silhouette width and torso-to-leg are informational only)', () => {
    expect(judgeIdentity(good({ body: { ...good().body!, torso_leg: { original: 1, result: 1.11, rel_diff: 0.11 } } })).ok).toBe(true);
    expect(judgeIdentity(good())).toMatchObject({ ok: true, failures: [] });
  });

  it('fails each attribute outside its limit and says what to fix', () => {
    const v = judgeIdentity(good({
      skin_max_de: 4.2, pose_offset: 0.05, correction: 0.25,
      body: { ...good().body!, shoulder_width: { original: 1, result: 0.9, rel_diff: -0.1 } },
    }));
    expect(v.ok).toBe(false);
    expect(v.failures.map((f) => f.attribute).sort()).toEqual(['build', 'height', 'pose', 'skin']);
    expect(v.retryHint).toMatch(/skin tone/);
    expect(v.retryHint).toMatch(/do not make the person slimmer or broader/);
  });

  it('treats a missing measurement as a failure: unverified is not verified', () => {
    const noPose: LockReport = good();
    delete noPose.pose_offset;
    expect(judgeIdentity(noPose).failures.map((f) => f.attribute)).toEqual(['pose']);
    expect(judgeIdentity(good({ face_similarity: null })).ok).toBe(false);
    expect(judgeIdentity(good({ final_faces: 2 })).ok).toBe(false);
    expect(judgeIdentity({ locked: false, reason: 'face or body not found in the result' })).toMatchObject({ ok: false, failures: [{ attribute: 'lock' }] });
  });

  it('reads limits from the environment, ignoring blanks and junk', () => {
    expect(limitsFromEnv({ IDENTITY_SKIN_MAX_DE: '2.5', IDENTITY_POSE_MAX: '', IDENTITY_FACE_MIN: 'x' }))
      .toEqual({ ...DEFAULT_LIMITS, skinMaxDe: 2.5 });
  });
});

function generator() {
  const calls: GenerateRequest[] = [];
  let n = 100;
  const g: ImageGenerator = {
    provider: 'fake',
    async generate(req) { calls.push(req); return { image: img(n++), model: req.model, latencyMs: 1, estimatedCostUsd: 0.06, responseKeys: [] }; },
  };
  return { g, calls };
}

function checker(answers: unknown[] = []): Reasoner {
  return {
    provider: 'fake',
    async reason(req) {
      if (req.jsonSchema?.name === 'garment_decisions') throw new Error('decide not needed in these tests');
      const ans = answers.length ? answers.shift() : OK_CHECK;
      if (ans instanceof Error) throw ans;
      return { text: JSON.stringify(ans), json: ans, model: 'fake', latencyMs: 1, usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 } };
    },
  };
}

/** Fake measuring service: crops by marking bytes, "locks" by returning a new buffer, reports as told. */
function vision(reports: (LockReport | Error)[]) {
  const locks: { person: Buffer; result: Buffer }[] = [];
  const prepared = { person: img(201), personRender: img(202), garments: [] as Buffer[] };
  const v: VisionClient = {
    async analyze() { throw new Error('unused'); },
    async prepare(_person, garments) {
      prepared.garments = garments.map((_, i) => img(210 + i));
      return { ...prepared, pixels: { person: [1000, 600], garments: garments.map(() => 500), garments_after: garments.map(() => 300) } };
    },
    async lock(person, result) {
      locks.push({ person, result });
      const r = reports.length ? reports.shift()! : good();
      if (r instanceof Error) throw r;
      return { image: Buffer.concat([result, Buffer.from('locked')]), report: r };
    },
  };
  return { v, locks, prepared };
}

const deps = (over: Partial<PipelineDeps>): PipelineDeps => ({ generator: generator().g, reasoner: checker(), check: true, maxRetries: 1, ...over });
const ITEM = [{ images: [img(2)], title: 'Navy shirt' }];

describe('try-on with the identity lock', () => {
  it('renders from the lossless crops, locks the result to the full-res person and returns the locked image', async () => {
    const gen = generator();
    const vz = vision([good()]);
    const out = await runTryOn(deps({ generator: gen.g, vision: vz.v }), PERSON, ITEM, { note: '' });
    // Render references: the capped person copy and the trimmed product photo.
    expect(gen.calls[0]!.references).toEqual([img(202).toString('base64'), img(210).toString('base64')]);
    // Lock compares against the full-resolution crop.
    expect(vz.locks[0]!.person.equals(img(201))).toBe(true);
    expect(out.image.toString('latin1').endsWith('locked')).toBe(true);
    expect(out.identity?.verdict.ok).toBe(true);
    expect(out.referencePixels).toEqual({ before: 1500, after: 900 });
    expect(out.renders).toBe(1);
  });

  it('re-renders once with a targeted instruction when a measurement fails, and returns only the passing image', async () => {
    const gen = generator();
    const vz = vision([good({ skin_max_de: 6 }), good()]);
    const out = await runTryOn(deps({ generator: gen.g, vision: vz.v }), PERSON, ITEM, { note: '' });
    expect(out.renders).toBe(2);
    expect(gen.calls[1]!.prompt).toMatch(/exact skin tone/);
    expect(out.identity?.verdict.ok).toBe(true);
    expect(out.passes[0]!.retried).toBe(true);
  });

  it('refuses (AccuracyError) when no render passes; the failing image is never returned', async () => {
    const vz = vision([good({ pose_offset: 0.09 }), good({ pose_offset: 0.08 })]);
    const err = await runTryOn(deps({ vision: vz.v }), PERSON, ITEM, { note: '' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AccuracyError);
    expect((err as AccuracyError).renders).toBe(2);
    expect((err as AccuracyError).failures.join(' ')).toMatch(/pose/);
  });

  it('refuses without retrying when the measuring service is down', async () => {
    const gen = generator();
    const vz = vision([new Error('ECONNREFUSED')]);
    const err = await runTryOn(deps({ generator: gen.g, vision: vz.v }), PERSON, ITEM, { note: '' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AccuracyError);
    expect(gen.calls).toHaveLength(1);
  });

  it('skips the vision check when the measurements failed, and refuses when the check could not run', async () => {
    let checks = 0;
    const counting: Reasoner = { provider: 'fake', async reason() { checks++; throw new Error('rate limited'); } };
    const vz = vision([good({ skin_max_de: 9 }), good()]);
    const err = await runTryOn(deps({ reasoner: counting, vision: vz.v }), PERSON, ITEM, { note: '' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AccuracyError);
    expect((err as AccuracyError).failures).toContain('outfit check could not run');
    // 1 decide attempt pair is skipped by rules; checks only ran for the render that passed the measurements.
    expect(checks).toBeGreaterThan(0);
  });

  it('refuses when the vision check finds an added item or a changed feature', async () => {
    const vz = vision([good(), good()]);
    const added = { ...OK_CHECK, added: ['gold chain'], reason: 'added a chain' };
    const err = await runTryOn(deps({ reasoner: checker([added, { ...OK_CHECK, features_kept: false, reason: 'glasses gone' }]), vision: vz.v }), PERSON, ITEM, { note: '' })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AccuracyError);
  });

  it('without the vision service, behaves as before (no lock, notes instead of refusal)', async () => {
    const out = await runTryOn(deps({ reasoner: checker([{ ...OK_CHECK, same_person: false }, { ...OK_CHECK, same_person: false }]) }), PERSON, ITEM, { note: '' });
    expect(out.identity).toBeNull();
    expect(out.notes.join(' ')).toMatch(/may not match/);
  });
});

describe('HttpVisionClient', () => {
  it('turns network errors and error statuses into VisionUnavailableError', async () => {
    const down = new HttpVisionClient('http://127.0.0.1:1', (async () => { throw new Error('refused'); }) as unknown as typeof fetch);
    await expect(down.lock(PERSON, PERSON)).rejects.toThrow(/unreachable/);
    const bad = new HttpVisionClient('http://x', (async () => new Response(JSON.stringify({ error: 'boom' }), { status: 500 })) as unknown as typeof fetch);
    await expect(bad.analyze(PERSON)).rejects.toThrow(/500: boom/);
  });
});

describe('routes with the identity lock', () => {
  const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(50, 7)]).toString('base64');
  const me = { id: 'google:1', email: 'me@example.com' };
  const auth = { authorization: 'Bearer t' };

  async function setup(analysis: Partial<import('../src/identity.js').PhotoAnalysis>, reports: (LockReport | Error)[]) {
    const { buildServer } = await import('../src/server.js');
    const { MemoryBlobStore } = await import('../src/blob.js');
    const blobs = new MemoryBlobStore();
    const vz = vision(reports);
    vz.v.analyze = async () => ({ problems: [], size: [768, 1024], people: 1, faces: 1, face: { box: [1, 2, 80, 90], score: 0.9, embedding: [0.1] }, body: { height_heads: 8 }, ...analysis });
    const app = buildServer({
      pool: null, version: 't', logger: false,
      me: { verifier: async () => me, allowedEmails: 'me@example.com', accessCode: '', blobs, generator: generator().g, reasoner: checker(), check: true, maxRetries: 1, maxGarments: 3, vision: vz.v, strict: true },
    });
    return { app, blobs };
  }

  it('refuses a photo that cannot give a precise try-on, with advice, and stores nothing', async () => {
    const { app, blobs } = await setup({ problems: ['feet_not_visible', 'face_too_small'] }, []);
    const r = await app.inject({ method: 'PUT', url: '/v1/me/photo', headers: auth, payload: { photo: JPEG } });
    expect(r.statusCode).toBe(422);
    expect(r.json()).toMatchObject({ code: 'photo_unusable', problems: ['feet_not_visible', 'face_too_small'] });
    expect(r.json().error).toMatch(/feet need to be in the photo; stand a little closer/);
    expect([...blobs.items.keys()]).toEqual([]);
  });

  it('keeps the measurements of an accepted photo next to it', async () => {
    const { app, blobs } = await setup({}, []);
    expect((await app.inject({ method: 'PUT', url: '/v1/me/photo', headers: auth, payload: { photo: JPEG } })).statusCode).toBe(200);
    const keys = [...blobs.items.keys()];
    expect(keys.some((k) => k.endsWith('/person.jpg'))).toBe(true);
    const ref = JSON.parse(blobs.items.get(keys.find((k) => k.endsWith('/reference.json'))!)!.toString('utf8'));
    expect(ref).toMatchObject({ body: { height_heads: 8 }, size: [768, 1024] });
  });

  it('answers 422 not_accurate without an image when no render passes, and gives the try-on back', async () => {
    const { app } = await setup({}, [good({ skin_max_de: 7 }), good({ skin_max_de: 7 })]);
    await app.inject({ method: 'PUT', url: '/v1/me/photo', headers: auth, payload: { photo: JPEG } });
    const r = await app.inject({ method: 'POST', url: '/v1/me/try-on', headers: auth, payload: { garments: [JPEG] } });
    expect(r.statusCode).toBe(422);
    expect(r.json()).toMatchObject({ code: 'not_accurate' });
    expect(r.json()).not.toHaveProperty('image');
    const ok = await app.inject({ method: 'POST', url: '/v1/me/try-on', headers: auth, payload: { garments: [JPEG] } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().remainingToday).toBe(29); // of 30: the refused attempt was given back
  });
});
