import { generateKeyPairSync, sign } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { googleVerifier } from '../src/auth.js';

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' };
const WEB = '123-web.apps.googleusercontent.com';
const NOW = 1_800_000_000_000;

const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
function token(claims: Record<string, unknown>, header: Record<string, unknown> = { alg: 'RS256', kid: 'k1', typ: 'JWT' }, key = privateKey) {
  const body = `${b64(header)}.${b64({ iss: 'https://accounts.google.com', aud: WEB, sub: '42', email: 'Me@Example.com', email_verified: true, iat: NOW / 1000, exp: NOW / 1000 + 3600, ...claims })}`;
  return `${body}.${sign('RSA-SHA256', Buffer.from(body), key).toString('base64url')}`;
}

function verifier() {
  let certFetches = 0;
  const fetchImpl = (async (url: string) => {
    if (url.includes('/certs')) { certFetches++; return new Response(JSON.stringify({ keys: [jwk] }), { headers: { 'cache-control': 'public, max-age=20000' } }); }
    return new Response('{}', { status: 401 });
  }) as typeof fetch;
  return { v: googleVerifier(fetchImpl, 60_000, { clientIds: [WEB], now: () => NOW }), certFetches: () => certFetches };
}

describe('Google ID tokens (mobile sign-in)', () => {
  it('accepts a valid token for our client ID', async () => {
    const { v } = verifier();
    expect(await v(token({}))).toEqual({ id: 'google:42', email: 'me@example.com' });
  });
  it('refuses a token issued to another app', async () => {
    expect(await verifier().v(token({ aud: 'someone-else.apps.googleusercontent.com' }))).toBeNull();
  });
  it('refuses expired, wrong-issuer and unverified-email tokens', async () => {
    const { v } = verifier();
    expect(await v(token({ exp: NOW / 1000 - 3600 }))).toBeNull();
    expect(await v(token({ iss: 'https://evil.example' }))).toBeNull();
    expect(await v(token({ email_verified: false }))).toBeNull();
  });
  it('refuses a token signed with another key, or with alg none', async () => {
    const other = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
    const { v } = verifier();
    expect(await v(token({}, undefined, other))).toBeNull();
    const t = token({});
    const [, p] = t.split('.');
    expect(await v(`${b64({ alg: 'none', kid: 'k1' })}.${p}.`)).toBeNull();
  });
  it('without configured client IDs, ID tokens are refused (fail closed)', async () => {
    const v = googleVerifier((async () => new Response(JSON.stringify({ keys: [jwk] }))) as unknown as typeof fetch, 60_000, { now: () => NOW });
    expect(await v(token({}))).toBeNull();
  });
  it('fetches Google keys once and reuses them', async () => {
    const { v, certFetches } = verifier();
    await v(token({ sub: '1' }));
    await v(token({ sub: '2' }));
    expect(certFetches()).toBe(1);
  });
});

describe('Google access tokens (Chrome extension)', () => {
  const EXT = '999-ext.apps.googleusercontent.com';
  const info = (b: object) => (async (url: string) => url.includes('tokeninfo')
    ? new Response(JSON.stringify(b)) : new Response('{}', { status: 500 })) as unknown as typeof fetch;
  it('accepts a token issued to our extension client', async () => {
    const v = googleVerifier(info({ aud: EXT, azp: EXT, sub: '7', email: 'A@b.com', email_verified: 'true', expires_in: '3000' }), 60_000, { clientIds: [WEB, EXT], now: () => NOW });
    expect(await v('ya29.token')).toEqual({ id: 'google:7', email: 'a@b.com' });
  });
  it('refuses an access token issued to some other app', async () => {
    const v = googleVerifier(info({ aud: 'other.apps.googleusercontent.com', sub: '7', email: 'a@b.com', email_verified: 'true', expires_in: '3000' }), 60_000, { clientIds: [WEB, EXT], now: () => NOW });
    expect(await v('ya29.token')).toBeNull();
  });
});
