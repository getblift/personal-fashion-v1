// Step 3: the founders' own before-and-after. Step 4: where do you shop (Myntra is off for now).
import { Image, Pressable, StyleSheet, Text, View } from 'react-native';
import { IMG, STORE_LOGO, type ImgKey } from '../brand';
import { Panel } from '../Panel';
import { LIVE_STORES, STORES } from '../steps';
import { useApp } from '../state';
import { C, F } from '../theme';
import { Btn, Lnk, T1 } from '../ui';

function Fig({ img, cap, after, label }: { img: ImgKey; cap: string; after?: boolean; label: string }) {
  return (
    <View style={[st.fig, after && st.after]}>
      <Image source={IMG[img]} style={st.figImg} resizeMode="cover" accessibilityLabel={label} />
      <View style={st.cap}><Text style={st.capText}>{cap}</Text></View>
    </View>
  );
}

export function Us() {
  const { go } = useApp();
  const row = (b: ImgKey, r: ImgKey, who: string, what: string) => (
    <View style={st.row}>
      <Fig img={b} cap="Before" label={`${who}'s own photo`} />
      <Fig img={r} cap="On Blift" after label={`${who} on Blift, wearing ${what}`} />
    </View>
  );
  return (
    <Panel fill
      body={<>
        <T1>We tried it on ourselves first</T1>
        <View style={st.ba}>{row('u_md', 'u_lav', 'Founder one', 'a lavender shirt')}{row('u_f1', 'u_jk', 'Founder two', 'a suede jacket')}</View>
      </>}
      foot={<><Btn onPress={() => go('stores')}>Start shopping</Btn><Lnk onPress={() => go('photo')}>Set up my profile first</Lnk></>}
    />
  );
}

export function Stores() {
  const { S, set, go } = useApp();
  const toggle = (n: string) => set((s) => ({ stores: s.stores.includes(n) ? s.stores.filter((x) => x !== n) : [...s.stores, n] }));
  const all = () => { set({ stores: [...LIVE_STORES] }); go('shop'); };
  return (
    <Panel fill
      right={<Lnk onPress={all} style={{ minHeight: 36 }}>Skip</Lnk>}
      body={<>
        <T1>Where do you shop?</T1>
        <View style={st.grid}>
          {[STORES.slice(0, 2), STORES.slice(2)].map((pair, r) => (
            <View key={r} style={st.gridRow}>
              {pair.map((s) => {
                const on = S.stores.includes(s.name);
                return (
                  <Pressable key={s.id} accessibilityRole="button" accessibilityLabel={s.live ? s.name : `${s.name}, coming soon`}
                    accessibilityState={{ selected: on, disabled: !s.live }} disabled={!s.live} onPress={() => toggle(s.name)}
                    style={[st.store, on && st.storeOn, !s.live && { opacity: 0.45 }]}>
                    <Image source={STORE_LOGO[s.id]} style={{ width: '78%', height: s.logoH }} resizeMode="contain" />
                    {!s.live && <Text style={st.soon}>Coming soon</Text>}
                    {on && <View style={st.tick}><Text style={st.tickText}>✓</Text></View>}
                  </Pressable>
                );
              })}
            </View>
          ))}
        </View>
      </>}
      foot={<><Btn disabled={!S.stores.length} onPress={() => go('shop')}>Continue</Btn><Lnk onPress={all}>Select all</Lnk></>}
    />
  );
}

const st = StyleSheet.create({
  ba: { flex: 1, gap: 12 },
  row: { flex: 1, flexDirection: 'row', gap: 12 },
  fig: { flex: 1, borderRadius: 20, overflow: 'hidden', backgroundColor: '#3a3936' },
  after: { borderWidth: 2, borderColor: C.gold },
  figImg: { width: '100%', height: '100%' },
  cap: { position: 'absolute', left: 6, bottom: 6, backgroundColor: 'rgba(251,248,241,.92)', borderRadius: 99, paddingHorizontal: 8, paddingVertical: 2 },
  capText: { fontFamily: F.medium, fontSize: 11, color: C.ink },
  grid: { flex: 1, gap: 12 },
  gridRow: { flex: 1, flexDirection: 'row', gap: 12 },
  store: { flex: 1, minHeight: 84, borderRadius: 20, borderWidth: 1, borderColor: C.line, backgroundColor: '#fff', alignItems: 'center', justifyContent: 'center', padding: 10 },
  storeOn: { borderColor: C.navy, borderWidth: 2 },
  soon: { fontFamily: F.medium, fontSize: 11.5, color: C.mute, marginTop: 6 },
  tick: { position: 'absolute', right: 8, top: 8, width: 18, height: 18, borderRadius: 9, backgroundColor: C.navy, alignItems: 'center', justifyContent: 'center' },
  tickText: { color: C.cream, fontSize: 11, fontFamily: F.bold },
});
