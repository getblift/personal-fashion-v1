// Step 7 (the look on a model), step 8 (save: sign in) and step 14 (the look on you).
import * as Google from 'expo-auth-session/providers/google';
import * as WebBrowser from 'expo-web-browser';
import { useEffect, useState } from 'react';
import { Image, Pressable, StyleSheet, Text, TextInput, View, type ImageSourcePropType } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { IMG } from '../brand';
import { DEMO, openStore, saveLook } from '../api';
import { Panel } from '../Panel';
import { FRAMEW } from '../steps';
import { depth, hFmt, useApp, type Item } from '../state';
import { C, F, T } from '../theme';
import { Btn, Btn2, Lnk, T1, T2 } from '../ui';

WebBrowser.maybeCompleteAuthSession();

function Res({ source, tag }: { source: ImageSourcePropType; tag: string }) {
  return (
    <View style={st.res}>
      <Image source={source} style={st.resImg} resizeMode="cover" accessibilityLabel={tag} />
      <View style={st.tag}><Text style={st.tagText}>{tag}</Text></View>
    </View>
  );
}

export function Model() {
  const { S, go } = useApp();
  const src = S.model ? { uri: S.model.image } : IMG[S.shopFor === 'women' ? 'mod_w' : 'mod_m'];
  return (
    <Panel fill
      body={<>
        <Res source={src} tag={`Model · ${S.occasion}`} />
        <T1 style={{ marginTop: 4 }}>Now see it on you</T1>
        <T2 style={{ marginTop: -6 }}>Save this look and add one photo. We'll put it on you.</T2>
      </>}
      foot={<><Btn onPress={() => go('save')}>Save and try it on me</Btn><Lnk onPress={() => go('shop')}>Pick something else</Lnk></>}
    />
  );
}

const G_MARK = (
  <Svg width={20} height={20} viewBox="0 0 48 48">
    <Path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
    <Path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
    <Path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
    <Path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
  </Svg>
);

const GOOGLE = {
  iosClientId: process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID,
  androidClientId: process.env.EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID,
  webClientId: process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID,
};
const googleReady = Boolean(GOOGLE.iosClientId || GOOGLE.androidClientId || GOOGLE.webClientId);

function GoogleButton({ onToken }: { onToken: (t: string) => void }) {
  const [request, response, prompt] = Google.useAuthRequest({ ...GOOGLE, scopes: ['openid', 'email'] });
  useEffect(() => {
    if (response?.type === 'success' && response.authentication?.accessToken) onToken(response.authentication.accessToken);
  }, [response, onToken]);
  return <GButton disabled={!request} onPress={() => void prompt()} />;
}

function GButton({ onPress, disabled }: { onPress: () => void; disabled?: boolean }) {
  return (
    <Pressable accessibilityRole="button" disabled={disabled} onPress={onPress} style={[st.gsi, disabled && { opacity: 0.5 }]}>
      {G_MARK}<Text style={st.gsiText}>Continue with Google</Text>
    </Pressable>
  );
}

export function Save() {
  const { S, set, go } = useApp();
  const [codeOpen, setCodeOpen] = useState(false);
  const [code, setCode] = useState('');
  const items = (['Top', 'Layer', 'Bottom', 'Shoes'] as const).map((n) => S.slots[n]).filter(Boolean).map((i) => i!.title);
  const src = S.model ? { uri: S.model.image } : IMG[S.shopFor === 'women' ? 'mod_w' : 'mod_m'];
  const signedIn = (auth: { token?: string; code?: string }) => { set({ auth }); go('photo'); };
  return (
    <Panel fill
      body={<>
        <T1>Save your look</T1>
        <Res source={src} tag="Your first look" />
        <Text style={[T.priv, { marginTop: -4 }]}>{items.join(' · ')}</Text>
        <T2 style={{ marginTop: 0 }}>Sign in to keep it and see it on your own photo. 10 free try-ons a day.</T2>
      </>}
      foot={<>
        {DEMO ? <GButton onPress={() => go('photo')} /> : googleReady ? <GoogleButton onToken={(token) => signedIn({ token })} /> : <GButton onPress={() => setCodeOpen(true)} />}
        {codeOpen ? (
          <View style={{ flexDirection: 'row', gap: 8, marginTop: 8 }}>
            <TextInput style={[st.tin, { flex: 1 }]} value={code} onChangeText={setCode} placeholder="Access code" placeholderTextColor={C.mute} autoCapitalize="none" secureTextEntry />
            <Btn style={{ width: 96 }} disabled={!code} onPress={() => signedIn({ code })}>Go</Btn>
          </View>
        ) : <Lnk onPress={() => setCodeOpen(true)}>I have an access code</Lnk>}
      </>}
    />
  );
}

export function Result() {
  const { S, set, go } = useApp();
  const [shopping, setShopping] = useState(false);
  const r = S.result;
  const sl = S.slots;
  const items = r?.items ?? (['Top', 'Bottom', 'Layer', 'Shoes'] as const).map((n) => sl[n]).filter((x): x is Item => Boolean(x));
  const u = `${depth(S.tone).toLowerCase()} skin${S.contrast ? ` with ${S.contrast.toLowerCase()} contrast` : ''}${S.under === 'Not sure' ? '' : ` and a ${S.under.toLowerCase()} undertone`}`;
  const fr = FRAMEW[S.frame] ?? 'your frame';
  const src = r ? { uri: r.image } : IMG[S.shopFor === 'women' ? 'dset' : 'lav'];

  // Live results carry the stylist's own words; the prototype keeps v11's sample copy.
  const howTo = r?.styling || (S.shopFor === 'women'
    ? 'Wear the denim jacket open over the tee, and let the jeans sit just above the boots.'
    : 'Leave the shirt untucked or half-tucked, roll the sleeves twice and keep the watch visible. White sneakers keep it smart casual.');
  const why: string[] = r
    ? r.advice.map((a) => `${items[a.item]?.title ?? 'This piece'}: ${a.verdict}`)
    : [
      sl.Top && `${sl.Top.title}: a soft, light shade keeps ${u} looking bright.`,
      sl.Bottom && `${sl.Bottom.title}: the cut suits ${fr} in a ${S.fit.toLowerCase()} fit at ${hFmt(S)}.`,
      sl.Layer && `${sl.Layer.title}: an easy layer that frames the top.`,
      sl.Shoes && `${sl.Shoes.title}: keeps the look light for ${S.occasion.toLowerCase()}.`,
    ].filter((x): x is string => Boolean(x));
  if (S.never.length) why.push(`Nothing you marked never: ${S.never.join(', ').toLowerCase()}.`);

  const buy = (it: Item) => {
    if (!it.url) { set({ toast: 'Prototype item: share a real product to buy it.' }); return; }
    void openStore({ url: it.url }, 'buy', S.auth).catch((e: Error) => set({ toast: e.message }));
  };

  return (
    <Panel
      body={<>
        <Res source={src} tag={`You · ${S.occasion}`} />
        <Text style={T.h4}>How to wear it</Text>
        <Text style={[T.body, { fontSize: 13.5, lineHeight: 20 }]}>{howTo}</Text>
        <Text style={T.h4}>Why it works on you</Text>
        <View style={{ gap: 3 }}>{why.map((w) => <Text key={w} style={st.why}>{`•  ${w}`}</Text>)}</View>
        {shopping && (
          <View style={{ gap: 8 }}>
            <Text style={T.h4}>Shop this look</Text>
            {items.map((it) => (
              <Pressable key={it.id} onPress={() => buy(it)} accessibilityRole="button" style={st.buy}>
                {it.image ? <Image source={{ uri: it.image }} style={st.buyImg} resizeMode="contain" /> : <View style={st.buyImg} />}
                <View style={{ flex: 1 }}>
                  <Text style={st.buyTitle} numberOfLines={1}>{it.title}</Text>
                  <Text style={st.buyStore}>{it.price ? `₹${it.price.toLocaleString('en-IN')} · ` : ''}{it.storeName}</Text>
                </View>
                <Text style={st.buyGo}>Buy</Text>
              </Pressable>
            ))}
            <Text style={[T.priv, { textAlign: 'left' }]}>Blift may earn a commission when you buy through these links. It doesn't change the price.</Text>
          </View>
        )}
      </>}
      foot={<>
        <Btn onPress={() => (items.length === 1 ? buy(items[0]!) : setShopping(true))}>Shop this look</Btn>
        <View style={st.row2}>
          <Btn2 style={{ flex: 1 }} onPress={() => (r ? void saveLook(r.image).then(() => set({ toast: 'Saved to your photos.' }), (e: Error) => set({ toast: e.message })) : set({ toast: 'Prototype: saving needs a live result.' }))}>Save</Btn2>
          <Btn2 style={{ flex: 1 }} onPress={() => go('shop')}>Swap one</Btn2>
        </View>
      </>}
    />
  );
}

const st = StyleSheet.create({
  res: { flex: 1, minHeight: 300, borderRadius: 20, overflow: 'hidden', backgroundColor: '#E9E1D0' },
  resImg: { ...StyleSheet.absoluteFill, width: '100%', height: '100%' },
  tag: { position: 'absolute', left: 10, top: 10, backgroundColor: 'rgba(251,248,241,.92)', borderRadius: 99, paddingHorizontal: 8, paddingVertical: 3 },
  tagText: { fontFamily: F.regular, fontSize: 11.5, color: C.ink },
  gsi: { height: 48, borderRadius: 999, backgroundColor: '#fff', borderWidth: 1, borderColor: '#747775', flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 12 },
  gsiText: { fontFamily: F.medium, fontSize: 15, color: '#1F1F1F' },
  tin: { height: 48, borderRadius: 12, borderWidth: 1, borderColor: C.line, backgroundColor: '#fff', paddingHorizontal: 14, fontFamily: F.regular, fontSize: 15, color: C.ink },
  why: { fontFamily: F.regular, fontSize: 14, lineHeight: 20, color: C.mute },
  row2: { flexDirection: 'row', gap: 8, marginTop: 4 },
  buy: { flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: '#fff', borderWidth: 1, borderColor: C.pline, borderRadius: 14, padding: 8 },
  buyImg: { width: 44, height: 56, borderRadius: 8, backgroundColor: C.soft },
  buyTitle: { fontFamily: F.semibold, fontSize: 14, color: C.ink },
  buyStore: { fontFamily: F.regular, fontSize: 12.5, color: C.mute },
  buyGo: { fontFamily: F.semibold, fontSize: 14, color: C.navy, paddingHorizontal: 8 },
});
