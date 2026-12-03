// How items reach the slots on a phone: the shopper opens a store from Blift (tracked link),
// finds a piece in the store's own app, and shares it back to Blift (or pastes its link).
import { Platform } from 'react-native';
import { ApiError, resolveProduct, type Resolved } from './api';
import { resolveOnDevice, storeOfUrl } from './preview';
import type { GarmentKind } from './garments';
import type { Item, SlotName, State } from './state';

type Set = (patch: Partial<State> | ((s: State) => Partial<State>)) => void;

export const STORE_NAME = { ajio: 'Ajio', amazon: 'Amazon', flipkart: 'Flipkart' } as const;

/** The first link in shared text ("Check out this shirt on Ajio https://...") . */
export function firstUrl(text: string): string | null {
  const m = /https?:\/\/[^\s<>"']+/i.exec(text);
  return m ? m[0].replace(/[).,]+$/, '') : null;
}

export function place(slots: State['slots'], item: Item): State['slots'] {
  const next = { ...slots };
  if (item.onePiece) { delete next.Bottom; next.Top = item; return next; }
  if (item.slot === 'Bottom' && next.Top?.onePiece) delete next.Top;
  next[item.slot] = item;
  return next;
}

export async function addFromShare(text: string, S: State, set: Set): Promise<void> {
  if (!S.collect) { set({ toast: 'Collecting is paused. Resume to collect.' }); return; }
  const url = firstUrl(text);
  if (!url) { set({ toast: 'That share had no product link. Share the product page from the store app.' }); return; }
  let store: Resolved['store'];
  try { store = storeOfUrl(url); } catch (err) { set({ toast: (err as Error).message }); return; }
  set({ toast: 'Reading the product…' });
  // The phone first (stores rarely block it), then our server.
  let p: Resolved | null = null;
  if (Platform.OS !== 'web') p = await resolveOnDevice(url).catch(() => null);
  if (!p) {
    p = await resolveProduct(url).catch((err: unknown) => {
      if (err instanceof ApiError && err.code?.startsWith('unsupported')) set({ toast: err.message });
      return null;
    });
  }
  if (!p) {
    // Keep the link for Buy; the shopper adds the photo themselves.
    set({ toast: '', pendingLink: { url, store, storeName: STORE_NAME[store] } });
    return;
  }
  addItem(p, S, set);
}

export function addItem(p: Resolved, S: State, set: Set): void {
  const guess: SlotName = p.slot === 'Dress' ? 'Top' : p.slot ?? (!S.slots.Top ? 'Top' : !S.slots.Bottom ? 'Bottom' : 'Top');
  const item: Item = {
    id: `${Date.now()}`, slot: guess, onePiece: p.slot === 'Dress', title: p.title, store: p.store, storeName: STORE_NAME[p.store],
    url: p.url, image: p.image, price: p.price,
  };
  set((s) => ({ slots: place(s.slots, item), pendingLink: null }));
  set({ toast: p.slot ? `Added to ${p.slot === 'Dress' ? 'Top and Bottom' : p.slot}: ${short(p.title)}` : `Added as ${guess}: ${short(p.title)}. Tap × if that's wrong.` });
}

const short = (t: string) => (t.length > 48 ? `${t.slice(0, 46).trimEnd()}…` : t);

/** Prototype items from v11, used only in demo mode ("Simulate browsing"). */
export const FEEDS: Record<'men' | 'women', ({ skip: true } | { slot: SlotName; k: GarmentKind; c: string; store: Item['store']; title: string })[]> = {
  men: [
    { slot: 'Top', k: 'shirt', c: '#C9BEDF', store: 'ajio', title: 'Lavender dobby formal shirt' },
    { skip: true },
    { slot: 'Bottom', k: 'wide', c: '#E6DCC6', store: 'flipkart', title: 'Ecru wide-leg trousers' },
    { slot: 'Shoes', k: 'sneaker', c: '#F4F1EA', store: 'ajio', title: 'White leather sneakers' },
  ],
  women: [
    { slot: 'Top', k: 'tee', c: '#7A2335', store: 'flipkart', title: 'Maroon fitted tee' },
    { skip: true },
    { slot: 'Layer', k: 'shirt', c: '#4E6E8E', store: 'ajio', title: 'Mid-blue denim jacket' },
    { slot: 'Bottom', k: 'trousers', c: '#A9B9C9', store: 'flipkart', title: 'Light-wash relaxed jeans' },
    { slot: 'Shoes', k: 'loafer', c: '#1A1A1A', store: 'amazon', title: 'Black lace-up boots' },
  ],
};

export function feedItem(f: Exclude<(typeof FEEDS)['men'][number], { skip: true }>): Item {
  return { id: f.title, slot: f.slot, title: f.title, store: f.store, storeName: STORE_NAME[f.store], url: '', icon: { k: f.k, c: f.c } };
}
