// Try-on pipeline.
//   1. Decide (one free vision call): read the shopper's body from their photo, pick the best photo
//      per product, classify and describe it, give a verdict per item and styling for the occasion.
//   2. Render. Mode 'oneshot' (default): one image call with all items in dressing order. Mode
//      'per-item': one call per item, each built on the previous result.
//   3. Check the result (same person? same body? every item worn?) and regenerate only when it fails.
// The vision model is optional: when it is missing or busy, title rules decide and checks are skipped.
import { createHash } from 'node:crypto';
import { checkModels, classifyModels, type ImageGenerator, type ImageInput, type Reasoner } from '@stylist/model-gateway';
import type { Trace } from '@stylist/telemetry';
import { DEFAULT_LIMITS, judgeIdentity, type IdentityLimits, type IdentityVerdict, type CompareReport, type VisionClient } from './identity.js';
import {
  CHECK_SCHEMA, CHECK_SYSTEM, correctionPrompt, DECIDE_SCHEMA, DECIDE_SYSTEM, decideUserText, OUTFIT_CHECK_SCHEMA, OUTFIT_CHECK_SYSTEM,
  outfitPrompt, parseAdvice, parseCheck, parseDecisions, parseOutfitCheck, passPrompt, planOutfit, ruleDecision,
  type Category, type CheckResult, type Decision, type GarmentInput, type OutfitAdvice, type OutfitCheck, type ShopperProfile,
} from './outfit.js';

export type TryOnMode = 'oneshot' | 'per-item';

export interface PipelineDeps {
  generator: ImageGenerator;
  reasoner: Reasoner | null;
  /** Check results with the vision model and regenerate on failure. */
  check: boolean;
  /** Most re-renders per try-on (each costs one image). */
  maxRetries: number;
  mode?: TryOnMode;
  env?: Record<string, string | undefined>;
  log?: { info(o: object, m: string): void; warn(o: object, m: string): void };
  /** Records each model call (prompt, answer, latency, cost) for analytics. Optional. */
  trace?: Trace;
  /** Saves an image next to the trace and returns where it went; the trace stores that path. */
  media?: (name: string, image: Buffer) => string;
  /**
   * Identity check (apps/vision). When set, the person and product photos are cropped losslessly,
   * and every raw render is measured against the person (face, skin, height, build, pose) before
   * it can be returned. Renders are never edited; a miss is re-rendered with exact instructions.
   */
  vision?: VisionClient;
  identityLimits?: IdentityLimits;
  /**
   * Refuse with AccuracyError instead of returning an image that failed any check, including a
   * check that could not run. Default: on when vision is set.
   */
  strict?: boolean;
  /** On a fresh re-render, also pass the previous attempt so its clothes and styling are kept. */
  keepStyleOnRetry?: boolean;
}

/**
 * No image could be verified as the same person wearing the picked items. The API answers without
 * an image, and the attempt does not count against the user's allowance.
 */
export class AccuracyError extends Error {
  constructor(readonly failures: string[], readonly renders: number, readonly costUsd: number) {
    super(`no accurate result: ${failures.join('; ')}`.slice(0, 300));
  }
}

/** Time spent in each step, for spotting the slow one. */
export interface StepTimings { decideMs: number; renderMs: number; checkMs: number }

export interface TryOnContext {
  /** Occasion and the shopper's own note. */
  note: string;
  /** Saved profile (extension only); typed values win over what the model sees. */
  profile?: ShopperProfile | null;
}

export interface PassReport {
  item: number;
  category: Category;
  decidedBy: Decision['source'];
  check: 'passed' | 'failed' | 'skipped';
  retried: boolean;
}

export interface TryOnOutcome {
  image: Buffer;
  estimatedCostUsd: number;
  latencyMs: number;
  mode: TryOnMode;
  /** Image calls made, including regenerations. */
  renders: number;
  passes: PassReport[];
  notes: string[];
  /** Stylist output from the decision step: per-item verdicts and how to wear the outfit. */
  advice: { item: number; verdict: string }[];
  styling: string;
  timings: StepTimings;
  /** 'model' when the vision model decided, 'rules' when every model failed. */
  decidedBy: Decision['source'];
  /** Model that answered the decision call, when one did. */
  decideModel: string | null;
  /** Identity measurements of the returned image (null without the vision service). */
  identity: { verdict: IdentityVerdict; report: CompareReport } | null;
  /** Reference pixels before and after lossless cropping (null without the vision service). */
  referencePixels: { before: number; after: number } | null;
}

/** The decision call sees at most this many photos in total, including the shopper's. */
export const MAX_DECIDE_PHOTOS = 12;
export const MAX_CANDIDATES = 4;

export class NothingToWearError extends Error {}

function mediaType(b: Buffer): 'image/jpeg' | 'image/png' | 'image/webp' {
  if (b[0] === 0x89 && b[1] === 0x50) return 'image/png';
  if (b.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  return 'image/jpeg';
}
const asInput = (b: Buffer): ImageInput => ({ kind: 'base64', mediaType: mediaType(b), data: b.toString('base64') });

/** Short, stable fingerprint of an image for logs: shows which photo was used without logging it. */
export function fingerprint(b: Buffer): string {
  return createHash('sha256').update(b).digest('hex').slice(0, 12);
}

/** Same inputs give the same seed, so repeating a try-on gives the same picture. */
export function seedFor(parts: Buffer[]): number {
  const h = createHash('sha256');
  for (const p of parts) h.update(p);
  return h.digest().readUInt32BE(0) & 0x7fffffff;
}

/** Fewer candidate photos per product when many products are picked, so one call can see them all. */
export function trimCandidates(garments: GarmentInput[]): GarmentInput[] {
  const room = MAX_DECIDE_PHOTOS - 1; // one slot is the shopper's photo
  const per = Math.max(1, Math.min(MAX_CANDIDATES, Math.floor(room / Math.max(1, garments.length))));
  return garments.map((g) => ({ ...g, images: g.images.slice(0, per) }));
}

export async function runTryOn(deps: PipelineDeps, person: Buffer, garmentsIn: GarmentInput[], ctx: TryOnContext): Promise<TryOnOutcome> {
  const started = Date.now();
  const env = deps.env ?? process.env;
  const mode = deps.mode ?? 'oneshot';
  let garments = trimCandidates(garmentsIn);
  const profile = ctx.profile ?? null;
  const cost = { usd: 0 };
  const timings: StepTimings = { decideMs: 0, renderMs: 0, checkMs: 0 };
  const trace = deps.trace;
  const strict = deps.strict ?? Boolean(deps.vision);
  const limits = deps.identityLimits ?? DEFAULT_LIMITS;

  // 0. Lossless crops: empty space out of the person photo and the product photos. The full-res
  // person crop is kept to measure renders against; the render and the checks get the capped copy.
  let measurePerson = person;
  let referencePixels: TryOnOutcome['referencePixels'] = null;
  if (deps.vision) {
    const t0 = Date.now();
    try {
      const prep = await deps.vision.prepare(person, garments.flatMap((g) => g.images));
      let k = 0;
      garments = garments.map((g) => ({ ...g, images: g.images.map(() => prep.garments[k++]!) }));
      measurePerson = prep.person;
      person = prep.personRender;
      const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
      referencePixels = { before: prep.pixels.person[0] + sum(prep.pixels.garments), after: prep.pixels.person[1] + sum(prep.pixels.garments_after) };
      trace?.span({ name: 'prepare', input: null, output: referencePixels, latencyMs: Date.now() - t0 });
    } catch (err) {
      // Cropping only saves money; the identity check later decides whether a result may be shown.
      deps.log?.warn({ err: String(err).slice(0, 200) }, 'lossless crop skipped');
    }
  }

  // Every image gets a path once; references point to the same paths.
  const paths = new Map<Buffer, string>();
  const save = (name: string, b: Buffer) => { if (!paths.has(b)) paths.set(b, deps.media?.(name, b) ?? name); return paths.get(b)!; };
  const pathOf = (b: Buffer) => paths.get(b) ?? '(not saved)';
  save('person.jpg', person);
  garments.forEach((g, i) => g.images.forEach((b, j) => save(`item-${i + 1}-photo-${j + 1}.jpg`, b)));
  let decideModel: string | null = null;

  // 1. Decide.
  let decisions = garments.map(ruleDecision);
  let advice: OutfitAdvice = { body: null, styling: '', verdicts: garments.map(() => '') };
  if (deps.reasoner) {
    // A reasoning model can spend its whole budget thinking (seen live with 5 items: empty answer,
    // finish_reason=length). So the budget grows with the item count, and on failure we ask once
    // more starting from the next model in the list.
    const m = classifyModels(env);
    const all = [m.model, ...m.fallbackModels];
    const userText = decideUserText(garments, { note: ctx.note, profile });
    // Prompts and answers go to the trace, not the logs: they describe the shopper's body.
    deps.log?.info({
      person: fingerprint(person),
      items: garments.map((g, i) => ({ item: i + 1, title: g.title?.slice(0, 120) ?? null, photos: g.images.map(fingerprint) })),
    }, 'try-on decide request');
    const images = [person, ...garments.flatMap((g) => g.images)];
    const maxTokens = Math.min(10_000, 3000 + 1000 * garments.length);
    for (const list of [all, all.slice(1)]) {
      if (list.length === 0) break;
      const t0 = Date.now();
      const attempt = list === all ? 1 : 2;
      try {
        const r = await deps.reasoner.reason({
          model: list[0]!, fallbackModels: list.slice(1), reasoningEffort: 'low', temperature: 0,
          system: DECIDE_SYSTEM, user: userText,
          images: images.map(asInput),
          jsonSchema: DECIDE_SCHEMA, maxOutputTokens: maxTokens,
        }, AbortSignal.timeout(80_000));
        timings.decideMs += Date.now() - t0;
        decisions = parseDecisions(r.json, garments);
        advice = parseAdvice(r.json, garments.length);
        cost.usd += r.usage.costUsd ?? 0;
        decideModel = r.model;
        trace?.generation({
          name: 'decide', model: r.model, provider: deps.reasoner.provider, system: DECIDE_SYSTEM, user: userText,
          images: images.map(pathOf), output: r.text, inputTokens: r.usage.inputTokens, outputTokens: r.usage.outputTokens,
          latencyMs: Date.now() - t0, costUsd: r.usage.costUsd, temperature: 0, maxTokens,
          extra: { attempt, requested_model: list[0], fell_back: r.model !== list[0] },
        });
        deps.log?.info({
          model: r.model, latencyMs: r.latencyMs, traceId: trace?.id,
          decisions: decisions.map((d) => [d.category, d.image, d.wornByModel]),
        }, 'try-on decided');
        break;
      } catch (err) {
        timings.decideMs += Date.now() - t0;
        trace?.generation({
          name: 'decide', model: list[0]!, provider: deps.reasoner.provider, system: DECIDE_SYSTEM, user: userText,
          images: images.map(pathOf), output: '', latencyMs: Date.now() - t0, temperature: 0, maxTokens,
          error: String(err).slice(0, 500), extra: { attempt, requested_model: list[0] },
        });
        deps.log?.warn({ model: list[0], err: String(err).slice(0, 200) }, 'decision model failed');
      }
    }
    if (decisions.every((d) => d.source === 'rules')) deps.log?.warn({}, 'decision model unavailable; using title rules');
  }

  const decidedBy: Decision['source'] = decisions.some((d) => d.source === 'model') ? 'model' : 'rules';
  const planned = planOutfit(decisions);
  const notes = planned.notes;
  // One image can show only one top, one pair of trousers and so on. Asking for three tops at once
  // made the check fail and paid for a pointless regeneration (seen live, 1 Nov), so in one-shot
  // mode only the last-picked item per slot is rendered (the note from planOutfit says so).
  const passes = mode === 'oneshot' ? lastPerSlot(planned.passes) : planned.passes;
  if (passes.length === 0) throw new NothingToWearError('None of the picked items look like clothing.');
  const chosen = passes.map((p) => garments[p.index]!.images[p.decision.image]!);
  const seed = seedFor([person, ...chosen]);
  const checking = deps.check && deps.reasoner !== null;
  trace?.span({
    name: 'plan', latencyMs: 0,
    input: decisions.map((d, i) => ({ item: i + 1, category: d.category, photo: pathOf(garments[i]!.images[d.image]!), source: d.source, description: d.description })),
    output: { render: passes.map((p) => p.index + 1), notes },
    extra: { decided_by: decidedBy },
  });

  let renderCount = 0;
  const render = async (prompt: string, refs: Buffer[], s: number, label: string) => {
    deps.log?.info({ step: label, seed: s, references: refs.map(fingerprint), promptChars: prompt.length, traceId: trace?.id }, 'try-on render');
    const t0 = Date.now();
    const input = { model: 'FLUX.2-pro', prompt, width: 768, height: 1024, seed: s, references: refs.map(pathOf) };
    try {
      const r = await deps.generator.generate({
        model: 'FLUX.2-pro', prompt, width: 768, height: 1024, seed: s, references: refs.map((b) => b.toString('base64')),
      });
      timings.renderMs += Date.now() - t0;
      cost.usd += r.estimatedCostUsd;
      const out = save(`render-${++renderCount}.jpg`, r.image);
      trace?.span({ name: 'render', input, output: { image: out }, latencyMs: Date.now() - t0, costUsd: r.estimatedCostUsd, extra: { step: label, provider: deps.generator.provider } });
      return r.image;
    } catch (err) {
      timings.renderMs += Date.now() - t0;
      trace?.span({ name: 'render', input, output: null, latencyMs: Date.now() - t0, error: String(err).slice(0, 500), extra: { step: label, provider: deps.generator.provider } });
      throw err;
    }
  };
  const tracing = { trace, pathOf, timings };

  let image: Buffer;
  let renders = 0;
  const reports: PassReport[] = [];
  let identity: TryOnOutcome['identity'];

  /**
   * Measures a render against the person (never changes it) and checks it. ok = every identity measurement within tolerance
   * and (when checking) the vision check confirms the items and finds nothing added or changed.
   * Strict mode treats a check that could not run as failed: unverified is never shown.
   */
  const verify = async (img: Buffer, items: Buffer[]) => {
    const out = img;
    let ident: TryOnOutcome['identity'] = null;
    let unavailable = false;
    const failures: string[] = [];
    if (deps.vision) {
      const t0 = Date.now();
      try {
        const report = await deps.vision.compare(measurePerson, img);
        const verdict = judgeIdentity(report, limits);
        ident = { verdict, report };
        failures.push(...verdict.failures.map((f) => `${f.attribute}: ${f.measure}${typeof f.value === 'number' ? ` ${f.value.toFixed(3)}` : ''} (limit ${f.limit})`));
        trace?.span({ name: 'identity', input: { render: pathOf(img) }, output: { verdict, report }, latencyMs: Date.now() - t0, extra: { passed: verdict.ok } });
        deps.log?.info({ traceId: trace?.id, passed: verdict.ok, failures: verdict.failures, faceSim: report.face_similarity, headUnits: report.head_units, skin: report.skin_max_de, pose: report.pose_offset }, 'try-on identity');
      } catch (err) {
        unavailable = true;
        failures.push('identity check could not run');
        deps.log?.warn({ err: String(err).slice(0, 200) }, 'identity check unavailable');
      }
      timings.checkMs += Date.now() - t0;
    }
    // The vision check costs a model call; skip it when the measurements already failed.
    const check = checking && failures.length === 0 ? await checkOutfit(deps, env, person, out, items, cost, tracing) : null;
    if (check && !check.ok) failures.push(check.reason || describeFailure(check));
    if (checking && failures.length === 0 && check === null && strict) failures.push('outfit check could not run');
    return { image: out, identity: ident, check, unavailable, ok: failures.length === 0, failures };
  };

  if (mode === 'oneshot') {
    // 2. One image call with every item; 3. check, and regenerate only when the check fails.
    const items = passes.map((p) => p.decision);
    const promptFor = (retryReason?: string, corrections?: string[], previousAttempt = false) => outfitPrompt(items, {
      body: advice.body, profile, styling: advice.styling, note: ctx.note, ...(retryReason ? { retryReason } : {}),
      ...(corrections?.length ? { corrections } : {}), previousAttempt,
    });
    let v = await verify(await render(promptFor(), [person, ...chosen], seed, 'oneshot'), chosen); renders++;
    let result = v.check;
    let retried = false;
    // Retry only while another render could help (not when the measuring service itself is down).
    // Renders are never edited by us. A miss goes back to FLUX with what was measured:
    // - first retry: a fresh render with the measured corrections in full (calibration: fixed 4 of 6
    //   renders that missed on height or skin);
    // - second retry (TRY_MAX_RETRIES=2), when only identity measurements still fail on a render that
    //   shows the person: FLUX corrects that render, keeping the items and how they are worn
    //   (calibration: 2 of 6; it fixed skin a fresh render did not, once).
    for (let attempt = 1; !v.ok && !v.unavailable && attempt <= deps.maxRetries; attempt++) {
      retried = true;
      // Measured corrections go in whole (our own text); the vision check's reason is model text and is cleaned.
      const corrections = v.identity?.verdict.failures.map((f) => f.fix) ?? [];
      const reason = result && !result.ok ? result.reason || describeFailure(result) : '';
      // Keep the styling only when the clothes were right (the check found nothing wrong with them).
      const keepStyle = deps.keepStyleOnRetry === true && !reason && v.identity?.report.measured === true;
      const correct = attempt >= 2 && corrections.length > 0 && !reason && v.identity?.report.measured === true;
      deps.log?.info({ attempt, how: correct ? 'correct' : 'rerender', reason, corrections, missing: result?.missing ?? [], traceId: trace?.id }, 'try-on rejected; asking FLUX again');
      const next = correct
        ? await render(correctionPrompt(items, corrections), [v.image, person, ...chosen], seed + attempt, `oneshot correction ${attempt}`)
        : keepStyle
          ? await render(promptFor(reason || undefined, corrections, true), [person, ...chosen, v.image], seed + attempt, `oneshot retry ${attempt}`)
          : await render(promptFor(reason || undefined, corrections), [person, ...chosen], seed + attempt, `oneshot retry ${attempt}`);
      renders++;
      v = await verify(next, chosen);
      result = v.check;
    }
    image = v.image;
    identity = v.identity;
    if (!v.ok) {
      if (strict) throw new AccuracyError(v.failures, renders, cost.usd);
      notes.push(`The picture may not match exactly: ${v.failures.join('; ')}.`);
    }
    passes.forEach((p, i) => reports.push({
      item: p.index + 1, category: p.decision.category, decidedBy: p.decision.source, retried,
      check: result === null ? 'skipped' : result.missing.includes(i + 1) || !result.samePerson || !result.bodyKept ? 'failed' : 'passed',
    }));
  } else {
    // Per item: each call adds one item to the previous result; later calls also get the original photo.
    let current = person;
    let retriesLeft = checking ? deps.maxRetries : 0;
    for (const [i, p] of passes.entries()) {
      const garment = chosen[i]!;
      const anchor = i > 0;
      const refs = anchor ? [current, garment, person] : [current, garment];
      const promptFor = (retryReason?: string) => passPrompt(p.decision, {
        anchor, note: ctx.note, body: advice.body, profile, ...(retryReason ? { retryReason } : {}),
      });
      let step = await render(promptFor(), refs, seed + i * 101, `item ${p.index + 1}`); renders++;
      let check: PassReport['check'] = 'skipped';
      let retried = false;
      if (checking) {
        let result = await checkPass(deps, env, person, step, garment, cost, tracing);
        if (result && !result.ok && retriesLeft > 0) {
          retriesLeft--; retried = true;
          deps.log?.info({ pass: i + 1, reason: result.reason }, 'try-on pass rejected; retrying');
          step = await render(promptFor(result.reason || (result.samePerson ? 'the item was not applied correctly' : 'the face changed')), refs, seed + i * 101 + 1, `item ${p.index + 1} retry`);
          renders++;
          result = await checkPass(deps, env, person, step, garment, cost, tracing);
        }
        check = result === null ? 'skipped' : result.ok ? 'passed' : 'failed';
        if (result && !result.ok) notes.push(`Item ${p.index + 1} (${p.decision.category}) may not match exactly: ${result.reason || 'check failed'}.`);
      }
      reports.push({ item: p.index + 1, category: p.decision.category, decidedBy: p.decision.source, check, retried });
      current = step;
    }
    const v = await verify(current, chosen);
    image = v.image;
    identity = v.identity;
    if (!v.ok && strict && deps.vision) throw new AccuracyError(v.failures, renders, cost.usd);
  }

  return {
    image, mode, renders, passes: reports, notes,
    estimatedCostUsd: Math.round(cost.usd * 10_000) / 10_000,
    latencyMs: Date.now() - started,
    advice: advice.verdicts.map((verdict, i) => ({ item: i + 1, verdict })).filter((a) => a.verdict),
    styling: advice.styling,
    timings, decidedBy, decideModel, identity, referencePixels,
  };
}

const EXCLUSIVE: Category[] = ['top', 'bottom', 'one-piece', 'shoes'];

/** Keeps only the last item for slots one person can wear once (passes are already in dressing order). */
export function lastPerSlot<T extends { index: number; decision: Decision }>(passes: T[]): T[] {
  return passes.filter((p) => !EXCLUSIVE.includes(p.decision.category)
    || !passes.some((q) => q.decision.category === p.decision.category && q.index > p.index));
}

function describeFailure(r: OutfitCheck): string {
  return [
    r.samePerson ? '' : 'the face or hair changed',
    r.bodyKept ? '' : 'the body shape or height changed',
    r.missing.length ? `item ${r.missing.join(', ')} is missing or wrong` : '',
    r.featuresKept ? '' : 'a distinctive feature (glasses, beard, jewellery, tattoo, hairstyle) changed',
    r.added.length ? `do not add ${r.added.join(', ')}` : '',
  ].filter(Boolean).join('; ');
}

interface Tracing { trace: Trace | undefined; pathOf: (b: Buffer) => string; timings: StepTimings }

/** One vision check, recorded in the trace whether it answers or fails. */
async function tracedCheck<T>(
  deps: PipelineDeps, env: Record<string, string | undefined>, t: Tracing, cost: { usd: number },
  req: { system: string; user: string; images: Buffer[]; schema: { name: string; schema: Record<string, unknown> }; maxTokens: number },
  parse: (json: unknown) => T | null, result: Buffer, failMessage: string,
): Promise<T | null> {
  const m = checkModels(env);
  const t0 = Date.now();
  const base = { name: 'check', provider: deps.reasoner!.provider, system: req.system, user: req.user, images: req.images.map(t.pathOf), temperature: 0, maxTokens: req.maxTokens };
  try {
    const r = await deps.reasoner!.reason({
      model: m.model, fallbackModels: m.fallbackModels, reasoningEffort: 'low', temperature: 0,
      system: req.system, user: req.user, images: req.images.map(asInput),
      jsonSchema: req.schema, maxOutputTokens: req.maxTokens,
    }, AbortSignal.timeout(45_000));
    t.timings.checkMs += Date.now() - t0;
    cost.usd += r.usage.costUsd ?? 0;
    const parsed = parse(r.json);
    const ok = (parsed as { ok?: boolean } | null)?.ok;
    t.trace?.generation({
      ...base, model: r.model, output: r.text, inputTokens: r.usage.inputTokens, outputTokens: r.usage.outputTokens,
      latencyMs: Date.now() - t0, costUsd: r.usage.costUsd, extra: { passed: ok ?? null, requested_model: m.model, fell_back: r.model !== m.model },
    });
    deps.log?.info({ model: r.model, latencyMs: r.latencyMs, result: fingerprint(result), passed: ok ?? null, traceId: t.trace?.id }, 'try-on check');
    return parsed;
  } catch (err) {
    t.timings.checkMs += Date.now() - t0;
    t.trace?.generation({ ...base, model: m.model, output: '', latencyMs: Date.now() - t0, error: String(err).slice(0, 500) });
    deps.log?.warn({ err: String(err).slice(0, 200) }, failMessage);
    return null;
  }
}

async function checkOutfit(
  deps: PipelineDeps, env: Record<string, string | undefined>, original: Buffer, result: Buffer, items: Buffer[], cost: { usd: number }, t: Tracing,
): Promise<OutfitCheck | null> {
  return tracedCheck(deps, env, t, cost, {
    system: OUTFIT_CHECK_SYSTEM, user: `Check this try-on. There are ${items.length} items.`,
    images: [original, result, ...items], schema: OUTFIT_CHECK_SCHEMA, maxTokens: 2000,
  }, (json) => parseOutfitCheck(json, items.length), result, 'check model unavailable; result accepted unchecked');
}

async function checkPass(
  deps: PipelineDeps, env: Record<string, string | undefined>, original: Buffer, result: Buffer, garment: Buffer, cost: { usd: number }, t: Tracing,
): Promise<CheckResult | null> {
  return tracedCheck(deps, env, t, cost, {
    system: CHECK_SYSTEM, user: 'Check this try-on.', images: [original, result, garment], schema: CHECK_SCHEMA, maxTokens: 1000,
  }, parseCheck, result, 'check model unavailable; pass accepted unchecked');
}
