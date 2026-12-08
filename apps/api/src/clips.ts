// The tray. Sharing a product into Blift (from the phone's share sheet, a pasted link, a
// screenshot, or the Chrome extension) saves a clip at once, with what the link itself tells us.
// The photo, price and a better title are filled in later, by the phone (which stores don't block)
// or by this server when it can read the page.
//
// Clips belong to the signed-in user, or to the phone's random device ID before sign-in (moved to
// the user by POST /v1/clips/claim). A clip is cleared 3 days after it was last touched, unless it
// is pinned (used in a look); the shopper can delete one any time.
import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type pg from 'pg';
import { firstUrl, linkFacts, slotFor, type ClipStore as Store, type Slot } from './clip-link.js';
import { ipLimiter } from './ratelimit.js';

export const CLIP_DAYS = 3;
export const MAX_CLIPS = 50;
const MAX_IMAGE = 1_500_000;
const SLOTS = ['Top', 'Bottom', 'Layer', 'Shoes', 'Dress'] as const;

export interface Clip {
  id: string;
  owner: string;
  store: Store | 'other';
  productKey: string;
  url: string;
  title: string | null;
  brand: string | null;
  price: number | null;
  slot: Slot | null;
  hasImage: boolean;
  status: 'pending' | 'ready' | 'failed';
  source: string;
  attempts: number;
  pinned: boolean;
  createdAt: Date;
  touchedAt: Date;
}

export interface ClipPatch {
  url?: string; productKey?: string; title?: string; brand?: string | null; price?: number | null; slot?: Slot | null;
  image?: { bytes: Buffer; type: string }; status?: Clip['status']; pinned?: boolean; attempts?: number;
}

export interface ClipStoreApi {
  /** Insert, or touch the owner's existing clip for the same product. */
  upsert(c: Omit<Clip, 'hasImage'> & { image?: { bytes: Buffer; type: string } }): Promise<Clip>;
  list(owner: string, now: Date): Promise<Clip[]>;
  get(owner: string, id: string): Promise<Clip | null>;
  image(owner: string, id: string): Promise<{ bytes: Buffer; type: string } | null>;
  /** Returns null when the patch merged it into the owner's other clip of the same product. */
  update(owner: string, id: string, patch: ClipPatch, now: Date): Promise<Clip | null>;
  remove(owner: string, id: string): Promise<boolean>;
  /** Moves a device's clips to a user; the user's own clip wins when both have the product. */
  claim(from: string, to: string): Promise<number>;
  /** Drops the oldest unpinned clips beyond the cap. */
  trim(owner: string, max: number): Promise<void>;
}

const expired = (c: Pick<Clip, 'pinned' | 'touchedAt'>, now: Date) => !c.pinned && now.getTime() - c.touchedAt.getTime() > CLIP_DAYS * 86_400_000;

export class MemoryClipStore implements ClipStoreApi {
  rows = new Map<string, Clip & { image?: { bytes: Buffer; type: string } }>();
  private find(owner: string, key: string) { return [...this.rows.values()].find((r) => r.owner === owner && r.productKey === key); }
  async upsert(c: Omit<Clip, 'hasImage'> & { image?: { bytes: Buffer; type: string } }) {
    const old = this.find(c.owner, c.productKey);
    if (old) {
      old.touchedAt = c.touchedAt;
      if (c.image && !old.image) { old.image = c.image; old.hasImage = true; old.status = 'ready'; }
      if (c.slot && !old.slot) old.slot = c.slot;
      return this.strip(old);
    }
    const row = { ...c, hasImage: Boolean(c.image) };
    this.rows.set(c.id, row);
    return this.strip(row);
  }
  private strip(r: Clip & { image?: unknown }): Clip { const out: Clip & { image?: unknown } = { ...r }; delete out.image; return out; }
  async list(owner: string, now: Date) {
    return [...this.rows.values()].filter((r) => r.owner === owner && !expired(r, now)).sort((a, b) => b.touchedAt.getTime() - a.touchedAt.getTime()).map((r) => this.strip(r));
  }
  async get(owner: string, id: string) { const r = this.rows.get(id); return r && r.owner === owner ? this.strip(r) : null; }
  async image(owner: string, id: string) { const r = this.rows.get(id); return r && r.owner === owner ? r.image ?? null : null; }
  async update(owner: string, id: string, patch: ClipPatch, now: Date) {
    const r = this.rows.get(id);
    if (!r || r.owner !== owner) return null;
    if (patch.productKey && patch.productKey !== r.productKey) {
      const other = this.find(owner, patch.productKey);
      if (other) { this.rows.delete(id); other.touchedAt = now; return null; }
    }
    const { image, ...rest } = patch;
    Object.assign(r, Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined)));
    if (image) { r.image = image; r.hasImage = true; }
    return this.strip(r);
  }
  async remove(owner: string, id: string) { const r = this.rows.get(id); if (!r || r.owner !== owner) return false; this.rows.delete(id); return true; }
  async claim(from: string, to: string) {
    let n = 0;
    for (const r of [...this.rows.values()].filter((x) => x.owner === from)) {
      if (this.find(to, r.productKey)) this.rows.delete(r.id); else { r.owner = to; n++; }
    }
    return n;
  }
  async trim(owner: string, max: number) {
    const mine = [...this.rows.values()].filter((r) => r.owner === owner && !r.pinned).sort((a, b) => b.touchedAt.getTime() - a.touchedAt.getTime());
    const pinned = [...this.rows.values()].filter((r) => r.owner === owner && r.pinned).length;
    for (const r of mine.slice(Math.max(0, max - pinned))) this.rows.delete(r.id);
  }
}

const COLS = 'id, owner, store, product_key, url, title, brand, price, slot, image IS NOT NULL AS has_image, status, source, attempts, pinned, created_at, touched_at';
interface Row { id: string; owner: string; store: Clip['store']; product_key: string; url: string; title: string | null; brand: string | null; price: string | null; slot: Slot | null; has_image: boolean; status: Clip['status']; source: string; attempts: number; pinned: boolean; created_at: Date; touched_at: Date }
const fromRow = (r: Row): Clip => ({
  id: r.id, owner: r.owner, store: r.store, productKey: r.product_key, url: r.url, title: r.title, brand: r.brand,
  price: r.price === null ? null : Number(r.price), slot: r.slot, hasImage: r.has_image, status: r.status, source: r.source,
  attempts: r.attempts, pinned: r.pinned, createdAt: r.created_at, touchedAt: r.touched_at,
});

export class PgClipStore implements ClipStoreApi {
  constructor(private readonly pool: pg.Pool) {}
  async upsert(c: Omit<Clip, 'hasImage'> & { image?: { bytes: Buffer; type: string } }) {
    const r = await this.pool.query<Row>(
      `INSERT INTO clips (id, owner, store, product_key, url, title, brand, price, slot, image, image_type, status, source, attempts, pinned, created_at, touched_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
       ON CONFLICT (owner, product_key) DO UPDATE SET
         touched_at = EXCLUDED.touched_at,
         slot = COALESCE(clips.slot, EXCLUDED.slot),
         image = COALESCE(clips.image, EXCLUDED.image),
         image_type = COALESCE(clips.image_type, EXCLUDED.image_type),
         status = CASE WHEN clips.image IS NULL AND EXCLUDED.image IS NOT NULL THEN 'ready' ELSE clips.status END
       RETURNING ${COLS}`,
      [c.id, c.owner, c.store, c.productKey, c.url, c.title, c.brand, c.price, c.slot, c.image?.bytes ?? null, c.image?.type ?? null,
        c.status, c.source, c.attempts, c.pinned, c.createdAt, c.touchedAt],
    );
    return fromRow(r.rows[0]!);
  }
  async list(owner: string, now: Date) {
    const r = await this.pool.query<Row>(
      `SELECT ${COLS} FROM clips WHERE owner = $1 AND (pinned OR touched_at > $2::timestamptz - make_interval(days => $3)) ORDER BY touched_at DESC`,
      [owner, now, CLIP_DAYS]);
    return r.rows.map(fromRow);
  }
  async get(owner: string, id: string) {
    const r = await this.pool.query<Row>(`SELECT ${COLS} FROM clips WHERE owner = $1 AND id = $2`, [owner, id]);
    return r.rows[0] ? fromRow(r.rows[0]) : null;
  }
  async image(owner: string, id: string) {
    const r = await this.pool.query<{ image: Buffer | null; image_type: string | null }>('SELECT image, image_type FROM clips WHERE owner = $1 AND id = $2', [owner, id]);
    const row = r.rows[0];
    return row?.image ? { bytes: row.image, type: row.image_type ?? 'image/jpeg' } : null;
  }
  async update(owner: string, id: string, patch: ClipPatch, now: Date) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      if (patch.productKey) {
        const other = await client.query<{ id: string }>('SELECT id FROM clips WHERE owner = $1 AND product_key = $2 AND id <> $3', [owner, patch.productKey, id]);
        if (other.rows[0]) {
          await client.query('UPDATE clips SET touched_at = $1 WHERE id = $2', [now, other.rows[0].id]);
          await client.query('DELETE FROM clips WHERE owner = $1 AND id = $2', [owner, id]);
          await client.query('COMMIT');
          return null;
        }
      }
      const sets: string[] = []; const vals: unknown[] = [owner, id];
      const put = (col: string, v: unknown) => { vals.push(v); sets.push(`${col} = $${vals.length}`); };
      if (patch.url !== undefined) put('url', patch.url);
      if (patch.productKey !== undefined) put('product_key', patch.productKey);
      if (patch.title !== undefined) put('title', patch.title);
      if (patch.brand !== undefined) put('brand', patch.brand);
      if (patch.price !== undefined) put('price', patch.price);
      if (patch.slot !== undefined) put('slot', patch.slot);
      if (patch.status !== undefined) put('status', patch.status);
      if (patch.pinned !== undefined) put('pinned', patch.pinned);
      if (patch.attempts !== undefined) put('attempts', patch.attempts);
      if (patch.image) { put('image', patch.image.bytes); put('image_type', patch.image.type); }
      if (!sets.length) { await client.query('COMMIT'); return this.get(owner, id); }
      const r = await client.query<Row>(`UPDATE clips SET ${sets.join(', ')} WHERE owner = $1 AND id = $2 RETURNING ${COLS}`, vals);
      await client.query('COMMIT');
      return r.rows[0] ? fromRow(r.rows[0]) : null;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }
  async remove(owner: string, id: string) {
    return ((await this.pool.query('DELETE FROM clips WHERE owner = $1 AND id = $2', [owner, id])).rowCount ?? 0) > 0;
  }
  async claim(from: string, to: string) {
    await this.pool.query('DELETE FROM clips d WHERE d.owner = $1 AND EXISTS (SELECT 1 FROM clips u WHERE u.owner = $2 AND u.product_key = d.product_key)', [from, to]);
    return (await this.pool.query('UPDATE clips SET owner = $2 WHERE owner = $1', [from, to])).rowCount ?? 0;
  }
  async trim(owner: string, max: number) {
    await this.pool.query(
      `DELETE FROM clips WHERE id IN (
         SELECT id FROM clips WHERE owner = $1 AND NOT pinned ORDER BY touched_at DESC
         OFFSET GREATEST(0, $2 - (SELECT count(*) FROM clips WHERE owner = $1 AND pinned)))`,
      [owner, max]);
  }
}

// ---------- Routes ----------

export interface ClipDeps {
  store: ClipStoreApi;
  /** The signed-in user's owner key ('u:<key>'), or null when not signed in or not allowed. */
  whoIs: (req: FastifyRequest) => Promise<string | null>;
  /** Reads a product page on the server; when it works, the clip gets its photo straight away. */
  readPage?: (url: string) => Promise<{ url: string; title: string; image: string; price: number | null }>;
  now?: () => Date;
}

const DEVICE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** data:image/jpeg;base64,… → bytes, or a readable problem. */
export function decodeDataImage(v: unknown): { bytes: Buffer; type: string } | string {
  if (typeof v !== 'string') return 'Send the photo as a data URL.';
  const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(v);
  if (!m) return 'The photo must be a JPEG, PNG or WebP data URL.';
  const bytes = Buffer.from(m[2]!, 'base64');
  if (bytes.length > MAX_IMAGE) return 'The photo is too large (1.5 MB at most).';
  return { bytes, type: m[1]! };
}

function view(c: Clip) {
  return {
    id: c.id, store: c.store, url: c.url, title: c.title, brand: c.brand, price: c.price, slot: c.slot,
    image: c.hasImage ? `/v1/clips/${c.id}/image` : null, status: c.status, source: c.source, pinned: c.pinned,
    clippedAt: c.createdAt.toISOString(), expiresAt: c.pinned ? null : new Date(c.touchedAt.getTime() + CLIP_DAYS * 86_400_000).toISOString(),
  };
}

export function registerClips(app: FastifyInstance, deps: ClipDeps): void {
  const now = deps.now ?? (() => new Date());
  const limit = ipLimiter(120, 600_000, () => now().getTime());

  /** Signed-in user, else this phone's device ID. */
  async function owner(req: FastifyRequest): Promise<string | null> {
    const user = await deps.whoIs(req).catch(() => null);
    if (user) return user;
    const d = req.headers['x-device-id'];
    return typeof d === 'string' && DEVICE.test(d) ? `d:${d.toLowerCase()}` : null;
  }

  app.post('/v1/clips', { bodyLimit: 3 * 1024 * 1024 }, async (req, reply) => {
    if (!limit.take(req.ip)) return reply.code(429).send({ error: 'Too many clips at once. Try again in a few minutes.' });
    const who = await owner(req);
    if (!who) return reply.code(401).send({ error: 'Missing device ID.' });
    const b = (req.body ?? {}) as { text?: unknown; url?: unknown; image?: unknown; slot?: unknown; title?: unknown; source?: unknown };
    const raw = typeof b.url === 'string' ? b.url : typeof b.text === 'string' ? firstUrl(b.text.slice(0, 4000)) : null;
    const facts = raw ? linkFacts(raw) : null;
    let image: { bytes: Buffer; type: string } | undefined;
    if (b.image !== undefined) {
      const d = decodeDataImage(b.image);
      if (typeof d === 'string') return reply.code(400).send({ error: d });
      image = d;
    }
    if (!facts && !image) {
      return reply.code(422).send({
        error: raw ? 'Blift can clip from Myntra, Flipkart, Amazon and Ajio. For other stores, add a screenshot.' : 'That share had no product link. Share the product page, or add a screenshot.',
        code: raw ? 'unsupported_store' : 'no_link',
      });
    }
    const slot = typeof b.slot === 'string' && (SLOTS as readonly string[]).includes(b.slot) ? b.slot as Slot : null;
    const title = typeof b.title === 'string' && b.title.trim() ? b.title.trim().slice(0, 200) : facts?.title ?? null;
    const t = now();
    const clip = await deps.store.upsert({
      id: randomUUID(), owner: who, store: facts?.store ?? 'other',
      // A screenshot without a link is its own product.
      productKey: facts?.productKey ?? `shot:${randomUUID()}`,
      url: facts?.url ?? '', title, brand: facts?.brand ?? null, price: null,
      slot: slot ?? (title ? slotFor(title) : null),
      status: image ? 'ready' : 'pending',
      source: typeof b.source === 'string' && /^[a-z_]{1,20}$/.test(b.source) ? b.source : 'share',
      attempts: 0, pinned: false, createdAt: t, touchedAt: t, ...(image ? { image } : {}),
    });
    await deps.store.trim(who, MAX_CLIPS);

    // Try the page from here once, without making the phone wait. The phone keeps trying if this fails.
    if (!clip.hasImage && facts && !facts.needsFollow && deps.readPage && clip.store !== 'myntra') {
      void deps.readPage(facts.url).then(async (p) => {
        const img = decodeDataImage(p.image);
        if (typeof img === 'string') return;
        await deps.store.update(who, clip.id, { title: p.title, price: p.price, image: img, status: 'ready', slot: clip.slot ?? slotFor(p.title) }, now());
      }).catch(() => undefined);
    }
    return view(clip);
  });

  app.get('/v1/clips', async (req, reply) => {
    const who = await owner(req);
    if (!who) return reply.code(401).send({ error: 'Missing device ID.' });
    return { clips: (await deps.store.list(who, now())).map(view), keepsDays: CLIP_DAYS, max: MAX_CLIPS };
  });

  app.get<{ Params: { id: string } }>('/v1/clips/:id/image', async (req, reply) => {
    const who = await owner(req);
    if (!who || !DEVICE.test(req.params.id)) return reply.code(404).send({ error: 'Not found.' });
    const img = await deps.store.image(who, req.params.id);
    if (!img) return reply.code(404).send({ error: 'Not found.' });
    return reply.header('content-type', img.type).header('cache-control', 'private, max-age=3600').send(img.bytes);
  });

  // The phone fills in what it read from the page; also used to pin, re-slot or rename.
  app.patch<{ Params: { id: string } }>('/v1/clips/:id', { bodyLimit: 3 * 1024 * 1024 }, async (req, reply) => {
    const who = await owner(req);
    if (!who || !DEVICE.test(req.params.id)) return reply.code(404).send({ error: 'Not found.' });
    const cur = await deps.store.get(who, req.params.id);
    if (!cur) return reply.code(404).send({ error: 'Not found.' });
    const b = (req.body ?? {}) as Record<string, unknown>;
    const patch: ClipPatch = {};
    if (typeof b.url === 'string') {
      const f = linkFacts(b.url);
      if (!f) return reply.code(400).send({ error: 'That link isn\'t from a supported store.' });
      if (f.store !== cur.store) return reply.code(400).send({ error: 'The link moved to a different store.' });
      patch.url = f.url;
      patch.productKey = f.productKey;
      if (!cur.title && f.title) patch.title = f.title;
      if (!cur.brand && f.brand) patch.brand = f.brand;
    }
    if (typeof b.title === 'string' && b.title.trim()) patch.title = b.title.trim().slice(0, 200);
    if (typeof b.brand === 'string') patch.brand = b.brand.trim().slice(0, 80) || null;
    if (typeof b.price === 'number' && Number.isFinite(b.price) && b.price >= 0 && b.price < 10_000_000) patch.price = Math.round(b.price * 100) / 100;
    if (b.slot === null || (typeof b.slot === 'string' && (SLOTS as readonly string[]).includes(b.slot))) patch.slot = b.slot as Slot | null;
    if (typeof b.pinned === 'boolean') patch.pinned = b.pinned;
    if (b.image !== undefined) {
      const d = decodeDataImage(b.image);
      if (typeof d === 'string') return reply.code(400).send({ error: d });
      patch.image = d;
      patch.status = 'ready';
    }
    if (b.status === 'failed' && !cur.hasImage) { patch.status = 'failed'; patch.attempts = cur.attempts + 1; }
    if (patch.title && !cur.slot && patch.slot === undefined) patch.slot = slotFor(patch.title);
    const out = await deps.store.update(who, cur.id, patch, now());
    if (!out) return { merged: true };
    return view(out);
  });

  app.delete<{ Params: { id: string } }>('/v1/clips/:id', async (req, reply) => {
    const who = await owner(req);
    if (!who || !DEVICE.test(req.params.id)) return reply.code(404).send({ error: 'Not found.' });
    return (await deps.store.remove(who, req.params.id)) ? { ok: true } : reply.code(404).send({ error: 'Not found.' });
  });

  // After sign-in: the clips made on this phone become the user's.
  app.post('/v1/clips/claim', async (req, reply) => {
    const user = await deps.whoIs(req).catch(() => null);
    if (!user) return reply.code(401).send({ error: 'Please sign in again.' });
    const d = req.headers['x-device-id'];
    if (typeof d !== 'string' || !DEVICE.test(d)) return reply.code(400).send({ error: 'Missing device ID.' });
    const moved = await deps.store.claim(`d:${d.toLowerCase()}`, user);
    await deps.store.trim(user, MAX_CLIPS);
    return { moved };
  });
}
