// What a shared product link tells us on its own, with no request to the store: which store,
// the product's ID (so the same product shared twice is one clip), and a readable name and brand
// from the address. Shared links are often short links (myntr.it/…, amzn.in/d/…); those get their
// real ID once the phone has followed them.

export type ClipStore = 'myntra' | 'flipkart' | 'amazon' | 'ajio';

const HOSTS: [ClipStore, RegExp][] = [
  ['myntra', /^(www\.|m\.)?(myntra\.com|myntr\.it)$/],
  ['flipkart', /^(www\.|dl\.)?(flipkart\.com|fkrt\.it)$/],
  ['amazon', /^(www\.|m\.)?(amazon\.in|amzn\.in|amzn\.to)$/],
  ['ajio', /^(www\.)?(ajio\.com|ajiio\.in)$/],
];
const SHORT = /^(myntr\.it|amzn\.in|amzn\.to|fkrt\.it|ajiio\.in)$/;

export interface LinkFacts {
  store: ClipStore;
  /** Clean address: tracking and other people's affiliate codes removed. */
  url: string;
  /** Store + product ID, or the clean address for a short link not followed yet. */
  productKey: string;
  /** True for a short link or a page that isn't a product page yet. */
  needsFollow: boolean;
  title: string | null;
  brand: string | null;
}

/** The first web address in shared text ("Check out this on Myntra https://…"). */
export function firstUrl(text: string): string | null {
  const m = /https?:\/\/[^\s<>"'`]+/i.exec(text);
  return m ? m[0].replace(/[).,!?]+$/, '') : null;
}

const words = (slug: string) => decodeURIComponent(slug).replace(/[-_+]+/g, ' ').replace(/\s+/g, ' ').trim();
const titleCase = (s: string) => s.replace(/\b([a-z])/g, (c) => c.toUpperCase());

// Query parameters worth keeping (they pick the product or its variant); everything else is
// tracking, sharing or someone else's affiliate code.
const KEEP: Record<ClipStore, RegExp> = {
  amazon: /^(th|psc)$/,
  flipkart: /^(pid|lid)$/,
  ajio: /^$/,
  myntra: /^$/,
};

export function linkFacts(raw: string): LinkFacts | null {
  let u: URL;
  try { u = new URL(raw); } catch { return null; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  const host = u.hostname.toLowerCase();
  const store = HOSTS.find(([, re]) => re.test(host))?.[0];
  if (!store) return null;

  const clean = new URL(`https://${host}${u.pathname}`);
  for (const [k, v] of u.searchParams) if (KEEP[store].test(k)) clean.searchParams.set(k, v);
  const url = clean.toString();
  const base = { store, url, title: null, brand: null };
  if (SHORT.test(host) || (store === 'flipkart' && /^\/(s|dl\/s)\//.test(u.pathname)) || (store === 'amazon' && /^\/d\//.test(u.pathname))) {
    return { ...base, productKey: `${store}:${url}`, needsFollow: true };
  }

  const p = u.pathname;
  let id: string | null = null;
  let slug: string | null = null;
  let brand: string | null = null;
  if (store === 'myntra') {
    const m = /^\/(?:[^/]+\/)?([^/]+)\/([^/]+)\/(\d{5,})(?:\/buy)?\/?$/.exec(p);
    if (m) { brand = m[1]!; slug = m[2]!; id = m[3]!; }
    else id = /\/(\d{5,})(?:\/buy)?\/?$/.exec(p)?.[1] ?? null;
  } else if (store === 'flipkart') {
    id = u.searchParams.get('pid') ?? /\/p\/(itm[a-z0-9]+)/i.exec(p)?.[1] ?? null;
    slug = /^\/([^/]+)\/p\//.exec(p)?.[1] ?? null;
  } else if (store === 'amazon') {
    id = /\/(?:dp|gp\/product|gp\/aw\/d)\/([A-Z0-9]{10})/i.exec(p)?.[1]?.toUpperCase() ?? null;
    slug = /^\/([^/]+)\/dp\//.exec(p)?.[1] ?? null;
  } else if (store === 'ajio') {
    id = /\/p\/([a-z0-9_]+)/i.exec(p)?.[1] ?? null;
    slug = /^\/([^/]+)\/p\//.exec(p)?.[1] ?? null;
  }
  if (!id) return { ...base, productKey: `${store}:${url}`, needsFollow: true };
  const t = slug ? titleCase(words(slug)) : null;
  return { store, url, productKey: `${store}:${id}`, needsFollow: false, title: t ? t.slice(0, 200) : null, brand: brand ? titleCase(words(brand)).slice(0, 80) : null };
}

export type Slot = 'Top' | 'Bottom' | 'Layer' | 'Shoes' | 'Dress';

// Order matters: "shirt dress" is a dress, "jacket" beats "shirt" for an overshirt jacket.
const SLOT_WORDS: [Slot, RegExp][] = [
  ['Dress', /\b(dress|gown|jumpsuit|saree|sari|lehenga|anarkali|co-?ords?|playsuit|kurta sets?|kurti sets?)\b/i],
  ['Shoes', /\b(shoes?|sneakers?|loafers?|boots?|sandals?|heels|slippers|mojaris?|juttis?|flip-?flops|derby|oxfords?|brogues?)\b/i],
  ['Layer', /\b(jacket|blazer|coat|overshirt|shacket|cardigan|hoodie|sweatshirt|nehru|waistcoat|bomber|gilet|shrug)\b/i],
  ['Bottom', /\b(jeans|trousers?|pants|chinos|shorts|skirt|joggers|leggings|palazzos?|pyjamas?|churidar|salwar|dhoti|cargos?)\b/i],
  ['Top', /\b(shirt|t-?shirt|tshirts?|tee|polo|top|kurta|kurti|blouse|tank|vest|henley|sweater|pullover|tunic)\b/i],
];

export function slotFor(title: string): Slot | null {
  for (const [slot, re] of SLOT_WORDS) if (re.test(title)) return slot;
  return null;
}
