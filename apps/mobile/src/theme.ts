// Design tokens from Blift onboarding v11 (its final v9/v10 overrides): Geist only, tight
// headlines, pill buttons, 1px borders, 20px cards; navy, charcoal, gold, cream and taupe.
import { StyleSheet } from 'react-native';

export const C = {
  bg: '#FBF8F1', // panel background (cream)
  ink: '#161B26',
  mute: '#6A655C',
  line: '#E6E0D4',
  pline: '#E2D9C6',
  soft: '#F1EADB',
  gold: '#A98642',
  goldLight: '#CDA962',
  navy: '#12233F',
  cream: '#F4EFE4',
  taupe: '#B3A394',
  white: '#FFFFFF',
  good: '#2F6F4E',
  bad: '#8A3B2E',
} as const;

export const F = {
  regular: 'Geist_400Regular',
  medium: 'Geist_500Medium',
  semibold: 'Geist_600SemiBold',
  bold: 'Geist_700Bold',
} as const;

/** CSS letter-spacing in em, as React Native points. */
export const em = (size: number, e: number) => size * e;

export const T = StyleSheet.create({
  t1: { fontFamily: F.semibold, fontSize: 26, lineHeight: 28.6, letterSpacing: em(26, -0.035), textAlign: 'center', color: C.ink },
  t2: { fontFamily: F.regular, fontSize: 15, lineHeight: 24, textAlign: 'center', color: C.mute, marginTop: -8 },
  lab: { fontFamily: F.semibold, fontSize: 11.5, lineHeight: 14, letterSpacing: em(11.5, 0.06), textTransform: 'uppercase', color: C.mute, marginBottom: 8 },
  body: { fontFamily: F.regular, fontSize: 15, lineHeight: 24, color: C.ink },
  priv: { fontFamily: F.regular, fontSize: 13, lineHeight: 19, color: C.mute, textAlign: 'center' },
  h4: { fontFamily: F.semibold, fontSize: 15, color: C.ink, marginTop: 4, marginBottom: -8 },
  hint: { fontFamily: F.regular, fontSize: 12, color: C.mute, marginTop: 4 },
});
