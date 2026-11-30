// Identity check: the rule that a try-on never shows the user features that are not theirs.
//
// The measuring service (apps/vision, a sidecar on localhost) compares each raw render with the
// original photo: face, skin tone per area, height and width relative to the head, joints. It never
// changes the render. This module applies the tolerances and turns every miss into a precise
// instruction (what, how much, which way) for the next render. A render outside tolerance is never
// returned.

export interface PhotoAnalysis {
  problems: string[];
  size: [number, number];
  people: number;
  faces: number;
  face: { box: number[]; score: number; embedding: number[] } | null;
  body: Record<string, number> | null;
  /** Measured skin colour (apps/vision person_facts), for choosing clothes. */
  facts?: { skin: import('./choose.js').SkinFacts } | null;
}

/** How a render differs from the person's photo. Measured only: the render is never changed. */
export interface CompareReport {
  measured: boolean;
  reason?: string;
  render_faces?: number;
  /** SFace cosine similarity, raw render against the photo. */
  face_similarity?: number;
  /** Body sizes relative to the head, render against photo: +0.05 = 5% taller / broader for the same
   * head. height, shoulders and hips (joints); outline_chest, outline_waist, outline_hips (clothed
   * outline, so the garment cut counts: reported, not judged). */
  head_units?: Record<string, number> | null;
  /** Relative change of the older body-height ratios (reported only). */
  body?: Record<string, number> | null;
  pose_offset?: number | null;
  /** Per body area: CIEDE2000 (lightness weighted half) and the Lab direction (dL + = lighter, da + = redder, db + = yellower). */
  skin?: Record<string, { de: number; dL: number; da: number; db: number; same_area: boolean }>;
  skin_max_de?: number | null;
  hair_de?: number | null;
}

export interface VisionClient {
  analyze(image: Buffer, minFacePx?: number): Promise<PhotoAnalysis>;
  prepare(person: Buffer, garments: Buffer[]): Promise<Prepared>;
  compare(person: Buffer, render: Buffer): Promise<CompareReport>;
}

export interface Prepared {
  /** Person cropped to the body plus a margin, full resolution: what renders are measured against. */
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

  async compare(person: Buffer, render: Buffer): Promise<CompareReport> {
    const r = await this.post<{ report: CompareReport }>('/compare', { person: person.toString('base64'), render: render.toString('base64') });
    return r.report;
  }
}

/**
 * Tolerances on the raw render, set from 90 saved calibration renders (scripts/eval-identity.mts on
 * 12 synthetic people; see apps/vision/eval/README.md). 24 of the 90 miss at least one; most of
 * those are the changes seen by eye (bodies 5-10% taller or shorter, darker hands). Re-run with real, consenting photos before launch and before changing these.
 */
export interface IdentityLimits {
  /** Face fingerprint similarity, raw render. Same person measured 0.81-0.97; different people up to 0.80. */
  faceMin: number;
  /** Skin tone on the face and hands (CIEDE2000, lightness weighted half). Neck and forearms are only
   * reported: collars and sleeves shade them and the measure there moved by up to 12 on good renders. */
  skinMaxDe: number;
  /** Body height in head lengths (mask top to soles over face height; precise to about 1%). */
  heightRel: number;
  /** Shoulder and hip width in face widths. Gross changes only: the pose model places shoulder and hip
   * joints from the clothes, so a kurti or long sleeves moved them by 8-11% on renders that look right. */
  widthRel: number;
  /** Mean joint offset after aligning the bodies, share of body height. */
  poseMax: number;
}

export const DEFAULT_LIMITS: IdentityLimits = {
  faceMin: 0.8, skinMaxDe: 5, heightRel: 0.05, widthRel: 0.12, poseMax: 0.02,
};

export function limitsFromEnv(env: Record<string, string | undefined>): IdentityLimits {
  const n = (k: string, d: number) => { const v = Number(env[k]); return Number.isFinite(v) && env[k] !== '' && env[k] !== undefined ? v : d; };
  return {
    faceMin: n('IDENTITY_FACE_MIN', DEFAULT_LIMITS.faceMin),
    skinMaxDe: n('IDENTITY_SKIN_MAX_DE', DEFAULT_LIMITS.skinMaxDe),
    heightRel: n('IDENTITY_HEIGHT_REL', DEFAULT_LIMITS.heightRel),
    widthRel: n('IDENTITY_WIDTH_REL', DEFAULT_LIMITS.widthRel),
    poseMax: n('IDENTITY_POSE_MAX', DEFAULT_LIMITS.poseMax),
  };
}

export interface IdentityFailure {
  attribute: 'face' | 'skin' | 'height' | 'build' | 'pose' | 'person';
  measure: string;
  value: number | null;
  limit: number;
  /** What to tell the image model, with the measured amount and direction. */
  fix: string;
}

export interface IdentityVerdict {
  ok: boolean;
  failures: IdentityFailure[];
  /** Instruction for a re-render that targets exactly what went wrong, with amounts. */
  retryHint: string;
}

const pct = (v: number) => `${Math.round(Math.abs(v) * 100)}%`;

function skinDirection(d: { dL: number; da: number; db: number }): string {
  const parts: string[] = [];
  if (Math.abs(d.dL) >= 2) parts.push(d.dL < 0 ? 'darker' : 'lighter');
  if (Math.abs(d.da) >= 2) parts.push(d.da < 0 ? 'less red' : 'redder');
  if (Math.abs(d.db) >= 2) parts.push(d.db < 0 ? 'less yellow' : 'more yellow');
  return parts.join(' and ') || 'a different tone';
}

const AREA: Record<string, string> = { face: 'face', hands: 'hands' };
const WIDTHS: Record<string, string> = { shoulders: 'shoulders', hips: 'hips' };

/** Applies the tolerances. A measurement that could not be taken fails: unverified is not verified. */
export function judgeIdentity(r: CompareReport, limits: IdentityLimits = DEFAULT_LIMITS): IdentityVerdict {
  const f: IdentityFailure[] = [];
  const done = () => ({ ok: f.length === 0, failures: f, retryHint: f.map((x) => x.fix).join(' ') });
  if (!r.measured) {
    f.push({ attribute: 'person', measure: r.reason ?? 'not measured', value: r.render_faces ?? null, limit: 1,
      fix: 'Show exactly one person, the person from the original photo, facing the camera with the whole face and body visible from head to feet.' });
    return done();
  }
  if (!(typeof r.face_similarity === 'number' && r.face_similarity >= limits.faceMin)) {
    f.push({ attribute: 'face', measure: 'face similarity', value: r.face_similarity ?? null, limit: limits.faceMin,
      fix: 'The face does not match the original photo: copy the face of the original photo exactly (features, face shape, hair, facial hair, glasses).' });
  }
  for (const [area, d] of Object.entries(r.skin ?? {})) {
    if (!AREA[area] || d.de <= limits.skinMaxDe) continue;
    f.push({ attribute: 'skin', measure: `skin ${area}`, value: d.de, limit: limits.skinMaxDe,
      fix: `The skin of the ${AREA[area]} came out ${skinDirection(d)} than in the original photo (colour difference ${d.de.toFixed(1)}): keep the exact skin tone, lighting and brightness of the original photo.` });
  }
  if (!r.skin?.face) f.push({ attribute: 'skin', measure: 'skin face', value: null, limit: limits.skinMaxDe, fix: 'Keep the face fully visible and evenly lit as in the original photo.' });

  const u = r.head_units ?? {};
  const h = u.height;
  if (typeof h !== 'number') {
    f.push({ attribute: 'height', measure: 'height', value: null, limit: limits.heightRel, fix: 'Show the whole body from the top of the head to the feet, as in the original photo.' });
  } else if (Math.abs(h) > limits.heightRel) {
    f.push({ attribute: 'height', measure: 'height in head lengths', value: h, limit: limits.heightRel,
      fix: `The body came out ${pct(h)} ${h > 0 ? 'taller' : 'shorter'} relative to the head than in the original photo: keep the head size, body height and leg length of the original photo exactly; do not ${h > 0 ? 'lengthen' : 'shorten'} the body.` });
  }
  for (const [k, name] of Object.entries(WIDTHS)) {
    const v = u[k];
    if (typeof v !== 'number') {
      f.push({ attribute: 'build', measure: k, value: null, limit: limits.widthRel, fix: 'Keep the arms relaxed at the sides and the shoulders and hips visible, as in the original photo.' });
    } else if (Math.abs(v) > limits.widthRel) {
      f.push({ attribute: 'build', measure: `${k} in face widths`, value: v, limit: limits.widthRel,
        fix: `The ${name} came out ${pct(v)} ${v > 0 ? 'broader' : 'narrower'} relative to the head than in the original photo: keep the exact ${name} width, weight and body shape of the original photo; do not make the person ${v > 0 ? 'broader' : 'slimmer'}.` });
    }
  }
  const po = r.pose_offset;
  if (typeof po !== 'number' || po > limits.poseMax) {
    f.push({ attribute: 'pose', measure: 'joint offset', value: po ?? null, limit: limits.poseMax,
      fix: 'Keep the exact pose of the original photo: the same position of the shoulders, elbows, hands, hips, knees and feet.' });
  }
  return done();
}
