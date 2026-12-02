// The v11 panel, full screen: top bar (logo + one action), gold progress line, body, footer.
import type { ReactNode } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { SvgXml } from 'react-native-svg';
import { LOGO_DARK, LOGO_LIGHT } from './brand';
import { idx, STEPS } from './steps';
import { useApp } from './state';
import { C, F } from './theme';
import { Lnk } from './ui';

export interface PanelProps {
  body: ReactNode;
  foot?: ReactNode;
  /** Right side of the top bar; default is Back on the early screens. */
  right?: ReactNode | null;
  dark?: boolean;
  /** Welcome screen: the loop sits behind the top bar, logo hidden. */
  land?: ReactNode;
  /** Body fills the screen instead of scrolling (deck, results). */
  fill?: boolean;
}

export function Panel({ body, foot, right, dark, land, fill }: PanelProps) {
  const { S, go } = useApp();
  const insets = useSafeAreaInsets();
  const back = S.i > 0 && S.i < idx('shop') ? <Lnk onPress={() => go(S.i - 1)} style={st.pbtn} color={dark ? C.cream : undefined}>Back</Lnk> : null;
  const content = <View style={[st.body, land ? { justifyContent: 'flex-end', paddingBottom: 2, gap: 10 } : null]}>{body}</View>;
  return (
    <View style={[st.panel, dark && { backgroundColor: C.navy }]}>
      {land}
      <View style={[st.top, { paddingTop: insets.top, height: 52 + insets.top }, !land && { borderBottomWidth: 1, borderBottomColor: dark ? '#2B4066' : C.pline }]}>
        {land ? <View /> : <SvgXml xml={dark ? LOGO_DARK : LOGO_LIGHT} height={22} width={53} accessibilityLabel="blift" />}
        <View>{right === undefined ? back : right}</View>
      </View>
      {!land && <View style={st.prog}><View style={[st.bar, { width: `${(S.i / (STEPS.length - 1)) * 100}%` }]} /></View>}
      {fill || land ? <View style={{ flex: 1 }}>{content}</View> : (
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ flexGrow: 1 }} keyboardShouldPersistTaps="handled">{content}</ScrollView>
      )}
      {foot ? <View style={[st.foot, { paddingBottom: (land ? 26 : 20) + insets.bottom }]}>{foot}</View> : <View style={{ height: insets.bottom }} />}
      {S.toast ? <View style={[st.toast, { bottom: 86 + insets.bottom }]} accessibilityLiveRegion="polite"><Text style={st.toastText}>{S.toast}</Text></View> : null}
    </View>
  );
}

const st = StyleSheet.create({
  panel: { flex: 1, backgroundColor: C.bg },
  top: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 20, zIndex: 2 },
  pbtn: { minHeight: 36, paddingHorizontal: 0 },
  prog: { height: 2, backgroundColor: C.pline },
  bar: { height: '100%', backgroundColor: C.gold },
  body: { flex: 1, paddingTop: 24, paddingHorizontal: 20, paddingBottom: 12, gap: 16, zIndex: 1 },
  foot: { paddingTop: 12, paddingHorizontal: 20, gap: 4, zIndex: 1 },
  toast: { position: 'absolute', left: 14, right: 14, backgroundColor: C.ink, borderRadius: 8, paddingVertical: 10, paddingHorizontal: 12, zIndex: 5,
    shadowColor: '#000', shadowOpacity: 0.25, shadowRadius: 10, shadowOffset: { width: 0, height: 8 }, elevation: 6 },
  toastText: { fontFamily: F.regular, fontSize: 13, color: C.cream },
});

export const panelText = StyleSheet.create({ pbtn: { fontFamily: F.medium, fontSize: 14 } });
