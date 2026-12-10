// Step 9: one full-length photo, checked before it is used.
import * as ImagePicker from 'expo-image-picker';
import { useEffect, useRef } from 'react';
import { Animated, Easing, Image, Pressable, StyleSheet, Text, View } from 'react-native';
import { Asset } from 'expo-asset';
import Svg, { Path } from 'react-native-svg';
import { IMG } from '../brand';
import { ApiError, DEMO, photoDataUrl, uploadPhoto } from '../api';
import { Panel } from '../Panel';
import { toneFromIta } from '../steps';
import { useApp } from '../state';
import { C, F, T } from '../theme';
import { Btn, Lab, Lnk, T1 } from '../ui';

const CHECKS = ['Head to toe in the frame', 'Just you, standing straight', 'Even light, plain background', 'Fitted clothes work best'];

function Breathe() {
  const v = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const a = Animated.loop(Animated.sequence([
      Animated.timing(v, { toValue: 1, duration: 1800, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
      Animated.timing(v, { toValue: 0, duration: 1800, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
    ]));
    a.start();
    return () => a.stop();
  }, [v]);
  return (
    <View style={st.addc}>
      <Animated.View style={[st.ring, { opacity: v.interpolate({ inputRange: [0, 1], outputRange: [0.35, 0.9] }), transform: [{ scale: v.interpolate({ inputRange: [0, 1], outputRange: [0.94, 1.06] }) }] }]} />
      <Svg width={26} height={26} viewBox="0 0 26 26"><Path d="M13 5v16M5 13h16" stroke={C.navy} strokeWidth={2} strokeLinecap="round" /></Svg>
    </View>
  );
}

export function Photo() {
  const { S, set, go, later } = useApp();
  const has = Boolean(S.photo);
  const sample = IMG[S.shopFor === 'women' ? 'dlean' : 'md'];
  const ex = IMG[S.shopFor === 'women' ? 'w_red' : 'm_suit'];

  const check = (uri: string) => {
    set({ photoChecks: 0, photoError: '', photoUp: DEMO || !S.auth ? 'none' : 'uploading' });
    const tick = (k: number) => { set({ photoChecks: k }); if (k < 3 || (k < 4 && (DEMO || !S.auth))) later(() => tick(k + 1), 350); };
    later(() => tick(1), 350);
    if (DEMO || !S.auth) return; // without sign-in the photo uploads after Save
    void (async () => {
      try {
        const r = await uploadPhoto(await photoDataUrl(uri), S.auth);
        set({ photoChecks: 4, photoUp: 'ok', ...(r.skin ? { tone: toneFromIta(r.skin.ita), toneFromPhoto: true } : {}) });
      } catch (err) {
        // A wrong access code: back to sign-in to type it again (otherwise there's no way back).
        if (err instanceof ApiError && err.code === 'bad_access_code') {
          set({ auth: null, photoChecks: 0, photoUp: 'none' });
          go('save');
          set({ toast: err.message });
          return;
        }
        set({ photoChecks: 0, photoUp: 'failed', photoError: err instanceof ApiError ? err.message : 'We couldn\'t upload your photo. Please try again.' });
      }
    })();
  };

  // Signed in after choosing a photo (via Save): upload it now.
  useEffect(() => {
    if (S.photo && S.auth && !DEMO && S.photoUp === 'none') check(S.photo === 'sample' ? Asset.fromModule(sample).uri : S.photo);
  }, []);

  const pick = async (more = false) => {
    const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], allowsMultipleSelection: !more, selectionLimit: more ? 1 : 4, quality: 1 });
    if (r.canceled || !r.assets.length) return;
    const uris = r.assets.map((a) => a.uri);
    if (more) { set((s) => ({ extra: [...s.extra, ...uris].slice(0, 3) })); return; }
    set({ photo: uris[0]!, extra: uris.slice(1, 4) });
    check(uris[0]!);
  };
  const useSample = async () => {
    set({ photo: 'sample', extra: [] });
    const a = Asset.fromModule(sample);
    await a.downloadAsync().catch(() => undefined);
    check(a.localUri ?? a.uri);
  };

  return (
    <Panel
      right={<Lnk onPress={() => go('read')} style={{ minHeight: 36 }}>Later</Lnk>}
      body={<>
        <T1>Add a full-length photo</T1>
        {has ? (
          <View style={st.frame}>
            <Image source={S.photo === 'sample' ? sample : { uri: S.photo }} style={st.frameImg} resizeMode="contain" accessibilityLabel="Your photo" />
          </View>
        ) : (
          <Pressable accessibilityRole="button" accessibilityLabel="Choose photo" onPress={() => void pick()} style={[st.frame, st.add]}><Breathe /></Pressable>
        )}
        {has && (
          <View style={{ gap: 8 }}>
            <Lab style={{ marginBottom: 0 }}>More angles help us read you better</Lab>
            <View style={st.mrow}>
              {S.extra.map((u) => <Image key={u} source={{ uri: u }} style={st.mimg} />)}
              {S.extra.length < 3 && <Pressable accessibilityRole="button" accessibilityLabel="Add another photo" onPress={() => void pick(true)} style={st.madd}><Text style={st.maddText}>+</Text></Pressable>}
            </View>
          </View>
        )}
        {has ? (
          <View style={{ gap: 5 }}>
            {CHECKS.map((c, k) => (
              <View key={c} style={st.li}>
                <View style={[st.ci, k < S.photoChecks && st.cok]}>{k < S.photoChecks && <Text style={st.tick}>✓</Text>}</View>
                <Text style={st.liText}>{c}</Text>
              </View>
            ))}
            {S.photoError ? <Text style={st.err}>{S.photoError}</Text> : null}
          </View>
        ) : (
          <View style={st.ex}>
            {([['ok', 'Full length'], ['close', 'Too close'], ['dark', 'Too dark']] as const).map(([k, label]) => (
              <View key={k} style={{ flex: 1, alignItems: 'center' }}>
                <View style={st.im}>
                  <Image source={ex} resizeMode="cover" style={[st.exImg, k === 'ok' && { top: '-20%', height: '140%' }, k === 'close' && st.close]} />
                  {k === 'dark' && <View style={[StyleSheet.absoluteFill, { backgroundColor: 'rgba(0,0,0,.72)' }]} />}
                  <View style={[st.badge, { backgroundColor: k === 'ok' ? C.good : C.bad }]}><Text style={st.badgeT}>{k === 'ok' ? '✓' : '✕'}</Text></View>
                </View>
                <Text style={st.exCap}>{label}</Text>
              </View>
            ))}
          </View>
        )}
        <Text style={[T.priv, { marginTop: 0 }]}>Private to you. Delete it any time.</Text>
      </>}
      foot={has ? <>
        <Btn disabled={S.photoChecks < 4} onPress={() => go('read')}>Continue</Btn>
        <Lnk onPress={() => void pick()}>Choose another</Lnk>
      </> : <>
        <Btn onPress={() => void pick()}>Choose photo</Btn>
        <Lnk onPress={() => void useSample()}>Use a sample</Lnk>
      </>}
    />
  );
}

const st = StyleSheet.create({
  frame: { height: 300, borderRadius: 20, borderWidth: 1.5, borderStyle: 'dashed', borderColor: C.taupe, backgroundColor: C.soft, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  frameImg: { width: '100%', height: '100%', backgroundColor: '#fff' },
  add: { height: 250, borderStyle: 'solid', borderWidth: 1, borderColor: C.line, backgroundColor: '#fff' },
  addc: { width: 64, height: 64, borderRadius: 32, backgroundColor: C.soft, alignItems: 'center', justifyContent: 'center' },
  ring: { position: 'absolute', top: -10, left: -10, right: -10, bottom: -10, borderRadius: 42, borderWidth: 1, borderColor: 'rgba(169,134,66,.45)' },
  mrow: { flexDirection: 'row', gap: 8 },
  mimg: { width: 48, height: 64, borderRadius: 10 },
  madd: { width: 48, height: 64, borderRadius: 10, borderWidth: 1, borderStyle: 'dashed', borderColor: C.taupe, backgroundColor: '#fff', alignItems: 'center', justifyContent: 'center' },
  maddText: { fontFamily: F.regular, fontSize: 22, color: C.mute },
  li: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  ci: { width: 16, height: 16, borderRadius: 8, borderWidth: 1.5, borderColor: C.taupe, alignItems: 'center', justifyContent: 'center' },
  cok: { backgroundColor: C.good, borderColor: C.good },
  tick: { color: '#fff', fontSize: 9, fontFamily: F.bold, lineHeight: 11 },
  liText: { fontFamily: F.regular, fontSize: 13, color: C.ink },
  err: { fontFamily: F.regular, fontSize: 13, lineHeight: 19, color: C.bad, marginTop: 4 },
  ex: { flexDirection: 'row', gap: 8 },
  im: { width: '100%', height: 104, borderRadius: 14, overflow: 'hidden', backgroundColor: '#3a3936', marginBottom: 4 },
  exImg: { position: 'absolute', left: 0, top: 0, width: '100%', height: '100%' },
  close: { width: '260%', height: '260%', left: '-80%', top: '-22%' },
  badge: { position: 'absolute', right: 5, top: 5, width: 20, height: 20, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  badgeT: { color: '#fff', fontFamily: F.bold, fontSize: 12 },
  exCap: { fontFamily: F.medium, fontSize: 12, color: C.mute },
});
