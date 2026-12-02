// Talks to apps/api. With no EXPO_PUBLIC_API_URL the app runs as the v11 prototype (demo mode):
// the same screens, with drawn items and the founders' sample results instead of live renders.
import * as Crypto from 'expo-crypto';
import * as ImageManipulator from 'expo-image-manipulator';
import { Linking, Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import type { Item, State } from './state';

export const API_URL = (process.env.EXPO_PUBLIC_API_URL ?? '').replace(/\/$/, '');
export const DEMO = API_URL === '';

export class ApiError extends Error {
  constructor(message: string, public readonly status: number, public readonly code?: string) { super(message); }
}

let device: string | null = null;
/** A random ID for this install, so a pre-sign-in model try-on can be limited to one per device. */
export async function deviceId(): Promise<string> {
  if (device) return device;
  const key = 'blift.device';
  const read = Platform.OS === 'web' ? (globalThis as { localStorage?: Storage }).localStorage?.getItem(key) ?? null : await SecureStore.getItemAsync(key);
  device = read ?? Crypto.randomUUID();
  if (!read) {
    if (Platform.OS === 'web') (globalThis as { localStorage?: Storage }).localStorage?.setItem(key, device);
    else await SecureStore.setItemAsync(key, device);
  }
  return device;
}

async function call<T>(path: string, init: { method?: string; body?: unknown; auth?: State['auth'] } = {}): Promise<T> {
  const headers: Record<string, string> = { 'content-type': 'application/json', 'x-device-id': await deviceId() };
  if (init.auth?.token) headers.authorization = `Bearer ${init.auth.token}`;
  if (init.auth?.code) headers['x-access-code'] = init.auth.code;
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, { method: init.method ?? 'GET', headers, ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}) });
  } catch {
    throw new ApiError('No connection. Check your internet and try again.', 0);
  }
  const data = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
  if (!res.ok) throw new ApiError(data.error ?? 'Something went wrong. Please try again.', res.status, data.code);
  return data as T;
}

export interface Resolved { store: 'ajio' | 'amazon' | 'flipkart'; url: string; title: string; image: string; price: number | null; slot: 'Top' | 'Bottom' | 'Layer' | 'Shoes' | 'Dress' | null }
export const resolveProduct = (url: string) => call<Resolved>('/v1/products/resolve', { method: 'POST', body: { url } });

/**
 * Opens a store or a product through our tracked link. Always the phone's browser or the
 * store's own app: never inside Blift (Amazon's and Google Play's rules).
 */
export async function openStore(target: { url: string } | { store: string }, source: 'store_button' | 'buy', auth: State['auth']): Promise<void> {
  if (DEMO) {
    const home: Record<string, string> = { ajio: 'https://www.ajio.com/', amazon: 'https://www.amazon.in/', flipkart: 'https://www.flipkart.com/' };
    await Linking.openURL('url' in target ? target.url : home[target.store] ?? 'https://www.amazon.in/');
    return;
  }
  const r = await call<{ go: string }>('/v1/clicks', { method: 'POST', body: { ...target, source }, auth });
  await Linking.openURL(r.go);
}

const garmentsOf = (items: Item[]) => items.filter((i) => i.image).map((i) => ({ images: [i.image!], title: i.title }));

export interface TryOnResponse { image: string; styling: string; advice: { item: number; verdict: string }[] }

export const modelTryOn = (model: 'men' | 'women', items: Item[]) =>
  call<TryOnResponse>('/v1/model-try-on', { method: 'POST', body: { model, garments: garmentsOf(items) } });

export const tryOn = (items: Item[], occasion: string, note: string, auth: State['auth']) =>
  call<TryOnResponse>('/v1/me/try-on', { method: 'POST', body: { garments: garmentsOf(items), occasion: occasion.toLowerCase(), prompt: note }, auth });

/** Photos go up as JPEG, at most 1600 px on the long side (the API takes up to 2 MB). */
export async function photoDataUrl(uri: string): Promise<string> {
  const r = await ImageManipulator.manipulateAsync(uri, [{ resize: { height: 1600 } }], { compress: 0.85, format: ImageManipulator.SaveFormat.JPEG, base64: true });
  return `data:image/jpeg;base64,${r.base64}`;
}

export const uploadPhoto = (photo: string, auth: State['auth']) =>
  call<{ ok: true; skin?: { ita: number; depth: string } }>('/v1/me/photo', { method: 'PUT', body: { photo }, auth });

const snake = (v: string) => v.toLowerCase().replace(/ /g, '_');

/** The answers from steps 2 and 9 to 11, in the API's Profile shape. Empty answers are left out. */
export function profileOf(S: State) {
  const styles = [...new Set(S.loves.flatMap((l) => l.t))];
  const spots = Object.fromEntries(Object.entries(S.areas).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    heightCm: S.cm,
    fit: S.fit.toLowerCase(),
    styles,
    neverWear: S.never,
    skinTone: S.tone + 1,
    ...(S.under !== 'Not sure' ? { undertone: S.under.toLowerCase() } : {}),
    ...(S.frame ? { frame: snake(S.frame) } : {}),
    ...(S.torso ? { torso: snake(S.torso) } : {}),
    ...(S.build ? { build: S.build.toLowerCase() } : {}),
    ...(S.contrast ? { contrast: S.contrast.toLowerCase() } : {}),
    ...(S.size ? { usualSize: S.size } : {}),
    ...(Object.keys(spots).length ? { troubleSpots: spots } : {}),
    ...(S.feel.length ? { feel: S.feel } : {}),
    ...(S.feelTxt.trim() ? { feelText: S.feelTxt.trim().slice(0, 200) } : {}),
  };
}

export const saveProfile = (S: State) => call<{ ok: true }>('/v1/me/profile', { method: 'PUT', body: profileOf(S), auth: S.auth });

/** Save: puts the try-on picture in the phone's photos (Blift keeps no copy of results). */
export async function saveLook(dataUrl: string): Promise<void> {
  if (Platform.OS === 'web') {
    const a = (globalThis as { document?: Document }).document?.createElement('a');
    if (a) { a.href = dataUrl; a.download = 'blift-look.jpg'; a.click(); }
    return;
  }
  const { cacheDirectory, writeAsStringAsync, EncodingType } = await import('expo-file-system/legacy');
  const { Asset, requestPermissionsAsync } = await import('expo-media-library');
  const perm = await requestPermissionsAsync(true);
  if (!perm.granted) throw new Error('Allow Blift to add photos to save your look.');
  const uri = `${cacheDirectory}blift-look-${Date.now()}.jpg`;
  await writeAsStringAsync(uri, dataUrl.replace(/^data:image\/\w+;base64,/, ''), { encoding: EncodingType.Base64 });
  await Asset.create(uri);
}
