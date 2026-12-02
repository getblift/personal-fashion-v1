// The fourteen onboarding screens, in v11's order. Menswear first: no "what do you shop for"
// screen, and the deck and the model default to men.
export const STEPS = [
  'welcome', 'style', 'us', 'stores', 'shop', 'mdress', 'model', 'save', 'photo', 'read', 'fit', 'feel', 'dress', 'result',
] as const;
export type StepId = (typeof STEPS)[number];
export const idx = (id: StepId) => STEPS.indexOf(id);

/** Swipe deck: real outfits, each tagged with one or two style values (they map onto Profile.styles). */
export const LOOKSET = {
  men: [
    { n: 'Sharp tailoring', t: ['Classic', 'Party'], img: 'm_suit' },
    { n: 'Street check', t: ['Streetwear', 'Smart casual'], img: 'm_check' },
    { n: 'Floral blazer', t: ['Party', 'Bohemian'], img: 'm_floral' },
    { n: 'Loose tie', t: ['Business formal', 'Smart casual'], img: 'm_tie' },
  ],
  women: [
    { n: 'Slip dress', t: ['Party', 'Minimalist'], img: 'w_green' },
    { n: 'Red wide-leg', t: ['Streetwear', 'Party'], img: 'w_red' },
    { n: 'Black suit', t: ['Business formal', 'Minimalist'], img: 'w_black' },
    { n: 'Satin evening', t: ['Party', 'Classic'], img: 'w_satin' },
  ],
} as const;
export type Look = (typeof LOOKSET)['men'][number] | (typeof LOOKSET)['women'][number];

/** Welcome loop: a piece on a store page, the snap, then a shopper wearing it. */
export const SCENES = [
  { img: 'l_m1', g: 'blazer', c: '#9A6B4A', n: 'Tan linen blazer' },
  { img: 'mod_m', g: 'shirt', c: '#8F8CC9', n: 'Lavender dress shirt' },
  { img: 'l_m2', g: 'kurta', c: '#E6DAB8', n: 'Cream cotton kurta' },
] as const;

/** Stores, in v11's grid order. Myntra stays in the grid but is off for now. */
export const STORES = [
  { name: 'Myntra', id: 'myntra', logoH: 40, live: false },
  { name: 'Ajio', id: 'ajio', logoH: 22, live: true },
  { name: 'Amazon', id: 'amazon', logoH: 30, live: true },
  { name: 'Flipkart', id: 'flipkart', logoH: 34, live: true },
] as const;
export type StoreId = 'ajio' | 'amazon' | 'flipkart';
export const LIVE_STORES = STORES.filter((s) => s.live).map((s) => s.name);

export const TONES = ['#F6DCC3', '#EFC9A4', '#E2B48A', '#D19E6E', '#BF8A5A', '#A87148', '#8D5A38', '#73472C', '#5A3622', '#3F2618'];

/** Skin depth swatch from the photo's measured ITA angle (apps/vision); higher ITA = lighter. */
export function toneFromIta(ita: number): number {
  const cuts = [55, 48, 41, 34, 28, 19, 10, -10, -30];
  const i = cuts.findIndex((c) => ita > c);
  return i === -1 ? 9 : i;
}

export const FEEL = ['Polished', 'Relaxed', 'Sharp', 'Understated', 'Bold', 'Classic', 'Playful', 'Effortless'];
export const NEVER = ['Sleeveless', 'Skinny fits', 'Loud prints', 'Shiny fabrics', 'Deep V-necks', 'Graphic tees', 'Cropped trousers'];
export const OCCASIONS = ['Casual', 'Office', 'Date', 'Party', 'Wedding'] as const;
export const AREAS = ['Shoulders', 'Chest', 'Waist', 'Hips', 'Thighs'] as const;
export const SIZES = ['XS', 'S', 'M', 'L', 'XL', 'XXL'] as const;
export const FRAMEW: Record<string, string> = { 'Shoulders wider': 'broader shoulders', 'Hips wider': 'fuller hips', Balanced: 'balanced shoulders and hips' };
