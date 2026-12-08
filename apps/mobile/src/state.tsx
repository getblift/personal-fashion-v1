// Onboarding state: the same fields as the v11 prototype's state object, plus what the real app
// needs (sign-in, the shopper's items with their links, and try-on results).
import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Clip } from './api';
import type { GarmentKind } from './garments';
import { type StepId, type StoreId, OCCASIONS, STEPS } from './steps';

export type SlotName = 'Top' | 'Bottom' | 'Layer' | 'Shoes';

export interface Item {
  id: string;
  /** The tray clip this piece came from (live app). */
  clipId?: string;
  slot: SlotName;
  /** A dress or other one-piece fills Top and Bottom together. */
  onePiece?: boolean;
  title: string;
  store: StoreId | 'myntra' | 'other';
  storeName: string;
  /** Product page; Buy opens it through our tracked link. Empty for prototype items. */
  url: string;
  /** data: URL of the product photo; prototype items are drawn instead. */
  image?: string;
  icon?: { k: GarmentKind; c: string };
  price?: number | null;
}

export interface TryResult { image: string; styling: string; advice: { item: number; verdict: string }[]; items: Item[] }

export interface State {
  i: number;
  shopFor: 'men' | 'women';
  deck: number;
  loves: { n: string; t: readonly string[] }[];
  stores: string[];
  collect: boolean;
  occasion: (typeof OCCASIONS)[number];
  occTxt: string;
  slots: Partial<Record<SlotName, Item>>;
  /** Everything shared into Blift, saved on our server (newest first). */
  tray: Clip[];
  /** A clip whose photo we couldn't read: the shopper adds a screenshot and says which piece it is. */
  fixClip: string | null;
  feedPos: number;
  toast: string;
  photo: string; // local URI, 'sample', or ''
  extra: string[];
  photoChecks: number;
  photoError: string;
  /** Upload of the main photo: none yet, in progress, accepted by the API, or refused. */
  photoUp: 'none' | 'uploading' | 'ok' | 'failed';
  frame: string; torso: string; build: string; contrast: string;
  tone: number; under: string; toneFromPhoto: boolean;
  cm: number; unit: 'cm' | 'ft'; size: string; areas: Record<string, 'tight' | 'loose'>; fit: 'Slim' | 'Regular' | 'Relaxed';
  feel: string[]; never: string[]; feelTxt: string;
  dress: number;
  /** Signed in: Google access token, or the access code (dev fallback). */
  auth: { token?: string; code?: string } | null;
  model: TryResult | null;
  result: TryResult | null;
  error: string;
}

export const INITIAL: State = {
  i: 0, shopFor: 'men', deck: 0, loves: [], stores: [], collect: true, occasion: 'Office', occTxt: '', slots: {}, tray: [], fixClip: null, feedPos: 0, toast: '',
  photo: '', extra: [], photoChecks: 0, photoError: '', photoUp: 'none',
  frame: '', torso: '', build: '', contrast: '', tone: 4, under: 'Not sure', toneFromPhoto: false,
  cm: 178, unit: 'cm', size: '', areas: {}, fit: 'Regular',
  feel: [], never: [], feelTxt: '', dress: 0, auth: null, model: null, result: null, error: '',
};

interface Ctx {
  S: State;
  /** The latest state, for async work that outlives a render. */
  get: () => State;
  set: (patch: Partial<State> | ((s: State) => Partial<State>)) => void;
  go: (to: StepId | number) => void;
  step: StepId;
  /** Timers that belong to the current screen; cleared on every move. */
  later: (fn: () => void, ms: number) => void;
}

const StateCtx = createContext<Ctx | null>(null);

/**
 * Web preview: ?step=shop opens that screen, for design review against the v11 prototype.
 * Automated test builds (the iOS simulator check) set EXPO_PUBLIC_START_STEP; store builds never do.
 */
function initial(): State {
  const search = (globalThis as { location?: { search?: string } }).location?.search ?? '';
  const k = STEPS.indexOf((new URLSearchParams(search).get('step') ?? process.env.EXPO_PUBLIC_START_STEP) as StepId);
  return k > 0 ? { ...INITIAL, i: k } : INITIAL;
}

export function StateProvider({ children }: { children: ReactNode }) {
  const [S, setS] = useState<State>(initial);
  const latest = useRef(S);
  latest.current = S;
  const get = useCallback(() => latest.current, []);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const set = useCallback<Ctx['set']>((patch) => setS((s) => {
    const next = { ...s, ...(typeof patch === 'function' ? patch(s) : patch) };
    latest.current = next;
    return next;
  }), []);
  const later = useCallback((fn: () => void, ms: number) => { timers.current.push(setTimeout(fn, ms)); }, []);
  const go = useCallback((to: StepId | number) => {
    timers.current.forEach(clearTimeout);
    timers.current = [];
    const k = typeof to === 'number' ? to : STEPS.indexOf(to);
    setS((s) => ({ ...s, i: Math.max(0, Math.min(STEPS.length - 1, k)), toast: '', error: '' }));
  }, []);
  const value = useMemo(() => ({ S, get, set, go, later, step: STEPS[S.i]! }), [S, get, set, go, later]);
  return <StateCtx.Provider value={value}>{children}</StateCtx.Provider>;
}

export function useApp(): Ctx {
  const c = useContext(StateCtx);
  if (!c) throw new Error('useApp outside StateProvider');
  return c;
}

/** "Ajio, Amazon and Flipkart". */
export function listJoin(xs: string[]): string {
  return xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`;
}

export const hFmt = (S: Pick<State, 'cm' | 'unit'>) => {
  if (S.unit === 'cm') return `${S.cm} cm`;
  const inch = Math.round(S.cm / 2.54);
  return `${Math.floor(inch / 12)}′ ${inch % 12}″`;
};

export const depth = (tone: number) => (tone <= 3 ? 'Light' : tone <= 6 ? 'Medium' : 'Dark');

export const ready = (slots: State['slots']) => Boolean(slots.Top?.onePiece || (slots.Top && slots.Bottom));
export const piecesGot = (slots: State['slots']) => (slots.Top?.onePiece ? 2 : (slots.Top ? 1 : 0) + (slots.Bottom ? 1 : 0));
