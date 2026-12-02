// Flat-lay garment drawings from v11 (welcome loop card and prototype items), as react-native-svg.
import Svg, { Circle, G, Path, Rect } from 'react-native-svg';

export type GarmentKind = 'shirt' | 'tee' | 'blazer' | 'kurta' | 'trousers' | 'wide' | 'sneaker' | 'loafer';

const st = { stroke: 'rgba(0,0,0,.25)', strokeWidth: 1.5, fill: 'none' } as const;

function shape(k: GarmentKind, c: string) {
  switch (k) {
    case 'shirt': return <><Path d="M30 18L42 12Q50 18 58 12L70 18L86 32L78 42L70 36V88H30V36L22 42L14 32Z" fill={c} /><Path d="M42 12L50 22L58 12M50 22V86" {...st} /></>;
    case 'tee': return <><Path d="M32 16L42 12Q50 20 58 12L68 16L84 30L76 40L68 34V86H32V34L24 40L16 30Z" fill={c} /><Path d="M42 12Q50 20 58 12" {...st} /></>;
    case 'blazer': return <><Path d="M30 18L42 12H58L70 18L86 32L78 42L70 36V92H30V36L22 42L14 32Z" fill={c} /><Path d="M42 12L50 50L58 12Z" fill="#F4EFE4" /><Path d="M42 12L47 36L50 50M58 12L53 36L50 50" {...st} /><Circle cx="50" cy="62" r="2" fill="rgba(0,0,0,.35)" /></>;
    case 'kurta': return <><Path d="M32 14L42 10Q50 16 58 10L68 14L82 30L74 38L68 32L70 94H30L32 32L26 38L18 30Z" fill={c} /><Path d="M50 14V40" {...st} /><Path d="M30 88H70" stroke="#C9A55E" strokeWidth={2} /></>;
    case 'trousers': return <><Path d="M32 8H68L70 92H55L50 34L45 92H30Z" fill={c} /><Path d="M32 16H68" {...st} /></>;
    case 'wide': return <><Path d="M32 8H68L78 92H55L50 36L45 92H22Z" fill={c} /><Path d="M32 16H68" {...st} /></>;
    case 'sneaker': return <><Path d="M10 62Q12 46 28 48L44 54Q60 58 76 60Q90 62 88 72H12Z" fill={c} /><Rect x="10" y="70" width="80" height="7" rx="3" fill="#F7F3EA" stroke="rgba(0,0,0,.15)" /></>;
    case 'loafer': return <><Path d="M12 64Q14 52 30 52L60 56Q86 58 88 70V74H12Z" fill={c} /><Rect x="12" y="72" width="76" height="5" rx="2" fill="#2A1E16" /></>;
  }
}

export function GarmentIcon({ k, c, size = 64 }: { k: GarmentKind; c: string; size?: number }) {
  return <Svg width={size} height={size} viewBox="0 0 100 100"><G>{shape(k, c)}</G></Svg>;
}
