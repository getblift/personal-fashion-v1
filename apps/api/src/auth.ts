// Google sign-in.
// - Chrome extension: a Google access token from chrome.identity. With GOOGLE_CLIENT_IDS set it is
//   checked with Google's tokeninfo endpoint and must belong to one of our clients (the extension's
//   "Chrome extension" OAuth client); without it, Google's userinfo endpoint is used.
// - Mobile app: a Google ID token (a signed JWT) from the native Google Sign-In SDK. Its signature
//   is checked against Google's published keys, and its audience must be one of our own OAuth
//   client IDs (GOOGLE_CLIENT_IDS), so a token issued to any other app is refused.
// Answers are cached for a few minutes.
import { createHash, createPublicKey, verify as verifySig, type JsonWebKey } from 'node:crypto';

export interface User { id: string; email: string }

export type Verifier = (token: string) => Promise<User | null>;

const JWT = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const GOOGLE_ISSUERS = new Set(['accounts.google.com', 'https://accounts.google.com']);
const GOOGLE_CERTS = 'https://www.googleapis.com/oauth2/v3/certs';

interface Jwks { keys: (JsonWebKey & { kid?: string; alg?: string })[] }

/** Google's signing keys, cached for as long as Google says (Cache-Control max-age). */
function googleKeys(fetchImpl: typeof fetch, now: () => number) {
  let cached: { jwks: Jwks; until: number } | null = null;
  return async (force = false): Promise<Jwks> => {
    if (!force && cached && cached.until > now()) return cached.jwks;
    const res = await fetchImpl(GOOGLE_CERTS, { signal: AbortSignal.timeout(5_000) });
    if (!res.ok) throw new Error(`google certs ${res.status}`);
    const jwks = (await res.json()) as Jwks;
    const maxAge = Number(/max-age=(\d+)/.exec(res.headers.get('cache-control') ?? '')?.[1] ?? 3600);
    cached = { jwks, until: now() + Math.min(maxAge, 86_400) * 1000 };
    return jwks;
  };
}

const b64json = (part: string) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as Record<string, unknown>;

/** Checks a Google ID token: RS256 signature, issuer, audience, expiry, verified email. */
export async function verifyGoogleIdToken(
  token: string, audiences: string[], keys: (force?: boolean) => Promise<Jwks>, nowMs: number,
): Promise<User | null> {
  if (!audiences.length || !JWT.test(token)) return null;
  const [h, p, sig] = token.split('.') as [string, string, string];
  let header: Record<string, unknown>; let claims: Record<string, unknown>;
  try { header = b64json(h); claims = b64json(p); } catch { return null; }
  if (header.alg !== 'RS256' || typeof header.kid !== 'string') return null;
  let jwk = (await keys()).keys.find((k) => k.kid === header.kid);
  if (!jwk) jwk = (await keys(true)).keys.find((k) => k.kid === header.kid); // Google rotated its keys
  if (!jwk) return null;
  if (jwk.kty !== 'RSA' || !jwk.n || !jwk.e) return null;
  const material: JsonWebKey = { kty: 'RSA', n: jwk.n, e: jwk.e };
  const ok = verifySig('RSA-SHA256', Buffer.from(`${h}.${p}`), createPublicKey({ key: material, format: 'jwk' }), Buffer.from(sig, 'base64url'));
  if (!ok) return null;
  const now = nowMs / 1000;
  const aud = claims.aud;
  if (!GOOGLE_ISSUERS.has(String(claims.iss))) return null;
  if (typeof aud !== 'string' || !audiences.includes(aud)) return null;
  if (typeof claims.exp !== 'number' || claims.exp < now - 60) return null;
  if (typeof claims.iat === 'number' && claims.iat > now + 300) return null;
  if (typeof claims.sub !== 'string' || typeof claims.email !== 'string') return null;
  if (claims.email_verified !== true && claims.email_verified !== 'true') return null;
  return { id: `google:${claims.sub}`, email: claims.email.toLowerCase() };
}

export interface GoogleVerifierOptions {
  /** OAuth client IDs whose ID tokens we accept (the mobile app's web client ID, at least). */
  clientIds?: string[];
  now?: () => number;
}

export function googleVerifier(fetchImpl: typeof fetch = fetch, ttlMs = 5 * 60_000, opts: GoogleVerifierOptions = {}): Verifier {
  const cache = new Map<string, { user: User | null; until: number }>();
  const now = opts.now ?? Date.now;
  const keys = googleKeys(fetchImpl, now);
  const audiences = (opts.clientIds ?? []).map((c) => c.trim()).filter(Boolean);
  return async (token) => {
    const key = createHash('sha256').update(token).digest('hex');
    const hit = cache.get(key);
    if (hit && hit.until > now()) return hit.user;
    if (JWT.test(token)) {
      const user = await verifyGoogleIdToken(token, audiences, keys, now()).catch(() => null);
      cache.set(key, { user, until: now() + (user ? ttlMs : 30_000) });
      if (cache.size > 1000) cache.delete(cache.keys().next().value!);
      return user;
    }
    let user: User | null = null;
    if (audiences.length) {
      // With our client IDs configured, an access token must also have been issued to one of them
      // (the Chrome extension's client), not to some other app the person signed in to.
      const info = await fetchImpl(`https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(token)}`, { signal: AbortSignal.timeout(5_000) });
      if (info.ok) {
        const b = (await info.json()) as { aud?: string; azp?: string; sub?: string; email?: string; email_verified?: string | boolean; expires_in?: string | number };
        const ours = audiences.includes(String(b.aud)) || audiences.includes(String(b.azp));
        const verified = b.email_verified === true || b.email_verified === 'true';
        if (ours && verified && b.sub && b.email && Number(b.expires_in ?? 0) > 0) user = { id: `google:${b.sub}`, email: b.email.toLowerCase() };
      }
      cache.set(key, { user, until: now() + (user ? ttlMs : 30_000) });
      if (cache.size > 1000) cache.delete(cache.keys().next().value!);
      return user;
    }
    const res = await fetchImpl('https://www.googleapis.com/oauth2/v3/userinfo', {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(5_000),
    });
    if (res.ok) {
      const b = (await res.json()) as { sub?: string; email?: string; email_verified?: boolean };
      if (b.sub && b.email && b.email_verified !== false) user = { id: `google:${b.sub}`, email: b.email.toLowerCase() };
    }
    cache.set(key, { user, until: now() + (user ? ttlMs : 30_000) });
    if (cache.size > 1000) cache.delete(cache.keys().next().value!);
    return user;
  };
}

/** Comma-separated list; empty means nobody (fail closed). "*" allows any verified Google account. */
export function emailAllowed(email: string, allowList: string): boolean {
  const list = allowList.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  return list.includes('*') || list.includes(email.toLowerCase());
}
