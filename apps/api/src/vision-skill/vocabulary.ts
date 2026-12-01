// The words the vision model may use. One list, used by the prompt, the JSON schema and the parser,
// so the model can't invent a term we don't handle. Indian wear is first-class, not "other".
// See apps/api/src/vision-skill/SKILL.md for why each rule exists.

export const GARMENT_TYPES = {
  top: ['t-shirt', 'shirt', 'polo', 'henley', 'top', 'blouse', 'tank top', 'crop top', 'sweater', 'sweatshirt', 'hoodie', 'kurta', 'kurti', 'tunic', 'choli'],
  bottom: ['jeans', 'trousers', 'chinos', 'joggers', 'shorts', 'skirt', 'palazzo', 'salwar', 'churidar', 'leggings', 'dhoti pants', 'sharara', 'lehenga skirt'],
  'one-piece': ['dress', 'jumpsuit', 'saree', 'anarkali', 'kaftan', 'co-ord set'],
  outerwear: ['jacket', 'bomber jacket', 'denim jacket', 'blazer', 'nehru jacket', 'waistcoat', 'shrug', 'cardigan', 'coat', 'overshirt'],
  shoes: ['sneakers', 'loafers', 'formal shoes', 'sandals', 'heels', 'flats', 'juttis', 'kolhapuris', 'boots', 'slippers'],
  accessory: ['belt', 'watch', 'bag', 'dupatta', 'stole', 'scarf', 'jewellery', 'sunglasses', 'cap', 'tie'],
} as const;

export type GarmentCategory = keyof typeof GARMENT_TYPES;
export const ALL_TYPES: string[] = Object.values(GARMENT_TYPES).flat();

/** Colour names with what each means, so "navy" and "black", "maroon" and "red" stay distinct. */
export const COLOURS: Record<string, string> = {
  black: 'no hue, darkest', white: 'pure white', 'off-white': 'white with a warm tint', cream: 'pale warm yellow-white',
  beige: 'pale sandy brown-grey', khaki: 'muted yellow-brown', tan: 'light warm brown', brown: 'mid to dark brown',
  grey: 'neutral grey, any lightness', charcoal: 'very dark grey',
  navy: 'very dark blue, clearly blue next to black', blue: 'mid blue', 'sky blue': 'light clear blue', 'powder blue': 'pale soft blue',
  teal: 'blue-green, dark', turquoise: 'bright blue-green', green: 'mid green', olive: 'dark yellow-green', mint: 'pale green', 'bottle green': 'very dark green',
  yellow: 'clear yellow', mustard: 'dark yellow with brown', orange: 'clear orange', rust: 'dark orange-brown', peach: 'pale orange-pink',
  red: 'clear red', maroon: 'dark red-brown', wine: 'dark purple-red', pink: 'mid pink', 'pastel pink': 'pale pink', magenta: 'strong purple-pink',
  purple: 'mid to dark purple', lavender: 'pale purple', gold: 'metallic yellow', silver: 'metallic grey', multicolour: 'no single colour covers most of the item',
};

export const SHADES = ['light', 'medium', 'dark'] as const;
export const PATTERNS = ['solid', 'self-texture', 'stripes', 'checks', 'floral', 'block print', 'paisley', 'geometric', 'polka dots', 'abstract print', 'embroidery', 'colour-block', 'washed denim', 'other'] as const;

/** Pattern meanings, so scattered motifs aren't called dots or stripes. */
export const PATTERN_MEANINGS: Record<(typeof PATTERNS)[number], string> = {
  solid: 'one colour, no visible pattern', 'self-texture': 'one colour with a woven or knit texture (pique, slub, dobby)',
  stripes: 'continuous parallel lines across the item', checks: 'crossing lines forming squares (plaid, gingham)',
  floral: 'flowers or leaves as the main motif', 'block print': 'repeated small hand-stamped motifs, often scattered buti',
  paisley: 'teardrop or mango-shaped motifs, including small scattered paisley buti', geometric: 'repeated shapes other than dots',
  'polka dots': 'evenly spaced round dots only', 'abstract print': 'irregular printed shapes', embroidery: 'stitched thread decoration',
  'colour-block': 'large panels of different colours', 'washed denim': 'denim with visible fading or whiskering', other: 'none of these',
};
export const SLEEVES = ['sleeveless', 'cap', 'short', 'elbow', 'three-quarter', 'full', 'not applicable', 'cannot tell'] as const;
export const NECKLINES = ['round', 'v-neck', 'shirt collar', 'polo collar', 'band collar', 'henley placket', 'boat', 'square', 'scoop', 'high neck', 'hooded', 'off-shoulder', 'not applicable', 'cannot tell'] as const;
export const LENGTHS = ['cropped', 'waist', 'hip', 'thigh', 'knee', 'calf', 'ankle', 'floor', 'not applicable', 'cannot tell'] as const;
export const FITS = ['slim', 'regular', 'relaxed', 'oversized', 'straight', 'wide-leg', 'flared', 'a-line', 'bodycon', 'cannot tell'] as const;
export const FABRIC_LOOKS = ['cotton', 'denim', 'knit', 'pique', 'linen-look', 'silk-look', 'satin-look', 'wool-look', 'velvet-look', 'leather-look', 'synthetic', 'cannot tell'] as const;
export const CLOSURES = ['buttons full-length', 'half placket', 'zip', 'pullover', 'drawstring', 'elastic waist', 'button and zip fly', 'wrap', 'hook', 'not applicable', 'cannot tell'] as const;

export const EXTRACT_FIELDS = ['category', 'type', 'colour', 'shade', 'pattern', 'sleeve', 'neckline', 'length', 'fit', 'fabric_look', 'closure'] as const;
