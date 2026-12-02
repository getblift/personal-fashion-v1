// Step 2: swipe four real looks. Loves map onto Profile.styles.
import { useEffect, useRef } from 'react';
import { Animated, Image, PanResponder, Pressable, StyleSheet, Text, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { IMG, type ImgKey } from '../brand';
import { Panel } from '../Panel';
import { LOOKSET, type Look } from '../steps';
import { useApp } from '../state';
import { C, F, em } from '../theme';
import { Btn, Lnk, T1 } from '../ui';

function Card({ look, back, x }: { look: Look; back?: boolean; x?: Animated.Value }) {
  const rot = x?.interpolate({ inputRange: [-260, 0, 260], outputRange: ['-14deg', '0deg', '14deg'] });
  return (
    <Animated.View style={[st.card, back ? st.back : x && { transform: [{ translateX: x }, { rotate: rot! }] }]}>
      {x && <Animated.Text style={[st.stamp, st.y, { opacity: x.interpolate({ inputRange: [0, 90], outputRange: [0, 1], extrapolate: 'clamp' }) }]}>LOVE</Animated.Text>}
      {x && <Animated.Text style={[st.stamp, st.n, { opacity: x.interpolate({ inputRange: [-90, 0], outputRange: [1, 0], extrapolate: 'clamp' }) }]}>PASS</Animated.Text>}
      <Image source={IMG[look.img as ImgKey]} style={st.img} resizeMode="cover" accessibilityLabel={`${look.n} look`} />
      <Text style={st.cn}>{look.n}</Text>
    </Animated.View>
  );
}

export function Style() {
  const { S, set, go } = useApp();
  const looks = LOOKSET[S.shopFor];
  const d = S.deck;
  const x = useRef(new Animated.Value(0)).current;
  const busy = useRef(false);
  const dRef = useRef(d);
  dRef.current = d;

  useEffect(() => { x.setValue(0); busy.current = false; }, [d, x]);

  const vote = (love: boolean) => {
    if (busy.current || dRef.current >= looks.length) return;
    busy.current = true;
    const look = looks[dRef.current]!;
    Animated.timing(x, { toValue: love ? 360 : -360, duration: 260, useNativeDriver: false }).start(() => {
      const next = dRef.current + 1;
      set((s) => ({ deck: next, loves: love ? [...s.loves, { n: look.n, t: look.t }] : s.loves }));
      if (next >= looks.length) go('us');
    });
  };
  const voteRef = useRef(vote);
  voteRef.current = vote;

  const pan = useRef(PanResponder.create({
    onMoveShouldSetPanResponder: (_e, g) => Math.abs(g.dx) > 6 && Math.abs(g.dx) > Math.abs(g.dy),
    onPanResponderMove: (_e, g) => x.setValue(g.dx),
    onPanResponderRelease: (_e, g) => {
      if (Math.abs(g.dx) > 80) voteRef.current(g.dx > 0);
      else Animated.spring(x, { toValue: 0, useNativeDriver: false }).start();
    },
  })).current;

  if (d >= looks.length) return <Panel body={<T1>That's the deck</T1>} foot={<Btn onPress={() => go('us')}>Continue</Btn>} />;

  return (
    <Panel fill
      right={<Lnk onPress={() => go('us')} style={{ minHeight: 36 }}>Skip</Lnk>}
      body={<>
        <T1>Your style</T1>
        <View style={st.deck} {...pan.panHandlers}>
          {d + 1 < looks.length && <Card look={looks[d + 1]!} back />}
          <Card key={d} look={looks[d]!} x={x} />
        </View>
        <View style={st.dots}>{looks.map((_, k) => <View key={k} style={[st.dot, k < d && { backgroundColor: C.gold }]} />)}</View>
      </>}
      foot={
        <View style={st.vote}>
          <Pressable accessibilityRole="button" accessibilityLabel="Pass" onPress={() => vote(false)} style={st.vbtn}>
            <Svg width={20} height={20} viewBox="0 0 20 20"><Path d="M4 4L16 16M16 4L4 16" stroke={C.ink} strokeWidth={2.2} /></Svg>
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel="Love" onPress={() => vote(true)} style={[st.vbtn, { backgroundColor: C.navy, borderColor: C.navy }]}>
            <Svg width={22} height={22} viewBox="0 0 24 24"><Path d="M12 20S3 14.5 3 8.5A4.5 4.5 0 0 1 12 6a4.5 4.5 0 0 1 9 2.5C21 14.5 12 20 12 20Z" fill={C.gold} /></Svg>
          </Pressable>
        </View>
      }
    />
  );
}

const st = StyleSheet.create({
  deck: { flex: 1, minHeight: 360, marginTop: 4 },
  card: { ...StyleSheet.absoluteFill, backgroundColor: '#fff', borderWidth: 1, borderColor: C.pline, borderRadius: 20, padding: 10, paddingBottom: 14,
    shadowColor: '#111', shadowOpacity: 0.06, shadowRadius: 20, shadowOffset: { width: 0, height: 16 }, elevation: 3 },
  back: { transform: [{ translateY: 10 }, { scale: 0.95 }], opacity: 0.6 },
  img: { flex: 1, width: '100%', borderRadius: 8, marginBottom: 8 },
  cn: { fontFamily: F.semibold, fontSize: 16, textAlign: 'center', color: C.ink, marginTop: 2 },
  stamp: { position: 'absolute', top: 14, zIndex: 2, backgroundColor: 'rgba(255,255,255,.85)', paddingVertical: 3, paddingHorizontal: 10, borderWidth: 2, borderRadius: 4,
    fontFamily: F.bold, fontSize: 13, letterSpacing: em(13, 0.1) },
  y: { left: 14, color: C.good, borderColor: C.good, transform: [{ rotate: '-8deg' }] },
  n: { right: 14, color: C.bad, borderColor: C.bad, transform: [{ rotate: '8deg' }] },
  dots: { flexDirection: 'row', gap: 4, justifyContent: 'center' },
  dot: { width: 16, height: 3, borderRadius: 2, backgroundColor: C.pline },
  vote: { flexDirection: 'row', justifyContent: 'center', gap: 32, alignItems: 'center', paddingBottom: 4 },
  vbtn: { width: 60, height: 60, borderRadius: 30, borderWidth: 1, borderColor: C.pline, backgroundColor: '#fff', alignItems: 'center', justifyContent: 'center' },
});
