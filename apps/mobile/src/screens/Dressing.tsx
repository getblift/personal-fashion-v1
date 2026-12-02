// Steps 6 and 13: the narrated wait while a try-on runs (on a model, then on you).
import { LinearGradient } from 'expo-linear-gradient';
import { useEffect, useRef, useState } from 'react';
import { Animated, Easing, Image, StyleSheet, Text, View } from 'react-native';
import { IMG } from '../brand';
import { ApiError, DEMO, modelTryOn, saveProfile, tryOn } from '../api';
import { Panel } from '../Panel';
import { hFmt, useApp, type Item, type State } from '../state';
import { C, F } from '../theme';
import { Btn, Lnk, T1, T2 } from '../ui';

function Spinner() {
  const r = useRef(new Animated.Value(0)).current;
  useEffect(() => { const a = Animated.loop(Animated.timing(r, { toValue: 1, duration: 1000, easing: Easing.linear, useNativeDriver: true })); a.start(); return () => a.stop(); }, [r]);
  return <Animated.View style={[st.i, st.on, { transform: [{ rotate: r.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] }) }] }]} />;
}

function Ghost({ source }: { source: { uri: string } | number }) {
  const x = useRef(new Animated.Value(0)).current;
  useEffect(() => { const a = Animated.loop(Animated.timing(x, { toValue: 1, duration: 1600, easing: Easing.linear, useNativeDriver: true })); a.start(); return () => a.stop(); }, [x]);
  return (
    <View style={st.ghost}>
      <Image source={source} blurRadius={7} style={[StyleSheet.absoluteFill, { opacity: 0.8 }]} resizeMode="cover" />
      <Animated.View style={[StyleSheet.absoluteFill, { transform: [{ translateX: x.interpolate({ inputRange: [0, 1], outputRange: [-400, 400] }) }] }]}>
        <LinearGradient start={{ x: 0, y: 0.5 }} end={{ x: 1, y: 0.5 }} colors={['transparent', 'rgba(255,255,255,.55)', 'transparent']} style={StyleSheet.absoluteFill} />
      </Animated.View>
    </View>
  );
}

/** Items in try-on order: top, bottom, then the optional layer and shoes (up to 3 per call). */
export function lookItems(slots: State['slots']): Item[] {
  return (['Top', 'Bottom', 'Layer', 'Shoes'] as const).map((n) => slots[n]).filter((x): x is Item => Boolean(x)).slice(0, 3);
}

export function Dressing({ onModel }: { onModel: boolean }) {
  const { S, set, go, later } = useApp();
  const steps = onModel
    ? ['Picking a model close to your build', 'Fitting the top', 'Fitting the bottom and shoes', `Styling it for ${S.occasion}`]
    : ['Reading your photo', `Matching your ${hFmt(S)} frame`, 'Fitting the top', 'Fitting the bottom and shoes', `Styling it for ${S.occasion}`];
  const [error, setError] = useState('');
  const done = useRef({ ticks: false, api: DEMO });
  const next = onModel ? 'model' : 'result';
  const finish = () => { if (done.current.ticks && done.current.api) later(() => go(next), 700); };

  useEffect(() => {
    set({ dress: 0 });
    const tick = (k: number) => {
      set({ dress: k });
      if (k < steps.length) later(() => tick(k + 1), 800);
      else { done.current.ticks = true; finish(); }
    };
    later(() => tick(1), 800);
    if (!DEMO) {
      const items = lookItems(S.slots);
      const note = S.occTxt.trim();
      const run = onModel
        ? modelTryOn(S.shopFor, items)
        : saveProfile(S).catch(() => undefined).then(() => tryOn(items, S.occasion, note, S.auth));
      run.then((r) => {
        set(onModel ? { model: { ...r, items } } : { result: { ...r, items } });
        done.current.api = true;
        finish();
      }).catch((err: unknown) => {
        if (onModel && err instanceof ApiError && err.code === 'sign_in') { set({ toast: err.message }); go('save'); return; }
        setError(err instanceof Error ? err.message : 'Something went wrong. Please try again.');
      });
    }
    // Runs once per visit to this screen.
  }, []);

  const ghost = onModel
    ? IMG[S.shopFor === 'women' ? 'mod_w' : 'mod_m']
    : S.photo && S.photo !== 'sample' ? { uri: S.photo } : IMG[S.shopFor === 'women' ? 'dset' : 'lav'];

  if (error) {
    return <Panel body={<><T1>{onModel ? 'Dressing a model' : 'Dressing you'}</T1><Text style={st.err}>{error}</Text></>}
      foot={<><Btn onPress={() => go(onModel ? 'mdress' : 'dress')}>Try again</Btn><Lnk onPress={() => go('shop')}>Pick something else</Lnk></>} />;
  }

  return (
    <Panel fill
      body={<>
        <T1>{onModel ? 'Dressing a model' : 'Dressing you'}</T1>
        <T2>About a minute.</T2>
        <Ghost source={ghost} />
        <View style={st.steps}>
          {steps.map((s, k) => (
            <View key={s} style={st.li}>
              {k === S.dress ? <Spinner /> : <View style={[st.i, k < S.dress && st.ok]} />}
              <Text style={[st.liText, k <= S.dress && { color: C.ink }, k === S.dress && { fontFamily: F.bold }]}>{s}</Text>
            </View>
          ))}
        </View>
      </>}
      foot={<Lnk onPress={() => go('shop')}>Keep browsing</Lnk>}
    />
  );
}

const st = StyleSheet.create({
  ghost: { flex: 1, minHeight: 0, borderRadius: 12, backgroundColor: C.soft, overflow: 'hidden' },
  steps: { gap: 7 },
  li: { flexDirection: 'row', alignItems: 'center', gap: 9 },
  liText: { fontFamily: F.regular, fontSize: 13.5, color: C.mute },
  i: { width: 16, height: 16, borderRadius: 8, borderWidth: 1.5, borderColor: C.taupe },
  on: { borderColor: C.gold, borderTopColor: 'transparent' },
  ok: { backgroundColor: C.gold, borderColor: C.gold },
  err: { fontFamily: F.regular, fontSize: 15, lineHeight: 22, color: C.bad, textAlign: 'center' },
});
