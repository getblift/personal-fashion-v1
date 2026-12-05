// Shopping links for the app: Buy and "Open store" go through our own redirect so every click is
// logged, and every network or retailer link carries the click ID as its sub-ID. Networks report
// a sale back to /v1/affiliate/postback with that sub-ID, which ties the sale to the click.
//
// Stores: Ajio, Amazon and Flipkart. Myntra is off for now: its affiliate programs mostly do not
// count orders placed in the Myntra app, so a link from Blift would usually earn nothing.
//
// Links always open in the phone's browser or the retailer's own app, never inside Blift
// (Amazon's Mobile Application Policy and Google Play's webview rule both forbid that).
import { randomUUID, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { ipLimiter } from './ratelimit.js';

export type Store = 'ajio' | 'amazon' | 'flipkart';
export const STORES: readonly Store[] = ['ajio', 'amazon', 'flipkart'];

/** Hosts a shared or stored product link may point to. Short links are resolved before use. */
const HOSTS: Record<Store, RegExp> = {
  amazon: /^(www\.)?(amazon\.in|amzn\.in|amzn\.to)$/,
  flipkart: /^(www\.|dl\.)?(flipkart\.com|fkrt\.it)$/,
  ajio: /^(www\.)?(ajio\.com|ajiio\.in)$/,
};
const MYNTRA = /^(www\.)?(myntra\.com|myntr\.it)$/;

export const STORE_HOME: Record<Store, string> = {
  ajio: 'https://www.ajio.com/',
  amazon: 'https://www.amazon.in/',
  flipkart: 'https://www.flipkart.com/',
};

export class UnsupportedStoreError extends Error {
  constructor(public readonly reason: 'myntra' | 'unknown') {
    super(reason === 'myntra' ? 'Myntra isn\'t supported yet. Try Ajio, Amazon or Flipkart.' : 'Blift works with Ajio, Amazon and Flipkart links.');
  }
}

/** Which store a link belongs to. Throws for Myntra and for anything else. */
export function storeOf(raw: string): Store {
  let u: URL;
  try { u = new URL(raw); } catch { throw new UnsupportedStoreError('unknown'); }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new UnsupportedStoreError('unknown');
  const host = u.hostname.toLowerCase();
  if (MYNTRA.test(host)) throw new UnsupportedStoreError('myntra');
  for (const s of STORES) if (HOSTS[s].test(host)) return s;
  throw new UnsupportedStoreError('unknown');
}

export interface AffiliateConfig {
  /** Amazon Associates tracking ID, e.g. "blift-21". Amazon has no per-click sub-ID for us, so
   *  Amazon sales are matched from the Associates report, not by postback. */
  amazonTag?: string;
  /** Flipkart affiliate ID (affid). The click ID goes in affExtParam1. */
  flipkartAffid?: string;
  /** Network deep-link template for Ajio, with {url} and {subid}, e.g. an INRDeals or Admitad
   *  deep link. Without it Ajio links open untracked. */
  ajioTemplate?: string;
  /** Shared secret networks send with every postback (?token=). Empty turns postbacks off. */
  postbackToken?: string;
}

export function affiliateConfigFromEnv(env: NodeJS.ProcessEnv): AffiliateConfig {
  const pick = (k: string) => { const v = env[k]?.trim(); return v && v !== 'unset' ? v : undefined; };
  const c: AffiliateConfig = {};
  const amazon = pick('AMAZON_ASSOCIATE_TAG'); if (amazon) c.amazonTag = amazon;
  const flipkart = pick('FLIPKART_AFFID'); if (flipkart) c.flipkartAffid = flipkart;
  const ajio = pick('AJIO_DEEPLINK_TEMPLATE'); if (ajio) c.ajioTemplate = ajio;
  const token = pick('AFFILIATE_POSTBACK_TOKEN'); if (token) c.postbackToken = token;
  return c;
}

export interface Tracked { url: string; tracked: boolean }

/** The link to send the shopper to, with our IDs added. Untracked when the store isn't set up. */
export function affiliateUrl(store: Store, productUrl: string, clickId: string, cfg: AffiliateConfig): Tracked {
  const u = new URL(productUrl);
  u.protocol = 'https:';
  switch (store) {
    case 'amazon': {
      if (!cfg.amazonTag) return { url: u.toString(), tracked: false };
      u.searchParams.delete('tag');
      u.searchParams.set('tag', cfg.amazonTag);
      return { url: u.toString(), tracked: true };
    }
    case 'flipkart': {
      if (!cfg.flipkartAffid) return { url: u.toString(), tracked: false };
      // Only the dl.flipkart.com/dl/... form is tracked inside the Flipkart app (Flipkart's
      // affiliate mobile-tracking note); plain links count on the website only.
      const path = u.pathname.startsWith('/dl/') ? u.pathname : `/dl${u.pathname === '/' ? '/' : u.pathname}`;
      const out = new URL(`https://dl.flipkart.com${path}`);
      for (const [k, v] of u.searchParams) if (!/^aff/i.test(k)) out.searchParams.set(k, v);
      out.searchParams.set('affid', cfg.flipkartAffid);
      out.searchParams.set('affExtParam1', clickId);
      return { url: out.toString(), tracked: true };
    }
    case 'ajio': {
      if (!cfg.ajioTemplate) return { url: u.toString(), tracked: false };
      return {
        url: cfg.ajioTemplate.replaceAll('{url}', encodeURIComponent(u.toString())).replaceAll('{subid}', encodeURIComponent(clickId)),
        tracked: true,
      };
    }
  }
}

// ---------- Storage ----------

export interface Click {
  id: string;
  store: Store;
  url: string;
  tracked: boolean;
  user: string | null;
  device: string | null;
  source: string;
  at: Date;
}

export type ConversionStatus = 'pending' | 'approved' | 'rejected';
export interface Conversion {
  network: string;
  orderId: string;
  clickId: string | null;
  status: ConversionStatus;
  saleAmount: number | null;
  commission: number | null;
  currency: string;
}

export interface AffiliateStore {
  addClick(c: Click): Promise<void>;
  getClick(id: string): Promise<Click | null>;
  /** Insert, or update status and amounts when the network sends the same order again. */
  upsertConversion(c: Conversion): Promise<void>;
}

export class MemoryAffiliateStore implements AffiliateStore {
  clicks = new Map<string, Click>();
  conversions = new Map<string, Conversion>();
  async addClick(c: Click) { this.clicks.set(c.id, c); }
  async getClick(id: string) { return this.clicks.get(id) ?? null; }
  async upsertConversion(c: Conversion) { this.conversions.set(`${c.network}:${c.orderId}`, c); }
}

export class PgAffiliateStore implements AffiliateStore {
  constructor(private readonly pool: pg.Pool) {}
  async addClick(c: Click) {
    await this.pool.query(
      `INSERT INTO affiliate_clicks (id, store, url, tracked, user_key, device_id, source, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [c.id, c.store, c.url, c.tracked, c.user, c.device, c.source, c.at],
    );
  }
  async getClick(id: string) {
    const r = await this.pool.query<{ id: string; store: Store; url: string; tracked: boolean; user_key: string | null; device_id: string | null; source: string; created_at: Date }>(
      'SELECT id, store, url, tracked, user_key, device_id, source, created_at FROM affiliate_clicks WHERE id = $1', [id]);
    const row = r.rows[0];
    return row ? { id: row.id, store: row.store, url: row.url, tracked: row.tracked, user: row.user_key, device: row.device_id, source: row.source, at: row.created_at } : null;
  }
  async upsertConversion(c: Conversion) {
    await this.pool.query(
      `INSERT INTO affiliate_conversions (network, order_id, click_id, status, sale_amount, commission, currency)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (network, order_id) DO UPDATE SET
         status = EXCLUDED.status, sale_amount = EXCLUDED.sale_amount, commission = EXCLUDED.commission,
         click_id = COALESCE(affiliate_conversions.click_id, EXCLUDED.click_id), updated_at = now()`,
      [c.network, c.orderId, c.clickId, c.status, c.saleAmount, c.commission, c.currency],
    );
  }
}

// ---------- Routes ----------

export interface AffiliateDeps {
  config: AffiliateConfig;
  store: AffiliateStore;
  /** Public base address of this API, used to build /go links. */
  publicUrl: string;
  /** Who is calling, if signed in (a hashed key), so a sale can be tied to a user later. */
  identify?: (req: import('fastify').FastifyRequest) => Promise<string | null>;
  now?: () => Date;
}

const STATUS: Record<string, ConversionStatus> = {
  pending: 'pending', approved: 'approved', confirmed: 'approved', paid: 'approved',
  rejected: 'rejected', declined: 'rejected', cancelled: 'rejected', canceled: 'rejected', returned: 'rejected',
};

function sameSecret(a: string, b: string): boolean {
  const x = Buffer.from(a); const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function money(v: unknown): number | null {
  const n = typeof v === 'string' ? Number(v.replace(/[, ]/g, '')) : typeof v === 'number' ? v : NaN;
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function registerAffiliate(app: FastifyInstance, deps: AffiliateDeps): void {
  const now = deps.now ?? (() => new Date());
  const base = deps.publicUrl.replace(/\/$/, '');
  // A shopper taps a handful of links a minute; this stops scripts filling the clicks table.
  const limit = ipLimiter(60, 600_000, () => now().getTime());

  // The app asks for a link, then opens it in the phone's browser; the redirect below logs nothing
  // new, so a repeated open of the same link is not counted twice.
  app.post('/v1/clicks', async (req, reply) => {
    if (!limit.take(req.ip)) return reply.code(429).send({ error: 'Too many taps. Try again in a few minutes.' });
    const body = (req.body ?? {}) as { url?: unknown; store?: unknown; source?: unknown };
    let store: Store;
    let target: string;
    try {
      if (typeof body.url === 'string' && body.url) {
        store = storeOf(body.url);
        target = body.url;
      } else if (typeof body.store === 'string' && (STORES as readonly string[]).includes(body.store)) {
        store = body.store as Store;
        target = STORE_HOME[store];
      } else if (body.store === 'myntra') {
        throw new UnsupportedStoreError('myntra');
      } else {
        return reply.code(400).send({ error: 'Send a product url or a store.' });
      }
    } catch (err) {
      if (err instanceof UnsupportedStoreError) return reply.code(422).send({ error: err.message, code: `unsupported_${err.reason}` });
      throw err;
    }
    const id = randomUUID();
    const source = typeof body.source === 'string' && /^[a-z_]{1,24}$/.test(body.source) ? body.source : 'app';
    // Amazon's Associates agreement forbids affiliate links from browser extensions (client-side
    // software) without Amazon's written approval, so extension taps on Amazon stay untracked.
    const link = source.startsWith('extension') && store === 'amazon'
      ? { url: new URL(target).toString(), tracked: false }
      : affiliateUrl(store, target, id, deps.config);
    const device = req.headers['x-device-id'];
    await deps.store.addClick({
      id, store, url: link.url, tracked: link.tracked,
      user: deps.identify ? await deps.identify(req).catch(() => null) : null,
      device: typeof device === 'string' && UUID.test(device) ? device.toLowerCase() : null,
      source, at: now(),
    });
    return { clickId: id, store, tracked: link.tracked, go: `${base}/go/${id}` };
  });

  app.get<{ Params: { id: string } }>('/go/:id', async (req, reply) => {
    if (!UUID.test(req.params.id)) return reply.code(404).send({ error: 'Unknown link.' });
    const click = await deps.store.getClick(req.params.id);
    if (!click) return reply.code(404).send({ error: 'Unknown link.' });
    reply.header('referrer-policy', 'no-referrer-when-downgrade');
    return reply.redirect(click.url, 302);
  });

  // Networks call this when a sale is tracked, approved or reversed (returns claw back).
  // Each network is set up with: ?token=<secret>&network=<name>&subid={subid}&order_id={order}
  // &status={status}&sale={amount}&commission={payout}&currency={currency}
  app.get('/v1/affiliate/postback', async (req, reply) => {
    const q = req.query as Record<string, string | undefined>;
    const secret = deps.config.postbackToken;
    if (!secret || typeof q.token !== 'string' || !sameSecret(q.token, secret)) return reply.code(403).send({ error: 'forbidden' });
    const network = (q.network ?? '').toLowerCase();
    const orderId = (q.order_id ?? q.transaction_id ?? '').slice(0, 120);
    const status = STATUS[(q.status ?? 'pending').toLowerCase()];
    if (!/^[a-z0-9_-]{2,30}$/.test(network) || !orderId || !status) return reply.code(400).send({ error: 'need network, order_id and a known status' });
    const sub = q.subid ?? q.sub_id ?? q.aff_sub ?? '';
    const clickId = UUID.test(sub) && (await deps.store.getClick(sub)) ? sub.toLowerCase() : null;
    await deps.store.upsertConversion({
      network, orderId, clickId, status,
      saleAmount: money(q.sale), commission: money(q.commission),
      currency: /^[A-Z]{3}$/.test(q.currency ?? '') ? q.currency! : 'INR',
    });
    req.log.info({ network, status, matched: clickId !== null }, 'affiliate postback');
    return { ok: true, matched: clickId !== null };
  });
}
