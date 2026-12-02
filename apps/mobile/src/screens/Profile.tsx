// Steps 10 to 12: proportion and colour, fit, personal feel.
import Slider from '@react-native-community/slider';
import { useEffect } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { DEMO } from '../api';
import { Panel } from '../Panel';
import { AREAS, FEEL, NEVER, SIZES, TONES } from '../steps';
import { depth, hFmt, ready, useApp, type State } from '../state';
import { C, F } from '../theme';
import { Btn, Chip, Chips, Kick, Lab, Lnk, T1, T2 } from '../ui';

type Key = 'frame' | 'torso' | 'build' | 'contrast' | 'under' | 'size';

function Row({ lab, k, opts }: { lab: string; k: Key; opts: string[] }) {
  const { S, set } = useApp();
  const toggle = (o: string) => set((s) => ({ [k]: s[k] === o && k !== 'size' ? (k === 'under' ? 'Not sure' : '') : o } as Partial<State>));
  return (
    <View>
      <Lab>{lab}</Lab>
      <Chips>{opts.map((o) => <Chip key={o} label={o} on={S[k] === o} onPress={() => toggle(o)} />)}</Chips>
    </View>
  );
}

export function Read() {
  const { S, set, go } = useApp();
  const fp = Boolean(S.photo);
  // Prototype only: v11 shows what a full photo read would fill in. Live, only skin depth is measured.
  useEffect(() => {
    if (!DEMO || !fp || S.frame) return;
    const w = S.shopFor === 'women';
    set({ frame: w ? 'Balanced' : 'Shoulders wider', torso: 'Balanced', build: 'Average', contrast: w ? 'High' : 'Medium', tone: w ? 4 : 5, under: 'Warm', size: S.size || (w ? 'S' : 'M') });
  }, []);
  const sub = !fp ? 'Pick what fits.'
    : DEMO ? `Filled in from your ${S.extra.length ? `${S.extra.length + 1} photos` : 'photo'}. Fix anything we got wrong.`
      : S.toneFromPhoto ? 'Skin depth is read from your photo. Pick the rest, or fix anything we got wrong.' : 'Pick what fits.';
  return (
    <Panel
      right={<Lnk onPress={() => go('fit')} style={{ minHeight: 36 }}>Skip</Lnk>}
      body={<>
        <T1>{fp ? 'What we see' : 'About you'}</T1>
        <T2>{sub}</T2>
        <Kick>Proportion</Kick>
        <Row lab="Shoulders and hips" k="frame" opts={['Shoulders wider', 'Balanced', 'Hips wider']} />
        <Row lab="Torso and legs" k="torso" opts={['Longer torso', 'Balanced', 'Longer legs']} />
        <Row lab="Build" k="build" opts={['Lean', 'Average', 'Fuller']} />
        <Kick>Colour</Kick>
        <Tones />
        <Row lab="Contrast with hair and eyes" k="contrast" opts={['Low', 'Medium', 'High']} />
        <Row lab="Undertone" k="under" opts={['Warm', 'Cool', 'Neutral', 'Not sure']} />
      </>}
      foot={<Btn onPress={() => go('fit')}>Continue</Btn>}
    />
  );
}

function Tones() {
  const { S, set } = useApp();
  return (
    <View>
      <View style={st.hrow}><Lab>Skin depth</Lab><Lab style={{ color: C.ink }}>{depth(S.tone)}</Lab></View>
      <View style={st.tones}>
        {TONES.map((c, k) => (
          <Pressable key={c} accessibilityRole="button" accessibilityLabel={`Skin tone ${k + 1}`} accessibilityState={{ selected: S.tone === k }}
            onPress={() => set({ tone: k })} style={[st.tone, { backgroundColor: c }, S.tone === k && st.toneOn]} />
        ))}
      </View>
    </View>
  );
}

export function Fit() {
  const { S, set, go } = useApp();
  const cyc = (a: string) => set((s) => {
    const cur = s.areas[a];
    const areas = { ...s.areas };
    if (cur === 'tight') areas[a] = 'loose'; else if (cur === 'loose') delete areas[a]; else areas[a] = 'tight';
    return { areas };
  });
  return (
    <Panel
      right={<Lnk onPress={() => go('feel')} style={{ minHeight: 36 }}>Skip</Lnk>}
      body={<>
        <T1>Your fit</T1>
        <View>
          <View style={st.hrow}><Lab>Height</Lab><Text style={st.hval}>{hFmt(S)}</Text></View>
          <Slider minimumValue={140} maximumValue={210} step={1} value={S.cm} onValueChange={(v) => set({ cm: Math.round(v) })}
            minimumTrackTintColor={C.navy} maximumTrackTintColor={C.pline} thumbTintColor={C.navy} accessibilityLabel="Height in centimetres" style={{ height: 28 }} />
          <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 8 }}>
            <Chip label="cm" on={S.unit === 'cm'} onPress={() => set({ unit: 'cm' })} />
            <Chip label="ft" on={S.unit === 'ft'} onPress={() => set({ unit: 'ft' })} />
          </View>
        </View>
        <Row lab="Usual size" k="size" opts={[...SIZES]} />
        <View>
          <Lab>Tight or loose anywhere? Tap to set</Lab>
          <Chips>{AREAS.map((a) => <Chip key={a} label={a} tone={S.areas[a]} small={S.areas[a]} onPress={() => cyc(a)} />)}</Chips>
        </View>
        <View>
          <Lab>Preferred fit</Lab>
          <View style={st.seg}>
            {(['Slim', 'Regular', 'Relaxed'] as const).map((f, k) => (
              <Pressable key={f} accessibilityRole="button" accessibilityState={{ selected: S.fit === f }} onPress={() => set({ fit: f })}
                style={[st.segB, k > 0 && { borderLeftWidth: 1, borderLeftColor: C.line }, S.fit === f && { backgroundColor: C.navy }]}>
                <Text style={[st.segT, S.fit === f && { color: C.white }]}>{f}</Text>
              </Pressable>
            ))}
          </View>
        </View>
      </>}
      foot={<Btn onPress={() => go('feel')}>Continue</Btn>}
    />
  );
}

export function Feel() {
  const { S, set, go } = useApp();
  const tog = (k: 'feel' | 'never', v: string) => set((s) => {
    let a = s[k].includes(v) ? s[k].filter((x) => x !== v) : [...s[k], v];
    if (k === 'feel' && a.length > 2) a = a.slice(-2);
    return { [k]: a } as Partial<State>;
  });
  // The try-on on you needs a look and a sign-in; send the shopper to whichever is missing.
  const next = () => {
    if (DEMO) return go('dress');
    if (!ready(S.slots)) { set({ toast: 'Pick a top and a bottom first.' }); return go('stores'); }
    if (!S.auth) return go('save');
    if (!S.photo || S.photoUp !== 'ok') { set({ toast: 'Add your photo first.' }); return go('photo'); }
    go('dress');
  };
  return (
    <Panel
      right={<Lnk onPress={next} style={{ minHeight: 36 }}>Skip</Lnk>}
      body={<>
        <T1>How do you want to look?</T1>
        <Chips center>{FEEL.map((f) => <Chip key={f} label={f} on={S.feel.includes(f)} onPress={() => tog('feel', f)} />)}</Chips>
        <TextInput style={st.tin} value={S.feelTxt} onChangeText={(t) => set({ feelTxt: t })} placeholder="Or in your own words" placeholderTextColor={C.mute} maxLength={200} />
        <View>
          <Lab>Never show me</Lab>
          <Chips>{NEVER.map((f) => <Chip key={f} label={f} on={S.never.includes(f)} onPress={() => tog('never', f)} />)}</Chips>
        </View>
      </>}
      foot={<Btn onPress={next}>Continue</Btn>}
    />
  );
}

const st = StyleSheet.create({
  hrow: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between' },
  hval: { fontFamily: F.semibold, fontSize: 20, color: C.ink },
  tones: { flexDirection: 'row', gap: 4 },
  tone: { flex: 1, height: 28, borderRadius: 5, borderWidth: 2, borderColor: 'transparent' },
  toneOn: { borderColor: C.navy },
  seg: { flexDirection: 'row', borderRadius: 999, overflow: 'hidden', borderWidth: 1, borderColor: C.line, backgroundColor: '#fff' },
  segB: { flex: 1, minHeight: 40, alignItems: 'center', justifyContent: 'center' },
  segT: { fontFamily: F.medium, fontSize: 14, color: C.ink },
  tin: { height: 44, borderRadius: 12, borderWidth: 1, borderColor: C.line, backgroundColor: '#fff', paddingHorizontal: 14, fontFamily: F.regular, fontSize: 15, color: C.ink },
});
