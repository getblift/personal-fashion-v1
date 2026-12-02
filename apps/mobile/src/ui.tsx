// v11's building blocks: one button, one secondary button, one link, one chip, labels.
import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View, type StyleProp, type TextStyle, type ViewStyle } from 'react-native';
import { C, F, T, em } from './theme';

export function T1({ children, style }: { children: ReactNode; style?: StyleProp<TextStyle> }) {
  return <Text style={[T.t1, style]} accessibilityRole="header">{children}</Text>;
}
export function T2({ children, style }: { children: ReactNode; style?: StyleProp<TextStyle> }) {
  return <Text style={[T.t2, style]}>{children}</Text>;
}
export function Lab({ children, style }: { children: ReactNode; style?: StyleProp<TextStyle> }) {
  return <Text style={[T.lab, style]}>{children}</Text>;
}

export function Btn({ children, onPress, disabled, gold, style }: { children: ReactNode; onPress?: () => void; disabled?: boolean; gold?: boolean; style?: StyleProp<ViewStyle> }) {
  return (
    <Pressable accessibilityRole="button" disabled={disabled} onPress={onPress}
      style={({ pressed }) => [s.btn, gold && { backgroundColor: C.gold }, disabled && { opacity: 0.38 }, pressed && !disabled && { opacity: 0.85 }, style]}>
      {typeof children === 'string' ? <Text style={s.btnText}>{children}</Text> : children}
    </Pressable>
  );
}

export function Btn2({ children, onPress, on, style }: { children: ReactNode; onPress?: () => void; on?: boolean; style?: StyleProp<ViewStyle> }) {
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => [s.btn, s.btn2, on && s.btn2On, pressed && { opacity: 0.8 }, style]}>
      <Text style={[s.btnText, { color: C.ink }]}>{children}</Text>
    </Pressable>
  );
}

export function Lnk({ children, onPress, style, color }: { children: ReactNode; onPress?: () => void; style?: StyleProp<ViewStyle>; color?: string }) {
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={[s.lnk, style]} hitSlop={4}>
      <Text style={[s.lnkText, color ? { color } : null]}>{children}</Text>
    </Pressable>
  );
}

export function Chip({ label, on, tone, small, onPress }: { label: string; on?: boolean; tone?: 'tight' | 'loose'; small?: string; onPress?: () => void }) {
  const bg = tone === 'tight' ? C.bad : tone === 'loose' ? C.taupe : on ? C.navy : C.white;
  const border = tone === 'tight' ? C.bad : tone === 'loose' ? C.taupe : on ? C.navy : C.line;
  const fg = tone === 'tight' || (on && !tone) ? C.white : C.ink;
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ selected: Boolean(on || tone) }} onPress={onPress}
      style={[s.chip, { backgroundColor: bg, borderColor: border }]}>
      <Text style={[s.chipText, { color: fg }]}>{label}{small ? <Text style={s.chipSmall}>{` ${small}`}</Text> : null}</Text>
    </Pressable>
  );
}

export function Chips({ children, center }: { children: ReactNode; center?: boolean }) {
  return <View style={[s.chips, center && { justifyContent: 'center' }]}>{children}</View>;
}

export function Kick({ children }: { children: ReactNode }) {
  return <Text style={[T.lab, { marginTop: 4, marginBottom: -4 }]}>{children}</Text>;
}

export const s = StyleSheet.create({
  btn: { width: '100%', height: 48, borderRadius: 999, backgroundColor: C.navy, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 10 },
  btnText: { fontFamily: F.medium, fontSize: 15, letterSpacing: em(15, 0.01), color: C.white },
  btn2: { backgroundColor: 'transparent', borderWidth: 1, borderColor: C.line },
  btn2On: { borderColor: C.navy, borderWidth: 2 },
  lnk: { minHeight: 40, alignItems: 'center', justifyContent: 'center', alignSelf: 'center', paddingHorizontal: 8 },
  lnkText: { fontFamily: F.medium, fontSize: 14, letterSpacing: em(14, 0.01), color: C.mute },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { height: 34, borderRadius: 999, paddingHorizontal: 14, borderWidth: 1, justifyContent: 'center' },
  chipText: { fontFamily: F.medium, fontSize: 13.5 },
  chipSmall: { fontSize: 11, opacity: 0.85 },
});
