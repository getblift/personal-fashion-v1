// Brand assets from the onboarding v11 design: the blift logo (light and dark), the shopper and
// founder photos, and the store logos. People photos are Unsplash (free licence) and the founders'
// own; replace the welcome and deck photos with model-released ones before a public launch.
export const LOGO_DARK = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-2 2 482 200" role="img" aria-label="blift"><g fill="#F1EBE0" fill-rule="evenodd"><path d="M0,26 h30 V200 h-30 Z"/><path d="M0,138 a62,62 0 1,0 124,0 a62,62 0 1,0 -124,0 Z M30,138 a32,32 0 1,1 64,0 a32,32 0 1,1 -64,0 Z"/><path d="M152,26 h30 V200 h-30 Z"/><path d="M292,200 V84 A58,58 0 0,1 350,26 H362 v30 H350 A28,28 0 0,0 322,84 V200 Z"/><path d="M276,76 H352 v26 H276 Z"/><path d="M396,44 h30 V144 A26,26 0 0,0 452,170 H478 V200 H452 A56,56 0 0,1 396,144 Z"/><path d="M376,76 H458 v26 H376 Z"/></g><path d="M212,200 V68 A11,11 0 0,1 234,68 V77 C236,70 246,70 246,82 V200 Z M232.06,79.86 L235.94,82.14 L212,123.04 L212,114.13 Z" fill="#BC9C62" fill-rule="evenodd"/><path d="M229.51,4.39 Q227.00,27.98 242.73,33.13 Q226.28,32.08 221.48,49.97 Q223.09,31.52 207.27,26.87 Q223.81,27.41 229.51,4.39 Z" fill="#BC9C62"/></svg>`;
export const LOGO_LIGHT = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-2 2 482 200" role="img" aria-label="blift"><g fill="#161B26" fill-rule="evenodd"><path d="M0,26 h30 V200 h-30 Z"/><path d="M0,138 a62,62 0 1,0 124,0 a62,62 0 1,0 -124,0 Z M30,138 a32,32 0 1,1 64,0 a32,32 0 1,1 -64,0 Z"/><path d="M152,26 h30 V200 h-30 Z"/><path d="M292,200 V84 A58,58 0 0,1 350,26 H362 v30 H350 A28,28 0 0,0 322,84 V200 Z"/><path d="M276,76 H352 v26 H276 Z"/><path d="M396,44 h30 V144 A26,26 0 0,0 452,170 H478 V200 H452 A56,56 0 0,1 396,144 Z"/><path d="M376,76 H458 v26 H376 Z"/></g><path d="M212,200 V68 A11,11 0 0,1 234,68 V77 C236,70 246,70 246,82 V200 Z M232.06,79.86 L235.94,82.14 L212,123.04 L212,114.13 Z" fill="#A98642" fill-rule="evenodd"/><path d="M229.51,4.39 Q227.00,27.98 242.73,33.13 Q226.28,32.08 221.48,49.97 Q223.09,31.52 207.27,26.87 Q223.81,27.41 229.51,4.39 Z" fill="#A98642"/></svg>`;

export const IMG = {
  dlean: require('../assets/img/dlean.jpg'),
  dset: require('../assets/img/dset.jpg'),
  l_m1: require('../assets/img/l_m1.jpg'),
  l_m2: require('../assets/img/l_m2.jpg'),
  l_w1: require('../assets/img/l_w1.jpg'),
  l_w2: require('../assets/img/l_w2.jpg'),
  lav: require('../assets/img/lav.jpg'),
  m_check: require('../assets/img/m_check.jpg'),
  m_floral: require('../assets/img/m_floral.jpg'),
  m_suit: require('../assets/img/m_suit.jpg'),
  m_tie: require('../assets/img/m_tie.jpg'),
  md: require('../assets/img/md.jpg'),
  mod_m: require('../assets/img/mod_m.jpg'),
  mod_w: require('../assets/img/mod_w.jpg'),
  shopm: require('../assets/img/shopm.jpg'),
  shopw: require('../assets/img/shopw.jpg'),
  u_f1: require('../assets/img/u_f1.jpg'),
  u_jk: require('../assets/img/u_jk.jpg'),
  u_lav: require('../assets/img/u_lav.jpg'),
  u_md: require('../assets/img/u_md.jpg'),
  w_black: require('../assets/img/w_black.jpg'),
  w_green: require('../assets/img/w_green.jpg'),
  w_red: require('../assets/img/w_red.jpg'),
  w_satin: require('../assets/img/w_satin.jpg'),
} as const;
export type ImgKey = keyof typeof IMG;

export const STORE_LOGO = {
  myntra: require('../assets/logos/myntra.png'),
  ajio: require('../assets/logos/ajio.png'),
  amazon: require('../assets/logos/amazon.png'),
  flipkart: require('../assets/logos/flipkart.png'),
} as const;
