// Reads product data from a shopping page's DOM. Pure function of (document, url): runs in the
// Chrome content script today and in mobile WebViews later. Order: structured data first
// (JSON-LD, Open Graph), then per-site selectors, because structured data changes least often.

export type Marketplace = 'amazon' | 'myntra' | 'flipkart' | 'ajio' | 'other';

export interface Product {
  marketplace: Marketplace;
  url: string;
  externalId: string;
  title: string;
  brand?: string;
  price?: number;
  currency?: string;
  imageUrl: string;
  /** Other gallery photos of the same product (garment-only shots often live here). */
  altImageUrls?: string[];
}

export const MAX_ALT_IMAGES = 5;

export function marketplaceOf(url: URL): Marketplace {
  const h = url.hostname;
  if (/(^|\.)amazon\.(in|com|co\.uk|de|ae)$/.test(h)) return 'amazon';
  if (/(^|\.)myntra\.com$/.test(h)) return 'myntra';
  if (/(^|\.)flipkart\.com$/.test(h)) return 'flipkart';
  if (/(^|\.)ajio\.com$/.test(h)) return 'ajio';
  return 'other';
}

/** Product ID from the URL, so the same item seen twice counts once. */
export function externalIdOf(url: URL, m: Marketplace): string {
  const p = url.pathname;
  if (m === 'amazon') return /\/(?:dp|gp\/product)\/([A-Z0-9]{10})/i.exec(p)?.[1] ?? p;
  if (m === 'myntra') return /\/(\d{5,})\/buy/.exec(p)?.[1] ?? p;
  if (m === 'flipkart') return url.searchParams.get('pid') ?? /\/p\/(itm[a-z0-9]+)/i.exec(p)?.[1] ?? p;
  if (m === 'ajio') return /\/p\/([a-z0-9_]+)/i.exec(p)?.[1] ?? p;
  return url.origin + p;
}

function text(doc: Document, sel: string): string | undefined {
  const t = doc.querySelector(sel)?.textContent?.replace(/\s+/g, ' ').trim();
  return t ? t : undefined;
}
function attr(doc: Document, sel: string, name: string): string | undefined {
  return doc.querySelector(sel)?.getAttribute(name)?.trim() || undefined;
}
function parsePrice(s: string | undefined): number | undefined {
  if (!s) return undefined;
  const n = Number(s.replace(/[^0-9.]/g, ''));
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

interface JsonLdProduct { name?: string; image?: unknown; brand?: unknown; offers?: unknown }

function jsonLdProduct(doc: Document): JsonLdProduct | undefined {
  for (const s of Array.from(doc.querySelectorAll('script[type="application/ld+json"]'))) {
    try {
      const data = JSON.parse(s.textContent ?? '') as unknown;
      const items = Array.isArray(data) ? data : [data, ...(((data as { '@graph'?: unknown[] })['@graph']) ?? [])];
      for (const it of items) {
        const type = (it as { '@type'?: unknown })?.['@type'];
        if (type === 'Product' || (Array.isArray(type) && type.includes('Product'))) return it as JsonLdProduct;
      }
    } catch { /* ignore broken JSON-LD */ }
  }
  return undefined;
}

function firstImage(v: unknown): string | undefined {
  if (typeof v === 'string') return v;
  if (Array.isArray(v)) return firstImage(v[0]);
  if (v && typeof v === 'object' && 'url' in v) return firstImage((v as { url: unknown }).url);
  return undefined;
}

/** Amazon lists image sizes in data-a-dynamic-image; pick the largest. */
function amazonLargestImage(doc: Document): string | undefined {
  const img = doc.querySelector('#landingImage, #imgBlkFront, #main-image');
  const hires = img?.getAttribute('data-old-hires');
  if (hires) return hires;
  const dyn = img?.getAttribute('data-a-dynamic-image');
  if (dyn) {
    try {
      const sizes = JSON.parse(dyn) as Record<string, [number, number]>;
      return Object.entries(sizes).sort((a, b) => b[1][0] * b[1][1] - a[1][0] * a[1][1])[0]?.[0];
    } catch { /* fall through */ }
  }
  return img?.getAttribute('src') ?? undefined;
}

function allImages(v: unknown): string[] {
  if (Array.isArray(v)) return v.flatMap(allImages);
  const one = firstImage(v);
  return one ? [one] : [];
}

/** Amazon thumbnails carry a size token (…/I/71ab._AC_US40_.jpg); removing it gives the full image. */
export function amazonFullSize(src: string): string {
  return src.replace(/\._[^/]*_(\.[a-z]+)$/i, '$1');
}

function galleryImages(doc: Document, m: Marketplace, ld: JsonLdProduct | undefined): string[] {
  const out = allImages(ld?.image);
  if (m === 'amazon') {
    doc.querySelectorAll('#altImages li.imageThumbnail img, #altImages li.item:not(.videoThumbnail) img').forEach((img) => {
      const src = img.getAttribute('src');
      if (src && !/play-button|video/i.test(src)) out.push(amazonFullSize(src));
    });
  }
  if (m === 'myntra') {
    doc.querySelectorAll<HTMLElement>('.image-grid-image').forEach((el) => {
      const u = /url\(["']?([^"')]+)["']?\)/.exec(el.style.backgroundImage)?.[1];
      if (u) out.push(u);
    });
  }
  return out;
}

/**
 * Is this address a single product's page? Home, search and category pages also carry a title and
 * a preview image (usually the store's logo), so they must never be read as a product.
 */
export function isProductPage(url: URL, m: Marketplace): boolean {
  const p = url.pathname;
  if (m === 'amazon') return /\/(?:dp|gp\/product)\/[A-Z0-9]{10}/i.test(p);
  if (m === 'myntra') return /\/\d{5,}\/buy\/?$/.test(p);
  if (m === 'flipkart') return /\/p\/itm[a-z0-9]+/i.test(p);
  if (m === 'ajio') return /\/p\/[a-z0-9_]+/i.test(p);
  return true;
}

/**
 * Could this image be the product photo? Refuses logos, icons, sprites and vector art, and on each
 * store anything outside the folders where that store keeps product photos (Myntra's logo and
 * app icon live on constant.myntassets.com; its product photos under assets.myntassets.com/.../assets/images/).
 */
export function isProductImage(src: string, m: Marketplace): boolean {
  let u: URL;
  try { u = new URL(src); } catch { return false; }
  const path = u.pathname.toLowerCase();
  if (/\.(svg|ico|gif)$/.test(path) || /(^|[/_.-])(logo|logos|favicon|icon|icons|sprite|sprites|banner|placeholder)([/_.-]|$)/.test(path)) return false;
  if (m === 'myntra') return u.hostname === 'assets.myntassets.com' && path.includes('/assets/images/');
  if (m === 'amazon') return /(^|\.)(media-amazon\.com|ssl-images-amazon\.com)$/.test(u.hostname) && path.includes('/images/i/');
  if (m === 'flipkart') return /(^|\.)flixcart\.com$/.test(u.hostname) && path.includes('/image/');
  if (m === 'ajio') return /(^|\.)ajio\.com$/.test(u.hostname) || /(^|\.)jiocommerce\.io$/.test(u.hostname);
  return true;
}

/** Returns null when the page is not a product page we can read. */
export function extractProduct(doc: Document, href: string): Product | null {
  const url = new URL(href);
  const m = marketplaceOf(url);
  if (!isProductPage(url, m)) return null;
  const ld = jsonLdProduct(doc);
  const offers = Array.isArray(ld?.offers) ? ld?.offers[0] : ld?.offers;
  const o = (offers ?? {}) as { price?: unknown; priceCurrency?: unknown };

  let title = ld?.name?.trim();
  let imageUrl = firstImage(ld?.image);
  let brand = typeof ld?.brand === 'string' ? ld.brand : (ld?.brand as { name?: string } | undefined)?.name;
  let price = parsePrice(o.price !== undefined ? String(o.price) : undefined);
  let currency = typeof o.priceCurrency === 'string' ? o.priceCurrency : undefined;

  if (m === 'amazon') {
    title ??= text(doc, '#productTitle');
    imageUrl = amazonLargestImage(doc) ?? imageUrl;
    brand ??= text(doc, '#bylineInfo')?.replace(/^(Visit the|Brand:)\s*/i, '').replace(/\s*Store$/i, '');
    price ??= parsePrice(text(doc, '.a-price .a-offscreen'));
    if (!currency && url.hostname.endsWith('.in')) currency = 'INR';
  }
  if (m === 'myntra') {
    title ??= [text(doc, 'h1.pdp-title'), text(doc, 'h1.pdp-name')].filter(Boolean).join(' ') || undefined;
    brand ??= text(doc, 'h1.pdp-title');
    price ??= parsePrice(text(doc, '.pdp-price strong'));
  }

  title ??= attr(doc, 'meta[property="og:title"]', 'content');
  imageUrl ??= attr(doc, 'meta[property="og:image"]', 'content');

  // Amazon search and category pages have neither a title element nor product JSON-LD.
  if (!title || !imageUrl) return null;
  // Never a logo or icon as the product photo; the page is skipped instead.
  let mainImage: string;
  try { mainImage = new URL(imageUrl, url).href; } catch { return null; }
  if (!isProductImage(mainImage, m)) return null;
  if (m === 'amazon' && !doc.querySelector('#productTitle') && !ld) return null;

  const product: Product = {
    marketplace: m,
    url: url.origin + url.pathname,
    externalId: externalIdOf(url, m),
    title: title.slice(0, 300),
    imageUrl: mainImage,
  };
  if (brand) product.brand = brand.slice(0, 120);
  if (price !== undefined) product.price = price;
  if (currency) product.currency = currency;
  // Same photo at another size counts once (Amazon size tokens differ per thumbnail).
  const seen = new Set([amazonFullSize(product.imageUrl)]);
  const alts: string[] = [];
  for (const raw of galleryImages(doc, m, ld)) {
    let abs: string;
    try { abs = new URL(raw, url).href; } catch { continue; }
    if (!abs.startsWith('https://') || !isProductImage(abs, m)) continue;
    const key = amazonFullSize(abs);
    if (seen.has(key)) continue;
    seen.add(key); alts.push(abs);
    if (alts.length >= MAX_ALT_IMAGES) break;
  }
  if (alts.length) product.altImageUrls = alts;
  return product;
}
