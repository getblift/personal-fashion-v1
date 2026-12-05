import { describe, expect, it } from 'vitest';
import { MemoryAffiliateStore } from '../src/affiliate.js';
import { buildServer } from '../src/server.js';

const EXT = 'chrome-extension://hpclhbchhihihiamgekdojdhpknhggna';

function server() {
  return buildServer({
    pool: null, version: 't', logger: false,
    affiliate: { config: { amazonTag: 'blift-21', flipkartAffid: 'blift' }, store: new MemoryAffiliateStore(), publicUrl: 'https://api.test' },
  });
}

describe('Chrome extension support', () => {
  it('answers CORS preflights from the extension, and only from it', async () => {
    const app = server();
    const ok = await app.inject({ method: 'OPTIONS', url: '/v1/me', headers: { origin: EXT, 'access-control-request-method': 'GET' } });
    expect(ok.statusCode).toBe(204);
    expect(ok.headers['access-control-allow-origin']).toBe(EXT);
    expect(String(ok.headers['access-control-allow-headers'])).toContain('x-access-code');
    const other = await app.inject({ method: 'OPTIONS', url: '/v1/me', headers: { origin: 'https://evil.example', 'access-control-request-method': 'GET' } });
    expect(other.headers['access-control-allow-origin']).toBeUndefined();
  });
  it('Amazon links from the extension carry no affiliate tag; Flipkart ones do', async () => {
    const app = server();
    const go = async (url: string) => {
      const r = (await app.inject({ method: 'POST', url: '/v1/clicks', payload: { url, source: 'extension_buy' } })).json() as { clickId: string; tracked: boolean };
      return { tracked: r.tracked, to: String((await app.inject({ url: `/go/${r.clickId}` })).headers.location) };
    };
    expect(await go('https://www.amazon.in/dp/B0X')).toEqual({ tracked: false, to: 'https://www.amazon.in/dp/B0X' });
    expect((await go('https://www.flipkart.com/p/1')).to).toContain('affid=blift');
  });
  it('a wrong access code gets its own message', async () => {
    const app = buildServer({
      pool: null, version: 't', logger: false,
      me: { verifier: async () => null, accessCode: 'right-code', allowedEmails: '*', blobs: null, generator: null, maxGarments: 3, check: false } as never,
    });
    const r = await app.inject({ url: '/v1/me', headers: { 'x-access-code': 'wrong', 'x-device-id': 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee' } });
    expect(r.statusCode).toBe(401);
    expect(r.json()).toMatchObject({ code: 'bad_access_code' });
  });
});
