// Turns a product link the shopper shared into Blift into an item: title, main image, price and
// which slot it fills. This reads the page's own preview tags (Open Graph), the same thing a
// messaging app reads to show a link preview, once per share. It never crawls or follows other
// links. When a network product feed is set up, items should come from the feed instead.
import type { FastifyInstance } from 'fastify';
import { storeOf, UnsupportedStoreError, type Store } from './affiliate.js';
import { ipLimiter } from './ratelimit.js';

export type Slot = 'Top' | 'Bottom' | 'Layer' | 'Shoes' | 'Dress';

export interface ResolvedProduct {
  store: Store;
  url: string;
  title: string;
  image: string; // data URL, so the app can send it straight to a try-on
  price: number | null;
  slot: Slot | null;
}

// Order matters: "shirt dress" is a dress, "jacket" beats "shirt" for an overshirt jacket.
const SLOT_WORDS: [Slot, RegExp][] = [
  ['Dress', /\b(dress|gown|jumpsuit|saree|sari|lehenga|anarkali|co-?ord|playsuit)\b/i],
  ['Shoes', /\b(shoes?|sneakers?|loafers?|boots?|sandals?|heels|slippers|mojaris?|juttis?|flip-?flops|derby|oxfords?|brogues?)\b/i],
  ['Layer', /\b(jacket|blazer|coat|overshirt|shacket|cardigan|hoodie|sweatshirt|nehru|waistcoat|bomber|gilet|shrug)\b/i],
  ['Bottom', /\b(jeans|trousers?|pants|chinos|shorts|skirt|joggers|leggings|palazzos?|pyjamas?|churidar|salwar|dhoti|cargos?)\b/i],
  ['Top', /\b(shirt|t-?shirt|tee|polo|top|kurta|kurti|blouse|tank|vest|henley|sweater|pullover|tunic)\b/i],
];

export function slotFor(title: string): Slot | null {
  for (const [slot, re] of SLOT_WORDS) if (re.test(title)) return slot;
  return null;
}

function decodeEntities(s: string): string {
  return s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, '\'').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)));
}

/** Reads <meta property|name="key" content="..."> in either attribute order. */
export function metaTag(html: string, key: string): string | null {
  const k = key.replace(/[.:]/g, (c) => `\\${c}`);
  const a = new RegExp(`<meta[^>]+(?:property|name)=["']${k}["'][^>]*content=["']([^"']*)["']`, 'i').exec(html);
  const b = a ?? new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*(?:property|name)=["']${k}["']`, 'i').exec(html);
  return b?.[1] ? decodeEntities(b[1]).trim() : null;
}

export interface PreviewDeps {
  fetchImpl?: typeof fetch;
  /** Max bytes read from a page or an image. */
  maxBytes?: number;
}

async function readCapped(res: Response, max: number): Promise<Buffer> {
  const reader = res.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const chunks: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.length;
    if (n > max) { await reader.cancel(); throw new Error('too large'); }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

// Image CDNs the three stores serve product photos from.
const IMAGE_HOSTS = /(^|\.)(media-amazon\.com|ssl-images-amazon\.com|flixcart\.com|ajio\.com|jiocommerce\.io|rilstaticasset\.akamaized\.net)$/i;

/**
 * Follows redirects by hand so every hop is checked against the store hosts: a short link may
 * redirect, but never to anywhere else (no requests to internal addresses).
 */
async function fetchChecked(url: string, check: (u: URL) => boolean, f: typeof fetch, accept: string): Promise<Response> {
  let current = url;
  for (let hop = 0; hop < 5; hop++) {
    const u = new URL(current);
    if (u.protocol !== 'https:' || !check(u)) throw new UnsupportedStoreError('unknown');
    const res = await f(current, {
      redirect: 'manual',
      headers: { accept, 'user-agent': 'Mozilla/5.0 (compatible; BliftLinkPreview/1.0)', 'accept-language': 'en-IN' },
      signal: AbortSignal.timeout(8_000),
    });
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      current = new URL(res.headers.get('location')!, current).toString();
      continue;
    }
    return res;
  }
  throw new Error('too many redirects');
}

export async function resolveProduct(url: string, deps: PreviewDeps = {}): Promise<ResolvedProduct> {
  const f = deps.fetchImpl ?? fetch;
  const max = deps.maxBytes ?? 2 * 1024 * 1024;
  storeOf(url); // refuses Myntra and unknown links before any request
  const isStore = (u: URL) => { try { storeOf(u.toString()); return true; } catch { return false; } };
  const page = await fetchChecked(url, isStore, f, 'text/html');
  if (!page.ok) throw new Error(`page ${page.status}`);
  const finalUrl = page.url && page.url.startsWith('https://') ? page.url : url;
  const store = storeOf(finalUrl);
  const html = (await readCapped(page, max)).toString('utf8');
  // Preview tags first, then each store's own markup (Amazon has no og:image on product pages).
  const title = metaTag(html, 'og:title')
    ?? /<span[^>]+id=["']productTitle["'][^>]*>([\s\S]{1,400}?)<\/span>/i.exec(html)?.[1]?.replace(/\s+/g, ' ').trim()
    ?? metaTag(html, 'title')
    ?? /<title[^>]*>([^<]{1,300})<\/title>/i.exec(html)?.[1]?.trim() ?? '';
  const imageUrl = metaTag(html, 'og:image') ?? metaTag(html, 'twitter:image')
    ?? /data-old-hires=["'](https:[^"']+)["']/i.exec(html)?.[1]
    ?? /"hiRes":"(https:[^"]+)"/.exec(html)?.[1]
    ?? null;
  if (!title || !imageUrl) throw new Error('no preview');
  const priceRaw = metaTag(html, 'product:price:amount') ?? metaTag(html, 'og:price:amount');
  const price = priceRaw && Number.isFinite(Number(priceRaw.replace(/[, ]/g, ''))) ? Number(priceRaw.replace(/[, ]/g, '')) : null;

  const img = await fetchChecked(new URL(imageUrl, finalUrl).toString(), (u) => IMAGE_HOSTS.test(u.hostname), f, 'image/*');
  const type = (img.headers.get('content-type') ?? '').split(';')[0]!.trim();
  if (!img.ok || !/^image\/(jpeg|png|webp)$/.test(type)) throw new Error('bad image');
  const bytes = await readCapped(img, max);
  const clean = decodeEntities(title).slice(0, 300);
  return { store, url: finalUrl, title: clean, image: `data:${type};base64,${bytes.toString('base64')}`, price, slot: slotFor(clean) };
}

/** Each address may resolve this many links per 10 minutes, so the server can't be used to hammer a store. */
export const RESOLVE_PER_10_MIN = 30;

export function registerProducts(app: FastifyInstance, deps: PreviewDeps & { now?: () => number } = {}): void {
  const limit = ipLimiter(RESOLVE_PER_10_MIN, 600_000, deps.now);
  app.post('/v1/products/resolve', async (req, reply) => {
    if (!limit.take(req.ip)) return reply.code(429).send({ error: 'Too many links at once. Try again in a few minutes.' });
    const url = (req.body as { url?: unknown } | null)?.url;
    if (typeof url !== 'string' || url.length > 2048) return reply.code(400).send({ error: 'Send a product link.' });
    try {
      return await resolveProduct(url, deps);
    } catch (err) {
      if (err instanceof UnsupportedStoreError) return reply.code(422).send({ error: err.message, code: `unsupported_${err.reason}` });
      req.log.warn({ err: String(err).slice(0, 120) }, 'product preview failed');
      return reply.code(422).send({ error: 'We couldn\'t read that product. Try sharing it again, or add a screenshot.', code: 'no_preview' });
    }
  });
}
