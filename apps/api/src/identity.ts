// Identity lock: the rule that a try-on never shows the user features that are not theirs.
//
// The measuring service (apps/vision, a sidecar on localhost) pastes the original head back onto
// each render, corrects small skin-tone drift, and measures face, skin, build, height and pose
// against the original photo. This module calls it and applies the tolerances. Anything outside
// tolerance is refused: the API never returns that image.

export interface PhotoAnalysis {
  problems: string[];
  size: [number, number];
  people: number;
  faces: number;
  face: { box: number[]; score: number; embedding: number[] } | null;
  body: Record<string, number> | null;
}

export interface LockReport {
  locked: boolean;
  reason?: string;
  result_faces?: number;
  final_faces?: number;
  raw_face_similarity?: number;
  face_similarity?: number | null;
  head_scale_ratio?: number | null;
  skin?: Record<string, { de_before: number; de_after: number; fallback_reference: boolean }>;
  skin_max_de?: number | null;
  skin_correction_applied?: boolean;
  body?: Record<string, { original: number; result: number; rel_diff: number | null }>;
  pose_offset?: number | null;
  hair_de?: number | null;
  /** Scale and shift that carried the rendered body onto the original (applied to the image). */
  body_fit?: { sx: number; sy: number; tx: number; ty: number; residual: number; points_used: number };
  /** Largest scale correction applied, and how much it changed the aspect ratio. */
  correction?: number;
  aspect_change?: number;
  /** Share of the person's area the corrected render covers. */
  coverage?: number;
  /** Where the render's head was relative to the pasted original head, in face widths. */
  head_offset?: number;
}

export interface VisionClient {
  analyze(image: Buffer, minFacePx?: number): Promise<PhotoAnalysis>;
  prepare(person: Buffer, garments: Buffer[]): Promise<Prepared>;
  lock(person: Buffer, result: Buffer): Promise<{ image: Buffer; report: LockReport }>;
}

export interface Prepared {
  /** Person cropped to the body plus a margin, full resolution: used for the face lock. */
  person: Buffer;
  /** Same crop, long side capped for the render reference. */
  personRender: Buffer;
  /** Product photos with plain borders cropped away (never enlarged). */
  garments: Buffer[];
  pixels: { person: [number, number]; garments: number[]; garments_after: number[] };
}

export class VisionUnavailableError extends Error {}

export class HttpVisionClient implements VisionClient {
  constructor(private readonly url: string, private readonly fetchImpl: typeof fetch = fetch, private readonly timeoutMs = 30_000) {}

  private async post<T>(path: string, body: unknown): Promise<T> {
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.url.replace(/\/$/, '')}${path}`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      throw new VisionUnavailableError(`vision service unreachable: ${String(err).slice(0, 120)}`);
    }
    const json = await res.json().catch(() => ({})) as T & { error?: string };
    if (!res.ok) throw new VisionUnavailableError(`vision ${path} ${res.status}: ${json.error ?? ''}`.slice(0, 200));
    return json;
  }

  analyze(image: Buffer, minFacePx?: number) {
    return this.post<PhotoAnalysis>('/analyze', { image: image.toString('base64'), ...(minFacePx ? { min_face_px: minFacePx } : {}) });
  }

  async prepare(person: Buffer, garments: Buffer[]): Promise<Prepared> {
    const r = await this.post<{ person: string; person_render: string; garments: string[]; pixels: Prepared['pixels'] }>(
      '/prepare', { person: person.toString('base64'), garments: garments.map((g) => g.toString('base64')) });
    return {
      person: Buffer.from(r.person, 'base64'), personRender: Buffer.from(r.person_render, 'base64'),
      garments: r.garments.map((g) => Buffer.from(g, 'base64')), pixels: r.pixels,
    };
  }

  async lock(person: Buffer, result: Buffer) {
    const r = await this.post<{ image: string; report: LockReport }>('/lock', { person: person.toString('base64'), result: result.toString('base64') });
    return { image: Buffer.from(r.image, 'base64'), report: r.report };
  }
}

/**
 * Tolerances, set from a calibration run (scripts/eval-identity.mts on 12 synthetic people x 2 looks,
 * 48 renders, every render checked by eye; see apps/vision/eval/README.md). Re-run it with real,
 * consenting photos before launch and before changing these.
 */
export interface IdentityLimits {
  /** Face fingerprint similarity after the head is pasted back (it is the user's own face by then). */
  faceMin: number;
  /** Largest skin-tone difference after correction (CIEDE2000, lightness weighted half). */
  skinMaxDe: number;
  /** Largest remaining change in height measured in head lengths, after the body fit. */
  heightRel: number;
  /** Largest remaining change in shoulder-to-hip ratio and in shoulder or hip width. */
  shoulderHipRel: number;
  widthRel: number;
  /** Mean joint offset after the fit, as a share of body height (internal proportions). */
  poseMax: number;
  /** Largest scale correction the fit may apply, and largest change of aspect ratio. Beyond these the render is too far off to trust, and garments would look stretched. */
  correctionMax: number;
  aspectMax: number;
  /** Share of the person's area the corrected render must cover. */
  coverageMin: number;
  /** How far (in face widths) the render's head may have been from the original head. */
  headOffsetMax: number;
}

export const DEFAULT_LIMITS: IdentityLimits = {
  faceMin: 0.9, skinMaxDe: 4, heightRel: 0.06, shoulderHipRel: 0.07, widthRel: 0.06, poseMax: 0.02,
  correctionMax: 0.16, aspectMax: 0.16, coverageMin: 0.98, headOffsetMax: 0.3,
};

export function limitsFromEnv(env: Record<string, string | undefined>): IdentityLimits {
  const n = (k: string, d: number) => { const v = Number(env[k]); return Number.isFinite(v) && env[k] !== '' && env[k] !== undefined ? v : d; };
  return {
    faceMin: n('IDENTITY_FACE_MIN', DEFAULT_LIMITS.faceMin),
    skinMaxDe: n('IDENTITY_SKIN_MAX_DE', DEFAULT_LIMITS.skinMaxDe),
    heightRel: n('IDENTITY_HEIGHT_REL', DEFAULT_LIMITS.heightRel),
    shoulderHipRel: n('IDENTITY_SHOULDER_HIP_REL', DEFAULT_LIMITS.shoulderHipRel),
    widthRel: n('IDENTITY_WIDTH_REL', DEFAULT_LIMITS.widthRel),
    poseMax: n('IDENTITY_POSE_MAX', DEFAULT_LIMITS.poseMax),
    correctionMax: n('IDENTITY_CORRECTION_MAX', DEFAULT_LIMITS.correctionMax),
    aspectMax: n('IDENTITY_ASPECT_MAX', DEFAULT_LIMITS.aspectMax),
    coverageMin: n('IDENTITY_COVERAGE_MIN', DEFAULT_LIMITS.coverageMin),
    headOffsetMax: n('IDENTITY_HEAD_OFFSET_MAX', DEFAULT_LIMITS.headOffsetMax),
  };
}

export interface IdentityFailure {
  attribute: 'face' | 'skin' | 'height' | 'build' | 'pose' | 'lock';
  measure: string;
  value: number | null;
  limit: number;
}

export interface IdentityVerdict {
  ok: boolean;
  failures: IdentityFailure[];
  /** Instruction for a re-render that targets what went wrong. */
  retryHint: string;
}

/** Applies the tolerances to a lock report. Missing measurements fail: unverified is not verified. */
export function judgeIdentity(r: LockReport, limits: IdentityLimits = DEFAULT_LIMITS): IdentityVerdict {
  const f: IdentityFailure[] = [];
  if (!r.locked) {
    f.push({ attribute: 'lock', measure: r.reason ?? 'not locked', value: null, limit: 0 });
    return { ok: false, failures: f, retryHint: hint(f) };
  }
  if (r.final_faces !== 1) f.push({ attribute: 'face', measure: 'faces in result', value: r.final_faces ?? null, limit: 1 });
  if (!(typeof r.face_similarity === 'number' && r.face_similarity >= limits.faceMin)) {
    f.push({ attribute: 'face', measure: 'face similarity', value: r.face_similarity ?? null, limit: limits.faceMin });
  }
  if (typeof r.skin_max_de === 'number' && r.skin_max_de > limits.skinMaxDe) {
    f.push({ attribute: 'skin', measure: 'skin tone difference', value: r.skin_max_de, limit: limits.skinMaxDe });
  }
  const rel = (k: string) => r.body?.[k]?.rel_diff;
  const within = (k: string, lim: number, attribute: IdentityFailure['attribute']) => {
    const v = rel(k);
    if (typeof v !== 'number' || Math.abs(v) > lim) f.push({ attribute, measure: k, value: v ?? null, limit: lim });
  };
  // Torso-to-leg is reported but not judged: long kurtas and wide trousers hide the hip and knee
  // joints and move it by up to 11% on renders that are right; the joint offset below covers it.
  within('height_heads', limits.heightRel, 'height');
  within('shoulder_hip', limits.shoulderHipRel, 'build');
  within('shoulder_width', limits.widthRel, 'build');
  within('hip_width', limits.widthRel, 'build');
  const atMost = (v: number | undefined | null, lim: number, attribute: IdentityFailure['attribute'], measure: string) => {
    if (typeof v !== 'number' || Math.abs(v) > lim) f.push({ attribute, measure, value: v ?? null, limit: lim });
  };
  atMost(r.pose_offset, limits.poseMax, 'pose', 'joint offset');
  atMost(r.correction, limits.correctionMax, 'height', 'scale correction');
  atMost(r.aspect_change, limits.aspectMax, 'build', 'aspect change');
  atMost(r.head_offset, limits.headOffsetMax, 'pose', 'head offset');
  if (typeof r.coverage !== 'number' || r.coverage < limits.coverageMin) {
    f.push({ attribute: 'pose', measure: 'coverage', value: r.coverage ?? null, limit: limits.coverageMin });
  }
  return { ok: f.length === 0, failures: f, retryHint: hint(f) };
}

function hint(f: IdentityFailure[]): string {
  const a = new Set(f.map((x) => x.attribute));
  const parts: string[] = [];
  if (a.has('lock') || a.has('face')) parts.push('keep exactly one person, the person from image 1, facing the camera with the face fully visible');
  if (a.has('pose')) parts.push('keep the exact pose, framing and position of image 1');
  if (a.has('height')) parts.push('keep the exact height and body proportions of image 1 (head size, torso and leg length)');
  if (a.has('build')) parts.push('keep the exact shoulder and hip width and body shape of image 1, do not make the person slimmer or broader');
  if (a.has('skin')) parts.push('keep the exact skin tone of image 1 on the neck, arms and hands');
  return parts.join('; ');
}
