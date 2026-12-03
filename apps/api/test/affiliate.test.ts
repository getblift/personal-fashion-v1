import { describe, expect, it } from 'vitest';
import { affiliateUrl, MemoryAffiliateStore, storeOf, UnsupportedStoreError } from '../src/affiliate.js';
import { metaTag, resolveProduct, slotFor } from '../src/products.js';
import { buildServer } from '../src/server.js';

const CLICK = '3f2b8a1e-1111-4222-8333-444455556666';

describe('storeOf', () => {
  it('knows the three stores and their short links', () => {
    expect(storeOf('https://www.amazon.in/dp/B0ABC')).toBe('amazon');
    expect(storeOf('https://amzn.in/d/xyz')).toBe('amazon');
    expect(storeOf('https://www.flipkart.com/p/itm1')).toBe('flipkart');
    expect(storeOf('https://dl.flipkart.com/dl/p/itm1')).toBe('flipkart');
    expect(storeOf('https://www.ajio.com/p/123')).toBe('ajio');
  });
  it('refuses Myntra with its own reason', () => {
    expect(() => storeOf('https://www.myntra.com/shirts/1')).toThrow(UnsupportedStoreError);
    try { storeOf('https://myntr.it/abc'); } catch (e) { expect((e as UnsupportedStoreError).reason).toBe('myntra'); }
  });
  it('refuses look-alike hosts', () => {
    expect(() => storeOf('https://amazon.in.evil.com/dp/1')).toThrow();
    expect(() => storeOf('https://evilflipkart.com/p')).toThrow();
    expect(() => storeOf('javascript:alert(1)')).toThrow();
  });
});

describe('affiliateUrl', () => {
  it('Amazon: replaces any existing tag with ours', () => {
    const r = affiliateUrl('amazon', 'https://www.amazon.in/dp/B0ABC?tag=someone-21&th=1', CLICK, { amazonTag: 'blift-21' });
    const u = new URL(r.url);
    expect(r.tracked).toBe(true);
    expect(u.searchParams.getAll('tag')).toEqual(['blift-21']);
    expect(u.searchParams.get('th')).toBe('1');
  });
  it('Flipkart: uses the dl.flipkart.com/dl form so app orders count, with the click ID', () => {
    const r = affiliateUrl('flipkart', 'https://www.flipkart.com/shirt/p/itm123?pid=SHT1&affid=other', CLICK, { flipkartAffid: 'blift' });
    const u = new URL(r.url);
    expect(u.host).toBe('dl.flipkart.com');
    expect(u.pathname).toBe('/dl/shirt/p/itm123');
    expect(u.searchParams.get('pid')).toBe('SHT1');
    expect(u.searchParams.get('affid')).toBe('blift');
    expect(u.searchParams.get('affExtParam1')).toBe(CLICK);
  });
  it('Ajio: fills the network template', () => {
    const r = affiliateUrl('ajio', 'https://www.ajio.com/p/123', CLICK, { ajioTemplate: 'https://net.example/deeplink?u={url}&sub={subid}' });
    expect(r.url).toBe(`https://net.example/deeplink?u=${encodeURIComponent('https://www.ajio.com/p/123')}&sub=${CLICK}`);
  });
  it('untracked, unchanged link when a store is not set up', () => {
    expect(affiliateUrl('ajio', 'https://www.ajio.com/p/1', CLICK, {})).toEqual({ url: 'https://www.ajio.com/p/1', tracked: false });
  });
});

function server(store = new MemoryAffiliateStore()) {
  const app = buildServer({
    pool: null, version: 't', logger: false,
    affiliate: { config: { amazonTag: 'blift-21', flipkartAffid: 'blift', postbackToken: 's3cret' }, store, publicUrl: 'https://api.test/' },
  });
  return { app, store };
}

describe('click and postback routes', () => {
  it('logs a click and redirects to the tagged link', async () => {
    const { app, store } = server();
    const r = await app.inject({ method: 'POST', url: '/v1/clicks', payload: { url: 'https://www.amazon.in/dp/B0X', source: 'buy' }, headers: { 'x-device-id': CLICK } });
    expect(r.statusCode).toBe(200);
    const b = r.json() as { clickId: string; go: string; tracked: boolean };
    expect(b.go).toBe(`https://api.test/go/${b.clickId}`);
    expect(store.clicks.get(b.clickId)?.device).toBe(CLICK);
    const go = await app.inject({ method: 'GET', url: `/go/${b.clickId}` });
    expect(go.statusCode).toBe(302);
    expect(go.headers.location).toContain('tag=blift-21');
  });
  it('opens a store home page from the store buttons', async () => {
    const { app } = server();
    const r = await app.inject({ method: 'POST', url: '/v1/clicks', payload: { store: 'flipkart', source: 'store_button' } });
    expect(r.statusCode).toBe(200);
    const go = await app.inject({ method: 'GET', url: `/go/${(r.json() as { clickId: string }).clickId}` });
    expect(go.headers.location).toMatch(/^https:\/\/dl\.flipkart\.com\/dl\/\?affid=blift&affExtParam1=/);
  });
  it('refuses Myntra', async () => {
    const { app } = server();
    const a = await app.inject({ method: 'POST', url: '/v1/clicks', payload: { store: 'myntra' } });
    const b = await app.inject({ method: 'POST', url: '/v1/clicks', payload: { url: 'https://www.myntra.com/1' } });
    expect([a.statusCode, b.statusCode]).toEqual([422, 422]);
    expect((b.json() as { code: string }).code).toBe('unsupported_myntra');
  });
  it('limits clicks per address', async () => {
    const { app } = server();
    const codes = new Set<number>();
    for (let i = 0; i < 61; i++) codes.add((await app.inject({ method: 'POST', url: '/v1/clicks', payload: { store: 'amazon' } })).statusCode);
    expect([...codes]).toEqual([200, 429]);
  });
  it('unknown /go IDs are 404, not an open redirect', async () => {
    const { app } = server();
    expect((await app.inject({ method: 'GET', url: '/go/not-a-uuid' })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: `/go/${CLICK}` })).statusCode).toBe(404);
  });
  it('postback: needs the token, ties the sale to the click, and a return updates it', async () => {
    const { app, store } = server();
    const c = await app.inject({ method: 'POST', url: '/v1/clicks', payload: { url: 'https://www.flipkart.com/p/1' } });
    const id = (c.json() as { clickId: string }).clickId;
    expect((await app.inject({ method: 'GET', url: `/v1/affiliate/postback?token=wrong&network=cuelinks&order_id=1&status=pending` })).statusCode).toBe(403);
    const ok = await app.inject({ method: 'GET', url: `/v1/affiliate/postback?token=s3cret&network=cuelinks&order_id=OD1&status=pending&subid=${id}&sale=1,299&commission=97.4` });
    expect(ok.json()).toEqual({ ok: true, matched: true });
    await app.inject({ method: 'GET', url: `/v1/affiliate/postback?token=s3cret&network=cuelinks&order_id=OD1&status=returned&subid=${id}&sale=1299&commission=0` });
    expect(store.conversions.get('cuelinks:OD1')).toMatchObject({ clickId: id, status: 'rejected', saleAmount: 1299, commission: 0 });
  });
});

describe('product previews', () => {
  it('reads meta tags in either attribute order', () => {
    expect(metaTag('<meta property="og:title" content="Men Slim Fit Shirt &amp; Tie">', 'og:title')).toBe('Men Slim Fit Shirt & Tie');
    expect(metaTag('<meta content="https://x/y.jpg" property="og:image" />', 'og:image')).toBe('https://x/y.jpg');
  });
  it('puts items in the right slot', () => {
    expect(slotFor('Men Lavender Dobby Formal Shirt')).toBe('Top');
    expect(slotFor('Women Shirt Dress')).toBe('Dress');
    expect(slotFor('Men Denim Jacket with Shirt Collar')).toBe('Layer');
    expect(slotFor('Relaxed Fit Jeans')).toBe('Bottom');
    expect(slotFor('White Leather Sneakers')).toBe('Shoes');
    expect(slotFor('Steel Water Bottle')).toBeNull();
  });
  it('follows a short link, reads the preview and fetches the image', async () => {
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
    const calls: string[] = [];
    const fetchImpl = (async (url: string) => {
      calls.push(url);
      if (url.startsWith('https://amzn.in/')) return new Response(null, { status: 301, headers: { location: 'https://www.amazon.in/dp/B0X' } });
      if (url.startsWith('https://www.amazon.in/')) return new Response('<meta property="og:title" content="Ecru Wide-Leg Trousers"><meta property="og:image" content="https://m.media-amazon.com/images/I/a.jpg">', { headers: { 'content-type': 'text/html' } });
      if (url.startsWith('https://m.media-amazon.com/')) return new Response(jpeg, { headers: { 'content-type': 'image/jpeg' } });
      return new Response('', { status: 404 });
    }) as typeof fetch;
    const p = await resolveProduct('https://amzn.in/d/abc', { fetchImpl });
    expect(p).toMatchObject({ store: 'amazon', title: 'Ecru Wide-Leg Trousers', slot: 'Bottom' });
    expect(p.image).toBe(`data:image/jpeg;base64,${jpeg.toString('base64')}`);
    expect(calls).toHaveLength(3);
  });
  it('reads Amazon pages that have no preview tags', async () => {
    const fetchImpl = (async (url: string) => url.includes('amazon.in/dp')
      ? new Response('<title>Amazon.in</title><span id="productTitle" class="a"> Men Slim Fit  Cotton Shirt </span><img data-old-hires="https://m.media-amazon.com/images/I/x.jpg">')
      : new Response(Buffer.from([0xff, 0xd8, 0xff]), { headers: { 'content-type': 'image/jpeg' } })) as unknown as typeof fetch;
    const p = await resolveProduct('https://www.amazon.in/dp/B0X', { fetchImpl });
    expect(p).toMatchObject({ title: 'Men Slim Fit Cotton Shirt', slot: 'Top' });
  });
  it('never follows a redirect off the store, and never fetches images from other hosts', async () => {
    const offsite = (async () => new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest' } })) as unknown as typeof fetch;
    await expect(resolveProduct('https://www.ajio.com/p/1', { fetchImpl: offsite })).rejects.toThrow();
    const badImage = (async (url: string) => url.includes('ajio.com/p')
      ? new Response('<meta property="og:title" content="Kurta"><meta property="og:image" content="https://evil.example/a.jpg">')
      : new Response('x')) as unknown as typeof fetch;
    await expect(resolveProduct('https://www.ajio.com/p/1', { fetchImpl: badImage })).rejects.toThrow();
  });
  it('the route refuses Myntra and rate-limits per address', async () => {
    let t = 0;
    const app = buildServer({ pool: null, version: 't', logger: false, products: { fetchImpl: (async () => new Response('', { status: 404 })) as unknown as typeof fetch, now: () => t } });
    const m = await app.inject({ method: 'POST', url: '/v1/products/resolve', payload: { url: 'https://www.myntra.com/1' } });
    expect((m.json() as { code: string }).code).toBe('unsupported_myntra');
    for (let i = 0; i < 29; i++) await app.inject({ method: 'POST', url: '/v1/products/resolve', payload: { url: 'https://www.ajio.com/p/1' } });
    expect((await app.inject({ method: 'POST', url: '/v1/products/resolve', payload: { url: 'https://www.ajio.com/p/1' } })).statusCode).toBe(429);
    t = 700_000;
    expect((await app.inject({ method: 'POST', url: '/v1/products/resolve', payload: { url: 'https://www.ajio.com/p/1' } })).statusCode).toBe(422);
  });
});
