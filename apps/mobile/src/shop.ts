// How items reach the slots on a phone: the shopper finds a piece in a store's own app and shares
// it to Blift (or pastes its link). The share is saved to the tray on our server at once, from
// the link alone; then the phone reads the product page (stores rarely block a phone) and fills
// in the photo, name and price. A piece goes straight into its empty slot; the rest wait in the
// tray, which keeps each clip 3 days after it was last used. Pieces in the slots are pinned, so
// they stay until the shopper takes them out.
import { BackHandler, Platform } from 'react-native';
import { ApiError, clipImage, deleteClip, DEMO, listClips, patchClip, saveClip, type Clip, type ClipSlot, type Resolved } from './api';
import { resolveOnDevice } from './preview';
import type { GarmentKind } from './garments';
import type { Item, SlotName, State } from './state';

type Set = (patch: Partial<State> | ((s: State) => Partial<State>)) => void;
export interface AppRef { get: () => State; set: Set }

export const STORE_NAME = { myntra: 'Myntra', ajio: 'Ajio', amazon: 'Amazon', flipkart: 'Flipkart', other: 'Screenshot' } as const;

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

const short = (t: string) => (t.length > 48 ? `${t.slice(0, 46).trimEnd()}…` : t);
export const clipName = (c: Clip) => c.title ?? `${c.slot ?? 'Item'} from ${STORE_NAME[c.store]}`;

// ---------- Prototype (demo mode: no server, nothing saved) ----------

export function addItem(p: Resolved, S: State, set: Set): void {
  const guess: SlotName = p.slot === 'Dress' ? 'Top' : p.slot ?? (!S.slots.Top ? 'Top' : !S.slots.Bottom ? 'Bottom' : 'Top');
  const item: Item = {
    id: `${Date.now()}`, slot: guess, onePiece: p.slot === 'Dress', title: p.title, store: p.store, storeName: STORE_NAME[p.store],
    url: p.url, image: p.image, price: p.price,
  };
  set((s) => ({ slots: place(s.slots, item) }));
  set({ toast: p.slot ? `Added to ${p.slot === 'Dress' ? 'Top and Bottom' : p.slot}: ${short(p.title)}` : `Added as ${guess}: ${short(p.title)}. Tap × if that's wrong.` });
}

// ---------- The tray ----------

const photos = new Map<string, string>(); // clip id → data URL, for this launch

function upsert(app: AppRef, c: Clip): void {
  app.set((s) => ({ tray: [c, ...s.tray.filter((x) => x.id !== c.id)] }));
}

async function photoOf(c: Clip): Promise<string | null> {
  if (photos.has(c.id)) return photos.get(c.id)!;
  if (!c.image) return null;
  const img = await clipImage(c).catch(() => null);
  if (img) photos.set(c.id, img);
  return img;
}

function itemOf(c: Clip, image: string, slot: SlotName): Item {
  return {
    id: c.id, clipId: c.id, slot, onePiece: c.slot === 'Dress', title: clipName(c), store: c.store, storeName: STORE_NAME[c.store],
    url: c.url, image, price: c.price,
  };
}

/** Puts a clip in the slots (pinning it) and unpins whatever it replaced. */
async function putInSlots(app: AppRef, c: Clip, slot: SlotName): Promise<void> {
  const image = await photoOf(c);
  if (!image) return;
  const before = app.get().slots;
  const after = place(before, itemOf(c, image, slot));
  app.set({ slots: after });
  const kept = new Set(Object.values(after).map((i) => i?.clipId));
  const dropped = Object.values(before).map((i) => i?.clipId).filter((id): id is string => Boolean(id) && !kept.has(id));
  for (const id of new Set(dropped)) void setPinned(app, id, false);
  if (!c.pinned) void setPinned(app, c.id, true);
}

async function setPinned(app: AppRef, id: string, pinned: boolean): Promise<void> {
  const r = await patchClip(id, { pinned }).catch(() => null);
  if (r && !('merged' in r)) upsert(app, r);
}

const slotOfClip = (s: ClipSlot | null): SlotName | null => (s === 'Dress' ? 'Top' : s);

/** A newly read clip goes into its slot when that slot is free; otherwise it waits in the tray. */
async function autoPlace(app: AppRef, c: Clip): Promise<void> {
  const slot = slotOfClip(c.slot);
  const S = app.get();
  if (Object.values(S.slots).some((i) => i?.clipId === c.id)) return; // already placed
  const free = slot && !S.slots[slot] && !(slot === 'Bottom' && S.slots.Top?.onePiece) && !(c.slot === 'Dress' && S.slots.Bottom);
  if (free) {
    await putInSlots(app, c, slot);
    app.set({ toast: `Added to ${c.slot === 'Dress' ? 'Top and Bottom' : slot}: ${short(clipName(c))}` });
  } else {
    app.set({ toast: `In your tray: ${short(clipName(c))}` });
  }
}

/** The tray card was tapped: use this piece (its own slot, or the first one still empty). */
export async function pickClip(app: AppRef, c: Clip): Promise<void> {
  if (c.status !== 'ready' || !c.image) { app.set({ fixClip: c.id }); return; }
  const S = app.get();
  const slot = slotOfClip(c.slot) ?? (!S.slots.Top ? 'Top' : !S.slots.Bottom ? 'Bottom' : 'Top');
  app.set({ toast: 'Loading…' });
  await putInSlots(app, c, slot);
  app.set({ toast: c.slot ? '' : `Added as ${slot}. Tap × if that's wrong.` });
}

/** × on a slot: the piece goes back to the tray (and its 3 days start again). */
export function takeOut(app: AppRef, n: SlotName): void {
  const S = app.get();
  const it = S.slots[n] ?? (n === 'Bottom' && S.slots.Top?.onePiece ? S.slots.Top : undefined);
  const next = { ...S.slots };
  if (n === 'Bottom' && next.Top?.onePiece) delete next.Top;
  delete next[n];
  app.set({ slots: next });
  if (it?.clipId) void setPinned(app, it.clipId, false);
}

export async function removeClip(app: AppRef, c: Clip): Promise<void> {
  await deleteClip(c.id).catch((e: unknown) => { if (!(e instanceof ApiError && e.status === 404)) throw e; });
  photos.delete(c.id);
  app.set((s) => ({
    tray: s.tray.filter((x) => x.id !== c.id),
    slots: Object.fromEntries(Object.entries(s.slots).filter(([, i]) => i?.clipId !== c.id)),
    fixClip: s.fixClip === c.id ? null : s.fixClip,
  }));
}

/** Reads a pending clip's page on the phone; if that fails, the server may have read it. */
const filling = new Set<string>(); // clip ids being read now (a share and a refresh can both start one)

async function fill(app: AppRef, c: Clip): Promise<void> {
  if (filling.has(c.id)) return;
  filling.add(c.id);
  try {
    await fillOnce(app, c);
  } finally {
    filling.delete(c.id);
  }
}

async function fillOnce(app: AppRef, c: Clip): Promise<void> {
  if (c.image) { await autoPlace(app, c); return; }
  if (c.store === 'other' || c.status !== 'pending') return;
  const p = Platform.OS !== 'web' ? await resolveOnDevice(c.url).catch(() => null) : null;
  if (p) {
    photos.set(c.id, p.image);
    const r = await patchClip(c.id, { url: p.url, title: p.title, price: p.price, image: p.image }).catch(() => null);
    if (!r) return;
    if ('merged' in r) { photos.delete(c.id); await refreshTray(app, false); return; } // a short link for a piece already in the tray
    upsert(app, r);
    await autoPlace(app, r);
    return;
  }
  // The server tries the page too when the clip is saved (never Myntra); give it a moment.
  await new Promise((r) => setTimeout(r, 2500));
  const now = (await listClips().catch(() => null))?.clips.find((x) => x.id === c.id);
  if (now?.image) { upsert(app, now); await autoPlace(app, now); return; }
  const failed = await patchClip(c.id, { status: 'failed' }).catch(() => null);
  if (failed && !('merged' in failed)) upsert(app, failed);
  app.set({ toast: `${STORE_NAME[c.store]} didn't let us read this one. Tap it in your tray to add a screenshot.` });
}

/**
 * A share or a pasted link. With `leave` (a share on Android), Blift saves the clip, says so and
 * closes, so the shopper is back in the store's app; the photo is read on the server now or on
 * the phone the next time Blift opens.
 */
export async function addFromShare(text: string, app: AppRef, opts: { leave?: boolean } = {}): Promise<void> {
  const S = app.get();
  if (!S.collect) { app.set({ toast: 'Collecting is paused. Resume to collect.' }); return; }
  if (DEMO) {
    const url = firstUrl(text);
    if (!url) { app.set({ toast: 'That share had no product link. Share the product page from the store app.' }); return; }
    app.set({ toast: 'Reading the product…' });
    const p = await resolveOnDevice(url).catch((e: Error) => { app.set({ toast: e.message }); return null; });
    if (p) addItem(p, app.get(), app.set);
    return;
  }
  let c: Clip;
  try {
    c = await saveClip({ text: text.slice(0, 4000), source: 'share' });
  } catch (e) {
    app.set({ toast: (e as Error).message });
    return;
  }
  upsert(app, c);
  app.set({ toast: `Saved to your tray: ${short(clipName(c))}` });
  if (opts.leave) { setTimeout(() => BackHandler.exitApp(), 1200); return; }
  await fill(app, c);
}

let refreshing = false;
/** On launch and whenever Blift comes back to the front: load the tray, read what's still pending. */
export async function refreshTray(app: AppRef, readPending = true): Promise<void> {
  if (DEMO || refreshing) return;
  refreshing = true;
  try {
    const { clips } = await listClips();
    // Keep a share saved while this list was loading.
    const ids = new Set(clips.map((c) => c.id));
    app.set((s) => ({ tray: [...s.tray.filter((x) => !ids.has(x.id) && Date.now() - Date.parse(x.clippedAt) < 60_000), ...clips] }));
    // Slots come back from the pinned clips after a restart.
    if (!Object.keys(app.get().slots).length) {
      for (const c of clips.filter((x) => x.pinned && x.image).reverse()) {
        const slot = slotOfClip(c.slot) ?? 'Top';
        const image = await photoOf(c);
        if (image) app.set((s) => ({ slots: place(s.slots, itemOf(c, image, slot)) }));
      }
    }
    if (readPending) for (const c of clips.filter((x) => x.status === 'pending' && !x.image)) await fill(app, c);
  } catch {
    // Offline: the tray loads next time.
  } finally {
    refreshing = false;
  }
}

/** The shopper's screenshot for a clip we couldn't read, and which piece it is. */
export async function addScreenshot(app: AppRef, c: Clip, image: string, slot: ClipSlot): Promise<void> {
  const r = await patchClip(c.id, { image, slot });
  if ('merged' in r) return;
  photos.set(r.id, image);
  upsert(app, r);
  app.set({ fixClip: null });
  await putInSlots(app, r, slotOfClip(slot)!);
}

/** A thumbnail for the tray (null until the photo is in). */
export const trayPhoto = (c: Clip) => photoOf(c);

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
