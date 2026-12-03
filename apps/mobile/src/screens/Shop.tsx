// Step 5: go shopping. Open a store from here, share a piece back to Blift, watch the slots fill.
import * as Clipboard from 'expo-clipboard';
import * as ImagePicker from 'expo-image-picker';
import { useState } from 'react';
import { Image, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { STORE_LOGO } from '../brand';
import { DEMO, openStore } from '../api';
import { GarmentIcon } from '../garments';
import { Panel } from '../Panel';
import { imageDataUrl } from '../preview';
import { addFromShare, addItem, FEEDS, feedItem, place } from '../shop';
import { LIVE_STORES, OCCASIONS, STORES } from '../steps';
import { listJoin, piecesGot, ready, useApp, type SlotName } from '../state';
import { C, F, T } from '../theme';
import { Btn, Chip, Chips, Lab, Lnk, T1 } from '../ui';

type Piece = SlotName | 'Dress';

/** A shared link the store wouldn't let us read: keep it for Buy, take the photo from a screenshot. */
function PendingLink() {
  const { S, set } = useApp();
  const [piece, setPiece] = useState<Piece | null>(null);
  const p = S.pendingLink;
  if (!p) return null;
  const add = async () => {
    const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], allowsEditing: true, quality: 1 });
    if (r.canceled || !r.assets[0] || !piece) return;
    const image = await imageDataUrl(r.assets[0].uri);
    addItem({ store: p.store, url: p.url, title: `${piece} from ${p.storeName}`, image, price: null, slot: piece }, S, set);
    setPiece(null);
  };
  return (
    <View style={st.pending}>
      <Text style={st.pendTitle}>{`Item from ${p.storeName}`}</Text>
      <Text style={st.pendText}>{p.storeName} didn't let us read this product's photo. Take a screenshot of it in the store's app, then add it here. Buy will still open this exact product.</Text>
      <Lab style={{ marginBottom: 6, marginTop: 4 }}>Which piece is it?</Lab>
      <Chips>{(['Top', 'Bottom', 'Layer', 'Shoes', 'Dress'] as const).map((k) => <Chip key={k} label={k} on={piece === k} onPress={() => setPiece(k)} />)}</Chips>
      <Btn style={{ marginTop: 10 }} disabled={!piece} onPress={() => void add()}>Add a screenshot</Btn>
      <Lnk onPress={() => set({ pendingLink: null })}>Cancel</Lnk>
    </View>
  );
}

export function Shop() {
  const { S, set, go, later } = useApp();
  const chosen = S.stores.length ? S.stores : [...LIVE_STORES];
  const live = STORES.filter((s) => s.live && chosen.includes(s.name));
  const got = piecesGot(S.slots);
  const feed = FEEDS[S.shopFor];

  const simulate = () => {
    if (!S.collect) { set({ toast: 'Collecting is paused. Resume to collect.' }); return; }
    const step = (pos: number) => {
      const f = feed[pos];
      if (!f) return;
      if ('skip' in f) set({ feedPos: pos + 1, toast: 'Skipped a store logo. Only product photos are collected.' });
      else set((s) => ({ feedPos: pos + 1, slots: place(s.slots, feedItem(f)), toast: `Added to ${f.slot}: ${f.title}` }));
      if (pos + 1 < feed.length) later(() => step(pos + 1), 1100); else later(() => set({ toast: '' }), 1600);
    };
    step(S.feedPos);
  };

  const paste = async () => {
    const text = await Clipboard.getStringAsync();
    await addFromShare(text, S, set);
  };

  const slot = (n: SlotName) => {
    const it = S.slots[n] ?? (n === 'Bottom' && S.slots.Top?.onePiece ? S.slots.Top : undefined);
    if (!it) {
      return (
        <View key={n} style={st.slot}>
          <Text style={st.slotName}>{n}</Text>
          <Text style={st.slotHint}>{n === 'Layer' || n === 'Shoes' ? 'optional' : 'share one from a store'}</Text>
        </View>
      );
    }
    return (
      <View key={n} style={[st.slot, st.full]}>
        {it.image ? <Image source={{ uri: it.image }} style={st.thumb} resizeMode="contain" /> : it.icon ? <GarmentIcon k={it.icon.k} c={it.icon.c} /> : null}
        <Text style={st.src} numberOfLines={2}>{`${it.storeName} · ${it.title}`}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel={`Remove ${n}`} style={st.x}
          onPress={() => set((s) => { const next = { ...s.slots }; if (n === 'Bottom' && next.Top?.onePiece) delete next.Top; delete next[n]; return { slots: next }; })}>
          <Text style={st.xText}>×</Text>
        </Pressable>
      </View>
    );
  };

  return (
    <Panel
      body={<>
        <T1>Go shopping</T1>
        <View style={[st.live, !S.collect && { opacity: 0.9 }]}>
          <View style={[st.dot, !S.collect && { backgroundColor: C.taupe }]} />
          <Text style={st.liveText}>{S.collect ? `Collecting from ${listJoin(live.map((s) => s.name))}` : 'Collecting is paused'}</Text>
          <Lnk onPress={() => set({ collect: !S.collect })} style={{ minHeight: 28 }}>{S.collect ? 'Pause' : 'Resume'}</Lnk>
        </View>
        <View style={st.stores}>
          {live.map((s) => (
            <Pressable key={s.id} accessibilityRole="button" accessibilityLabel={`Open ${s.name}`} style={st.storeBtn}
              onPress={() => void openStore({ store: s.id }, 'store_button', S.auth).catch((e: Error) => set({ toast: e.message }))}>
              <Image source={STORE_LOGO[s.id]} style={{ width: '80%', height: 20 }} resizeMode="contain" />
            </Pressable>
          ))}
        </View>
        <View style={st.unlock}>
          <Text style={st.unlockText}><Text style={{ fontFamily: F.bold }}>Pick your first look</Text>{` · ${got} of 2 pieces`}</Text>
          <View style={st.ub}><View style={[st.ubFill, { width: `${got * 50}%` }]} /></View>
        </View>
        <View>
          <Lab>Dressing for</Lab>
          <Chips>{OCCASIONS.map((o) => <Chip key={o} label={o} on={S.occasion === o} onPress={() => set({ occasion: o })} />)}</Chips>
          <TextInput style={[st.tin, { marginTop: 6 }]} value={S.occTxt} onChangeText={(t) => set({ occTxt: t })} placeholder="Or describe it" placeholderTextColor={C.mute} />
        </View>
        <PendingLink />
        <View style={st.slots}>{(['Top', 'Bottom', 'Layer', 'Shoes'] as const).map(slot)}</View>
      </>}
      foot={<>
        <Btn disabled={!ready(S.slots)} onPress={() => go('mdress')}>{ready(S.slots) ? 'See it on a model' : 'Add a top and a bottom'}</Btn>
        {DEMO
          ? (S.feedPos < feed.length ? <Lnk onPress={simulate}>Simulate browsing (prototype)</Lnk> : null)
          : <Lnk onPress={() => void paste()}>Paste a product link</Lnk>}
      </>}
    />
  );
}

const st = StyleSheet.create({
  pending: { backgroundColor: '#fff', borderWidth: 1, borderColor: C.gold, borderRadius: 20, padding: 14, gap: 4 },
  pendTitle: { fontFamily: F.semibold, fontSize: 15, color: C.ink },
  pendText: { fontFamily: F.regular, fontSize: 13, lineHeight: 19, color: C.mute },
  live: { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: '#fff', borderWidth: 1, borderColor: C.pline, borderRadius: 12, paddingVertical: 4, paddingHorizontal: 10 },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: C.good },
  liveText: { flex: 1, fontFamily: F.regular, fontSize: 13, color: C.ink },
  stores: { flexDirection: 'row', gap: 6, marginTop: -6 },
  storeBtn: { flex: 1, height: 38, borderWidth: 1, borderColor: C.pline, borderRadius: 6, backgroundColor: '#fff', alignItems: 'center', justifyContent: 'center' },
  unlock: { backgroundColor: '#fff', borderWidth: 1, borderColor: C.pline, borderRadius: 12, paddingVertical: 9, paddingHorizontal: 11 },
  unlockText: { fontFamily: F.regular, fontSize: 13, color: C.ink },
  ub: { height: 5, borderRadius: 3, backgroundColor: C.soft, marginTop: 6, overflow: 'hidden' },
  ubFill: { height: '100%', backgroundColor: C.gold },
  tin: { height: 44, borderRadius: 12, borderWidth: 1, borderColor: C.line, backgroundColor: '#fff', paddingHorizontal: 14, fontFamily: F.regular, fontSize: 15, color: C.ink },
  slots: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  slot: { width: '48.5%', height: 118, borderWidth: 1.5, borderStyle: 'dashed', borderColor: C.taupe, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  slotName: { ...T.priv, fontSize: 12, color: C.mute },
  slotHint: { fontFamily: F.regular, fontSize: 11, color: C.mute },
  full: { borderStyle: 'solid', borderWidth: 1, borderColor: C.pline, backgroundColor: '#fff', justifyContent: 'flex-start', paddingTop: 6 },
  thumb: { width: 64, height: 64, borderRadius: 6 },
  src: { fontFamily: F.regular, fontSize: 11, lineHeight: 14, color: C.mute, paddingHorizontal: 6, textAlign: 'center' },
  x: { position: 'absolute', right: 4, top: 4, width: 26, height: 26, borderRadius: 13, backgroundColor: C.soft, alignItems: 'center', justifyContent: 'center' },
  xText: { fontFamily: F.bold, fontSize: 13, color: C.ink },
});
