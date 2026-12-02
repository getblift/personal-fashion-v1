// Step 1: a 5-second loop (a piece on a store page, the snap, a shopper wearing it), then Get started.
import { LinearGradient } from 'expo-linear-gradient';
import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, Easing, StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, Path, SvgXml } from 'react-native-svg';
import { IMG, LOGO_DARK } from '../brand';
import { GarmentIcon } from '../garments';
import { Panel } from '../Panel';
import { SCENES } from '../steps';
import { useApp } from '../state';
import { C, F, em } from '../theme';
import { Btn, Lnk } from '../ui';

const ACircle = Animated.createAnimatedComponent(Circle);
const RING = 94.3;

export function Welcome() {
  const { go, set } = useApp();
  const [scene, setScene] = useState(0);
  const v = useRef({
    card: new Animated.Value(0), // 0 hidden, 1 shown
    snap: new Animated.Value(0),
    on: new Animated.Value(0),
    ring: new Animated.Value(RING),
    flash: new Animated.Value(0),
  }).current;

  useEffect(() => {
    let alive = true;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const at = (fn: () => void, ms: number) => timers.push(setTimeout(() => alive && fn(), ms));
    const t = (val: Animated.Value, to: number, ms: number, easing = Easing.out(Easing.cubic)) =>
      Animated.timing(val, { toValue: to, duration: ms, easing, useNativeDriver: false });
    let reduce = false;
    void AccessibilityInfo.isReduceMotionEnabled().then((r) => { reduce = r; });

    const loop = (k: number) => {
      setScene(k);
      if (reduce) { v.card.setValue(0); v.on.setValue(1); return; }
      v.on.setValue(0); v.snap.setValue(0); v.flash.setValue(0); v.ring.setValue(RING);
      Animated.parallel([t(v.card, 1, 500, Easing.bezier(0.5, 0, 0.3, 1)), t(v.ring, 0, 1300, Easing.linear)]).start();
      at(() => Animated.parallel([t(v.snap, 1, 450, Easing.bezier(0.3, 1.6, 0.5, 1)), Animated.sequence([t(v.flash, 0.45, 120), t(v.flash, 0, 250)])]).start(), 1500);
      at(() => Animated.parallel([t(v.on, 1, 550), t(v.card, 0, 500, Easing.bezier(0.5, 0, 0.3, 1))]).start(), 1950);
      at(() => { Animated.parallel([t(v.on, 0, 450), t(v.snap, 0, 300)]).start(); at(() => loop((k + 1) % SCENES.length), 450); }, 4700);
    };
    loop(0);
    return () => { alive = false; timers.forEach(clearTimeout); };
  }, [v]);

  const sc = SCENES[scene]!;
  const stage = (
    <View style={st.stage} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <View style={st.store}><View style={st.url} /><View style={[st.nav, { width: '60%' }]} /><View style={[st.nav, { width: '38%' }]} /></View>
      <Animated.Image source={IMG[sc.img]} resizeMode="cover"
        style={[StyleSheet.absoluteFill, { opacity: v.on, transform: [{ scale: v.on.interpolate({ inputRange: [0, 1], outputRange: [1.08, 1] }) }] }]} />
      <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: '#fff', opacity: v.flash, zIndex: 4 }]} />
      <Animated.View style={[st.card, {
        opacity: v.card,
        transform: [
          { translateY: v.on.interpolate({ inputRange: [0, 1], outputRange: [0, 170] }) },
          { translateX: v.on.interpolate({ inputRange: [0, 1], outputRange: [0, -80] }) },
          { translateY: v.card.interpolate({ inputRange: [0, 1], outputRange: [24, 0] }) },
          { scale: Animated.add(v.snap.interpolate({ inputRange: [0, 1], outputRange: [1, 1.04] }), v.on.interpolate({ inputRange: [0, 1], outputRange: [0, -0.84] })) },
        ],
      }]}>
        <View style={st.gar}><GarmentIcon k={sc.g} c={sc.c} size={130} /></View>
        <View style={st.ln} /><View style={[st.ln, { width: '55%' }]} />
        <Text style={st.price}>₹1,299</Text>
        <Svg style={st.ring} viewBox="0 0 36 36">
          <Circle cx="18" cy="18" r="15" fill="#fff" stroke="#E2D9C6" strokeWidth={3} />
          <ACircle cx="18" cy="18" r="15" fill="none" stroke={C.gold} strokeWidth={3} strokeDasharray={`${RING}`} strokeDashoffset={v.ring} transform="rotate(-90 18 18)" />
        </Svg>
      </Animated.View>
      <Animated.View style={[st.star, {
        opacity: Animated.subtract(v.snap, v.on).interpolate({ inputRange: [-1, 0, 1], outputRange: [0, 0, 1], extrapolate: 'clamp' }),
        transform: [
          { translateY: v.on.interpolate({ inputRange: [0, 1], outputRange: [0, -40] }) },
          { scale: v.snap.interpolate({ inputRange: [0, 1], outputRange: [0.2, 1.25] }) },
          { rotate: v.snap.interpolate({ inputRange: [0, 1], outputRange: ['-40deg', '0deg'] }) },
        ],
      }]}>
        <Svg width={64} height={70} viewBox="200 0 50 54"><Path d="M229.51,4.39 Q227.00,27.98 242.73,33.13 Q226.28,32.08 221.48,49.97 Q223.09,31.52 207.27,26.87 Q223.81,27.41 229.51,4.39 Z" fill={C.goldLight} /></Svg>
      </Animated.View>
      <Animated.View style={[st.chip, { opacity: v.on, transform: [{ translateY: v.on.interpolate({ inputRange: [0, 1], outputRange: [8, 0] }) }] }]}>
        <View style={st.th}><GarmentIcon k={sc.g} c={sc.c} size={40} /></View>
        <Text style={st.chipB}>ON YOU</Text>
      </Animated.View>
      <LinearGradient colors={['rgba(18,35,63,0)', C.navy]} locations={[0, 0.92]} style={st.fade} />
    </View>
  );

  return (
    <Panel dark land={stage}
      right={<Lnk onPress={() => set({ toast: 'Access code: enter it after you pick your first look.' })} style={st.login} color={C.cream}>Log in</Lnk>}
      body={<>
        <SvgXml xml={LOGO_DARK} height={56} width={135} style={{ alignSelf: 'center', marginBottom: 2 }} accessibilityLabel="blift" />
        <Text style={st.title} accessibilityRole="header">See it on you</Text>
      </>}
      foot={<Btn gold onPress={() => go('style')}>Get started</Btn>}
    />
  );
}

const st = StyleSheet.create({
  stage: { position: 'absolute', left: 0, right: 0, top: 0, height: '62%', overflow: 'hidden', backgroundColor: '#ECE5D6' },
  store: { ...StyleSheet.absoluteFill, paddingTop: 98, paddingHorizontal: 22 },
  url: { height: 22, borderRadius: 11, backgroundColor: '#fff', marginBottom: 16 },
  nav: { height: 8, borderRadius: 4, backgroundColor: '#D9D0BD', marginBottom: 10 },
  card: { position: 'absolute', left: '50%', top: 132, width: 176, marginLeft: -88, backgroundColor: '#fff', borderRadius: 12, padding: 14, paddingTop: 12, zIndex: 2,
    shadowColor: C.navy, shadowOpacity: 0.22, shadowRadius: 15, shadowOffset: { width: 0, height: 14 }, elevation: 8 },
  gar: { height: 150, alignItems: 'center', justifyContent: 'center', backgroundColor: C.cream, borderRadius: 8, marginBottom: 10 },
  ln: { height: 7, borderRadius: 4, backgroundColor: C.pline, marginBottom: 7, width: '85%' },
  price: { fontFamily: F.bold, fontSize: 15, color: C.ink },
  ring: { position: 'absolute', right: 10, top: 10, width: 30, height: 30 },
  star: { position: 'absolute', left: '50%', top: 106, marginLeft: 44, zIndex: 3 },
  chip: { position: 'absolute', left: 14, top: '63%', zIndex: 6, flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: 'rgba(251,248,241,.95)', borderRadius: 10,
    paddingVertical: 5, paddingLeft: 5, paddingRight: 12, shadowColor: '#000', shadowOpacity: 0.2, shadowRadius: 8, shadowOffset: { width: 0, height: 6 }, elevation: 4 },
  th: { width: 38, height: 44, borderRadius: 6, backgroundColor: C.cream, alignItems: 'center', justifyContent: 'center' },
  chipB: { fontFamily: F.bold, fontSize: 11, letterSpacing: em(11, 0.1), color: '#86672A' },
  fade: { position: 'absolute', left: 0, right: 0, bottom: 0, height: 150, zIndex: 5 },
  login: { backgroundColor: 'rgba(18,35,63,.6)', borderRadius: 99, paddingHorizontal: 12, minHeight: 30 },
  title: { fontFamily: F.semibold, fontSize: 34, lineHeight: 34, letterSpacing: em(34, -0.045), color: C.cream, textAlign: 'center' },
});

