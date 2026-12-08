import { createPool, migrateUp } from '@stylist/db';
import { describe, expect, it } from 'vitest';
import { firstUrl, linkFacts } from '../src/clip-link.js';
import { CLIP_DAYS, MAX_CLIPS, MemoryClipStore, PgClipStore, registerClips, type ClipStoreApi } from '../src/clips.js';
import { buildServer } from '../src/server.js';
import Fastify from 'fastify';

const DEV_A = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const DEV_B = 'bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const PNG = `data:image/png;base64,${Buffer.from('fake-png').toString('base64')}`;
const MYNTRA = 'https://www.myntra.com/tshirts/roadster/roadster-men-black-cotton-pure-cotton-t-shirt/2163846/buy';
const FLIPKART = 'https://www.flipkart.com/roadster-men-solid-casual-shirt/p/itm6c0d5b8a3f1e2?pid=SHTFZ3QHYZGHABCD&lid=LSTSHT&marketplace=FLIPKART&cmpid=share';

describe('link facts', () => {
  it('finds the link in share text and drops tracking', () => {
    expect(firstUrl(`Check out this Roadster T-shirt on Myntra! ${MYNTRA}?utm_source=share.`)).toBe(`${MYNTRA}?utm_source=share`);
    const f = linkFacts(`${MYNTRA}?utm_source=share`)!;
    expect(f).toMatchObject({ store: 'myntra', productKey: 'myntra:2163846', url: MYNTRA, brand: 'Roadster', needsFollow: false });
    expect(f.title).toBe('Roadster Men Black Cotton Pure Cotton T Shirt');
    const k = linkFacts(FLIPKART)!;
    expect(k.productKey).toBe('flipkart:SHTFZ3QHYZGHABCD');
    expect(k.url).not.toContain('cmpid');
    expect(k.url).toContain('pid=SHTFZ3QHYZGHABCD');
  });
  it('the same product from different links is one key', () => {
    expect(linkFacts('https://www.amazon.in/Levis-Jeans/dp/B07XYZ1234?ref=x&tag=other-21')!.productKey)
      .toBe(linkFacts('https://amazon.in/gp/product/b07xyz1234')!.productKey);
  });
  it('short links are kept to follow later', () => {
    expect(linkFacts('https://myntr.it/abc123')).toMatchObject({ store: 'myntra', needsFollow: true });
    expect(linkFacts('https://dl.flipkart.com/s/xyz')).toMatchObject({ store: 'flipkart', needsFollow: true });
    expect(linkFacts('https://amzn.in/d/abc')).toMatchObject({ store: 'amazon', needsFollow: true });
  });
  it('refuses other sites', () => {
    expect(linkFacts('https://example.com/p/1')).toBeNull();
    expect(linkFacts('javascript:alert(1)')).toBeNull();
  });
});

function app(store: ClipStoreApi = new MemoryClipStore(), opts: { now?: () => Date } = {}) {
  const a = Fastify({ logger: false });
  registerClips(a, {
    store, ...(opts.now ? { now: opts.now } : {}),
    whoIs: async (req) => (req.headers.authorization === 'Bearer good' ? 'u:alice' : null),
  });
  return a;
}
const dev = (id = DEV_A) => ({ 'x-device-id': id });

describe('/v1/clips', () => {
  it('saves a share at once, from the link alone', async () => {
    const a = app();
    const r = await a.inject({ method: 'POST', url: '/v1/clips', headers: dev(), payload: { text: `Look! ${MYNTRA}?utm_source=x`, source: 'share' } });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ store: 'myntra', title: 'Roadster Men Black Cotton Pure Cotton T Shirt', slot: 'Top', status: 'pending', image: null, pinned: false });
    const list = (await a.inject({ url: '/v1/clips', headers: dev() })).json();
    expect(list.clips).toHaveLength(1);
    expect(list.keepsDays).toBe(CLIP_DAYS);
  });

  it('needs a device ID or sign-in', async () => {
    const a = app();
    expect((await a.inject({ method: 'POST', url: '/v1/clips', payload: { url: MYNTRA } })).statusCode).toBe(401);
    expect((await a.inject({ method: 'POST', url: '/v1/clips', headers: { 'x-device-id': 'nope' }, payload: { url: MYNTRA } })).statusCode).toBe(401);
  });

  it('explains shares it cannot clip', async () => {
    const a = app();
    const other = await a.inject({ method: 'POST', url: '/v1/clips', headers: dev(), payload: { text: 'https://example.com/shirt' } });
    expect(other.statusCode).toBe(422);
    expect(other.json().code).toBe('unsupported_store');
    const none = await a.inject({ method: 'POST', url: '/v1/clips', headers: dev(), payload: { text: 'just words' } });
    expect(none.json().code).toBe('no_link');
    // A screenshot with no link is still a clip.
    const shot = await a.inject({ method: 'POST', url: '/v1/clips', headers: dev(), payload: { image: PNG, slot: 'Shoes', source: 'screenshot' } });
    expect(shot.json()).toMatchObject({ store: 'other', status: 'ready', slot: 'Shoes', source: 'screenshot' });
  });

  it('sharing the same product twice keeps one clip and refreshes it', async () => {
    let t = new Date('2026-12-01T10:00:00Z');
    const a = app(new MemoryClipStore(), { now: () => t });
    const first = (await a.inject({ method: 'POST', url: '/v1/clips', headers: dev(), payload: { url: MYNTRA } })).json();
    t = new Date('2026-12-03T10:00:00Z');
    const again = (await a.inject({ method: 'POST', url: '/v1/clips', headers: dev(), payload: { text: `${MYNTRA}?utm_campaign=y` } })).json();
    expect(again.id).toBe(first.id);
    expect(again.expiresAt).toBe('2026-12-06T10:00:00.000Z');
    expect((await a.inject({ url: '/v1/clips', headers: dev() })).json().clips).toHaveLength(1);
  });

  it('clears clips 3 days after last use, unless pinned', async () => {
    let t = new Date('2026-12-01T10:00:00Z');
    const a = app(new MemoryClipStore(), { now: () => t });
    const keep = (await a.inject({ method: 'POST', url: '/v1/clips', headers: dev(), payload: { url: MYNTRA } })).json();
    await a.inject({ method: 'POST', url: '/v1/clips', headers: dev(), payload: { url: FLIPKART } });
    await a.inject({ method: 'PATCH', url: `/v1/clips/${keep.id}`, headers: dev(), payload: { pinned: true } });
    t = new Date('2026-12-04T10:00:01Z');
    const left = (await a.inject({ url: '/v1/clips', headers: dev() })).json().clips;
    expect(left.map((c: { id: string }) => c.id)).toEqual([keep.id]);
    expect(left[0].expiresAt).toBeNull();
  });

  it('the phone fills in what it read from the page', async () => {
    const a = app();
    const c = (await a.inject({ method: 'POST', url: '/v1/clips', headers: dev(), payload: { url: 'https://www.ajio.com/p/469581234_black' } })).json();
    expect(c.slot).toBeNull();
    const done = await a.inject({ method: 'PATCH', url: `/v1/clips/${c.id}`, headers: dev(), payload: { title: 'Slim Fit Chinos', price: 1299.5, image: PNG } });
    expect(done.json()).toMatchObject({ title: 'Slim Fit Chinos', price: 1299.5, slot: 'Bottom', status: 'ready', image: `/v1/clips/${c.id}/image` });
    const img = await a.inject({ url: `/v1/clips/${c.id}/image`, headers: dev() });
    expect(img.headers['content-type']).toBe('image/png');
    expect(img.body).toBe('fake-png');
    // Bad input is refused.
    expect((await a.inject({ method: 'PATCH', url: `/v1/clips/${c.id}`, headers: dev(), payload: { image: 'data:text/html;base64,PGI+' } })).statusCode).toBe(400);
    expect((await a.inject({ method: 'PATCH', url: `/v1/clips/${c.id}`, headers: dev(), payload: { url: MYNTRA } })).statusCode).toBe(400);
  });

  it('a followed short link that turns out to be a clip already merges into it', async () => {
    const a = app();
    const full = (await a.inject({ method: 'POST', url: '/v1/clips', headers: dev(), payload: { url: MYNTRA } })).json();
    const short = (await a.inject({ method: 'POST', url: '/v1/clips', headers: dev(), payload: { url: 'https://myntr.it/abc' } })).json();
    expect(short.id).not.toBe(full.id);
    expect((await a.inject({ method: 'PATCH', url: `/v1/clips/${short.id}`, headers: dev(), payload: { url: MYNTRA } })).json()).toEqual({ merged: true });
    const list = (await a.inject({ url: '/v1/clips', headers: dev() })).json().clips;
    expect(list.map((c: { id: string }) => c.id)).toEqual([full.id]);
  });

  it('one phone never sees or changes another phone\'s clips', async () => {
    const a = app();
    const c = (await a.inject({ method: 'POST', url: '/v1/clips', headers: dev(DEV_A), payload: { url: MYNTRA, image: PNG } })).json();
    expect((await a.inject({ url: '/v1/clips', headers: dev(DEV_B) })).json().clips).toEqual([]);
    expect((await a.inject({ url: `/v1/clips/${c.id}/image`, headers: dev(DEV_B) })).statusCode).toBe(404);
    expect((await a.inject({ method: 'PATCH', url: `/v1/clips/${c.id}`, headers: dev(DEV_B), payload: { pinned: true } })).statusCode).toBe(404);
    expect((await a.inject({ method: 'DELETE', url: `/v1/clips/${c.id}`, headers: dev(DEV_B) })).statusCode).toBe(404);
    expect((await a.inject({ method: 'DELETE', url: `/v1/clips/${c.id}`, headers: dev(DEV_A) })).json()).toEqual({ ok: true });
    expect((await a.inject({ url: '/v1/clips', headers: dev(DEV_A) })).json().clips).toEqual([]);
  });

  it('after sign-in, the phone\'s clips move to the user; the user\'s own copy wins', async () => {
    const a = app();
    const signed = { authorization: 'Bearer good', ...dev() };
    const mine = (await a.inject({ method: 'POST', url: '/v1/clips', headers: signed, payload: { url: MYNTRA } })).json();
    await a.inject({ method: 'POST', url: '/v1/clips', headers: dev(), payload: { url: MYNTRA } });
    await a.inject({ method: 'POST', url: '/v1/clips', headers: dev(), payload: { url: FLIPKART } });
    expect((await a.inject({ method: 'POST', url: '/v1/clips/claim', headers: dev() })).statusCode).toBe(401);
    expect((await a.inject({ method: 'POST', url: '/v1/clips/claim', headers: signed })).json()).toEqual({ moved: 1 });
    const list = (await a.inject({ url: '/v1/clips', headers: signed })).json().clips;
    expect(list).toHaveLength(2);
    expect(list.some((c: { id: string }) => c.id === mine.id)).toBe(true);
    expect((await a.inject({ url: '/v1/clips', headers: dev() })).json().clips).toEqual([]);
  });

  it('keeps at most 50 clips, dropping the oldest unpinned', async () => {
    let t = new Date('2026-12-01T00:00:00Z');
    const a = app(new MemoryClipStore(), { now: () => t });
    const ids: string[] = [];
    for (let i = 0; i < MAX_CLIPS + 2; i++) {
      t = new Date(t.getTime() + 1000);
      ids.push((await a.inject({ method: 'POST', url: '/v1/clips', headers: dev(), payload: { url: `https://www.amazon.in/dp/B0${String(i).padStart(8, '0')}` } })).json().id);
    }
    const list = (await a.inject({ url: '/v1/clips', headers: dev() })).json().clips as { id: string }[];
    expect(list).toHaveLength(MAX_CLIPS);
    expect(list.map((c) => c.id)).not.toContain(ids[0]);
    expect(list.map((c) => c.id)).not.toContain(ids[1]);
  });

  it('reads the page on the server when it can, but never Myntra', async () => {
    const seen: string[] = [];
    const store = new MemoryClipStore();
    const a = Fastify({ logger: false });
    registerClips(a, {
      store, whoIs: async () => null,
      readPage: async (url) => { seen.push(url); return { url, title: 'Men Slim Fit Shirt', image: PNG, price: 999 }; },
    });
    await a.inject({ method: 'POST', url: '/v1/clips', headers: dev(), payload: { url: MYNTRA } });
    const c = (await a.inject({ method: 'POST', url: '/v1/clips', headers: dev(), payload: { url: FLIPKART } })).json();
    await new Promise((r) => setTimeout(r, 10));
    expect(seen).toEqual([linkFacts(FLIPKART)!.url]);
    const after = (await a.inject({ url: '/v1/clips', headers: dev() })).json().clips.find((x: { id: string }) => x.id === c.id);
    expect(after).toMatchObject({ status: 'ready', price: 999, image: `/v1/clips/${c.id}/image` });
  });

  it('is wired into the server for signed-in and code users', async () => {
    const s = buildServer({
      pool: null, version: 't', logger: false,
      me: { verifier: async () => null, accessCode: 'right-code', allowedEmails: '*', blobs: null, generator: null, maxGarments: 3, check: false, clips: { store: new MemoryClipStore() } } as never,
    });
    const r = await s.inject({ method: 'POST', url: '/v1/clips', headers: { 'x-access-code': 'right-code', ...dev() }, payload: { url: MYNTRA } });
    expect(r.statusCode).toBe(200);
    const pre = await s.inject({ method: 'OPTIONS', url: '/v1/clips/x', headers: { origin: 'chrome-extension://hpclhbchhihihiamgekdojdhpknhggna', 'access-control-request-method': 'DELETE' } });
    expect(String(pre.headers['access-control-allow-methods'])).toContain('DELETE');
  });
});

const dbUrl = process.env.TEST_DATABASE_URL;
(dbUrl ? describe : describe.skip)('PgClipStore', () => {
  it('dedupes, expires, merges and claims like the memory store', async () => {
    const pool = createPool(dbUrl!);
    await migrateUp(pool);
    const owner = `d:${crypto.randomUUID()}`;
    const user = `u:${crypto.randomUUID()}`;
    try {
      let t = new Date('2026-12-01T10:00:00Z');
      const a = app(new PgClipStore(pool), { now: () => t });
      const h = { 'x-device-id': owner.slice(2) };
      const first = (await a.inject({ method: 'POST', url: '/v1/clips', headers: h, payload: { url: MYNTRA } })).json();
      const again = (await a.inject({ method: 'POST', url: '/v1/clips', headers: h, payload: { url: MYNTRA, image: PNG } })).json();
      expect(again).toMatchObject({ id: first.id, status: 'ready' });
      const short = (await a.inject({ method: 'POST', url: '/v1/clips', headers: h, payload: { url: 'https://myntr.it/z' } })).json();
      expect((await a.inject({ method: 'PATCH', url: `/v1/clips/${short.id}`, headers: h, payload: { url: MYNTRA } })).json()).toEqual({ merged: true });
      await a.inject({ method: 'POST', url: '/v1/clips', headers: h, payload: { url: FLIPKART } });
      await a.inject({ method: 'PATCH', url: `/v1/clips/${first.id}`, headers: h, payload: { pinned: true, price: 499 } });
      t = new Date('2026-12-05T10:00:00Z');
      const left = (await a.inject({ url: '/v1/clips', headers: h })).json().clips;
      expect(left).toHaveLength(1);
      expect(left[0]).toMatchObject({ id: first.id, price: 499 });
      const store = new PgClipStore(pool);
      expect(await store.claim(owner, user)).toBe(2);
      expect((await store.list(user, t)).map((c) => c.id)).toEqual([first.id]);
    } finally {
      await pool.query('DELETE FROM clips WHERE owner = ANY($1)', [[owner, user]]);
      await pool.end();
    }
  });
});
