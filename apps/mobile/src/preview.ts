// Reads a shared product link on the phone itself, the way the phone's browser would open it.
// Stores often refuse requests from cloud servers (Ajio answers our server with 403), but not
// from a phone, so this is tried first; the server's reader is the fallback.
import * as FileSystem from 'expo-file-system/legacy';
import * as ImageManipulator from 'expo-image-manipulator';
import type { Resolved } from './api';

const HOSTS: Record<Resolved['store'], RegExp> = {
  myntra: /^(www\.)?(myntra\.com|myntr\.it)$/,
  amazon: /^(www\.)?(amazon\.in|amzn\.in|amzn\.to)$/,
  flipkart: /^(www\.|dl\.)?(flipkart\.com|fkrt\.it)$/,
  ajio: /^(www\.)?(ajio\.com|ajiio\.in)$/,
};

export class LinkError extends Error {}

export function storeOfUrl(raw: string): Resolved['store'] {
  let u: URL;
  try { u = new URL(raw); } catch { throw new LinkError('That doesn\'t look like a product link.'); }
  const host = u.hostname.toLowerCase();
  for (const s of Object.keys(HOSTS) as Resolved['store'][]) if (HOSTS[s].test(host)) return s;
  throw new LinkError('Blift works with Myntra, Flipkart, Amazon and Ajio links.');
}

// Same slot words as the API (apps/api/src/products.ts).
const SLOT_WORDS: [NonNullable<Resolved['slot']>, RegExp][] = [
  ['Dress', /\b(dress|gown|jumpsuit|saree|sari|lehenga|anarkali|co-?ords?|playsuit|kurta sets?|kurti sets?)\b/i],
  ['Shoes', /\b(shoes?|sneakers?|loafers?|boots?|sandals?|heels|slippers|mojaris?|juttis?|flip-?flops|derby|oxfords?|brogues?)\b/i],
  ['Layer', /\b(jacket|blazer|coat|overshirt|shacket|cardigan|hoodie|sweatshirt|nehru|waistcoat|bomber|gilet|shrug)\b/i],
  ['Bottom', /\b(jeans|trousers?|pants|chinos|shorts|skirt|joggers|leggings|palazzos?|pyjamas?|churidar|salwar|dhoti|cargos?)\b/i],
  ['Top', /\b(shirt|t-?shirt|tshirts?|tee|polo|top|kurta|kurti|blouse|tank|vest|henley|sweater|pullover|tunic)\b/i],
];
export function slotFor(title: string): Resolved['slot'] {
  for (const [slot, re] of SLOT_WORDS) if (re.test(title)) return slot;
  return null;
}

const decode = (s: string) => s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, '\'').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n))).replace(/\s+/g, ' ').trim();

function meta(html: string, key: string): string | null {
  const k = key.replace(/[.:]/g, (c) => `\\${c}`);
  const m = new RegExp(`<meta[^>]+(?:property|name)=["']${k}["'][^>]*content=["']([^"']*)["']`, 'i').exec(html)
    ?? new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*(?:property|name)=["']${k}["']`, 'i').exec(html);
  return m?.[1] ? decode(m[1]) : null;
}

/** Title, main photo and price from a product page: preview tags first, then each store's own markup. */
export function readProductPage(html: string): { title: string; image: string; price: number | null } | null {
  const tag = (re: RegExp) => { const m = re.exec(html)?.[1]; return m ? decode(m) : null; };
  const title = meta(html, 'og:title')
    ?? tag(/<span[^>]+id=["']productTitle["'][^>]*>([\s\S]{1,400}?)<\/span>/i) // Amazon
    ?? meta(html, 'title')
    ?? tag(/<title[^>]*>([^<]{1,300})<\/title>/i);
  const image = meta(html, 'og:image') ?? meta(html, 'twitter:image')
    ?? /data-old-hires=["'](https:[^"']+)["']/i.exec(html)?.[1] // Amazon main photo
    ?? /"hiRes":"(https:[^"]+)"/.exec(html)?.[1]
    ?? /<link[^>]+rel=["']image_src["'][^>]+href=["'](https:[^"']+)["']/i.exec(html)?.[1]
    ?? null;
  if (!title || !image) return null;
  const raw = meta(html, 'product:price:amount') ?? meta(html, 'og:price:amount');
  const n = raw ? Number(raw.replace(/[, ]/g, '')) : NaN;
  return { title: title.replace(/\s*[:|-]\s*(Amazon\.in|Flipkart\.com|AJIO|Myntra).*$/i, '').replace(/^Buy\s+/i, '').replace(/(\s+-)+\s+Apparel for \w+$/i, '').slice(0, 300), image, price: Number.isFinite(n) ? n : null };
}

/**
 * Gives up on a store that never answers (Myntra can hold a phone's request open), so the clip
 * moves on to "Add a screenshot" instead of reading forever.
 */
async function withTimeout<T>(ms: number, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const ctl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => { ctl.abort(); reject(new Error('The store took too long.')); }, ms); });
  try {
    return await Promise.race([run(ctl.signal), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** Store logos and icons are never a product photo (same rule as the Chrome extension). */
export function productImage(src: string, store: Resolved['store']): boolean {
  if (/logo|icon|sprite|placeholder|\.svg(\?|$)/i.test(src)) return false;
  if (store === 'myntra') return /assets\.myntassets\.com\/.*\/assets\/images\//i.test(src);
  return true;
}

/** A local image as a JPEG data URL, at most 1200 px tall (what the try-on needs). */
export async function imageDataUrl(uri: string): Promise<string> {
  const r = await ImageManipulator.manipulateAsync(uri, [{ resize: { height: 1200 } }], { compress: 0.85, format: ImageManipulator.SaveFormat.JPEG, base64: true });
  return `data:image/jpeg;base64,${r.base64}`;
}

export async function resolveOnDevice(url: string): Promise<Resolved> {
  storeOfUrl(url);
  const res = await withTimeout(15_000, (signal) => fetch(url, {
    signal,
    headers: { 'user-agent': 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36', accept: 'text/html', 'accept-language': 'en-IN' },
  }));
  if (!res.ok) throw new Error(`page ${res.status}`);
  const finalUrl = res.url || url;
  const store = storeOfUrl(finalUrl);
  const html = (await res.text()).slice(0, 3_000_000);
  const p = readProductPage(html);
  if (!p) throw new Error('no preview');
  if (!productImage(p.image, store)) throw new Error('no product photo');
  const local = `${FileSystem.cacheDirectory}item-${Date.now()}`;
  // Foreground download: the default background session crashes on iOS (expo-file-system 58,
  // an executor check in its lazy background session), and a photo needs no background transfer.
  const dl = await withTimeout(20_000, () => FileSystem.downloadAsync(new URL(p.image, finalUrl).toString(), local, { sessionType: FileSystem.FileSystemSessionType.FOREGROUND }));
  if (dl.status !== 200) throw new Error(`image ${dl.status}`);
  const image = await imageDataUrl(dl.uri);
  await FileSystem.deleteAsync(dl.uri, { idempotent: true });
  return { store, url: finalUrl, title: p.title, image, price: p.price, slot: slotFor(p.title) };
}
