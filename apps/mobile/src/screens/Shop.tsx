// Step 5: go shopping. Open a store from here, share a piece back to Blift, watch the slots fill.
import * as Clipboard from 'expo-clipboard';
import * as ImagePicker from 'expo-image-picker';
import { useEffect, useState } from 'react';
import { Image, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { STORE_LOGO } from '../brand';
import { DEMO, openStore, type Clip } from '../api';
import { GarmentIcon } from '../garments';
import { Panel } from '../Panel';
import { imageDataUrl } from '../preview';
import { addFromShare, addScreenshot, clipName, FEEDS, feedItem, pickClip, place, removeClip, STORE_NAME, takeOut, trayPhoto } from '../shop';
import { LIVE_STORES, OCCASIONS, STORES } from '../steps';
import { listJoin, piecesGot, ready, useApp, type SlotName } from '../state';
import { C, F, T } from '../theme';
import { Btn, Chip, Chips, Lab, Lnk, T1 } from '../ui';

type Piece = SlotName | 'Dress';

/** A clip whose photo the store wouldn't let us read: the shopper adds a screenshot. Buy still opens the exact product. */
function FixClip() {
  const { S, get, set } = useApp();
  const [piece, setPiece] = useState<Piece | null>(null);
  const [busy, setBusy] = useState(false);
  const c = S.tray.find((x) => x.id === S.fixClip);
  if (!c) return null;
  const add = async () => {
    const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], allowsEditing: true, quality: 1 });
    if (r.canceled || !r.assets[0] || !piece) return;
    setBusy(true);
    try {
      await addScreenshot({ get, set }, c, await imageDataUrl(r.assets[0].uri), piece);
      setPiece(null);
    } catch (e) {
      set({ toast: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };
  const name = STORE_NAME[c.store];
  return (
    <View style={st.pending}>
      <Text style={st.pendTitle} numberOfLines={2}>{clipName(c)}</Text>
      <Text style={st.pendText}>{name} didn't let us read this product's photo. Take a screenshot of it in the store's app, then add it here. Buy will still open this exact product.</Text>
      <Lab style={{ marginBottom: 6, marginTop: 4 }}>Which piece is it?</Lab>
      <Chips>{(['Top', 'Bottom', 'Layer', 'Shoes', 'Dress'] as const).map((k) => <Chip key={k} label={k} on={piece === k} onPress={() => setPiece(k)} />)}</Chips>
      <Btn style={{ marginTop: 10 }} disabled={!piece || busy} onPress={() => void add()}>Add a screenshot</Btn>
      <Lnk onPress={() => set({ fixClip: null })}>Cancel</Lnk>
    </View>
  );
}

function TrayCard({ c }: { c: Clip }) {
  const { get, set } = useApp();
  const [photo, setPhoto] = useState<string | null>(null);
  useEffect(() => { let on = true; void trayPhoto(c).then((p) => { if (on) setPhoto(p); }); return () => { on = false; }; }, [c]);
  const note = c.pinned ? 'In your look' : c.status === 'failed' ? 'Add a screenshot' : c.status === 'pending' ? 'Reading…' : STORE_NAME[c.store];
  // The × sits beside the card, not inside it: iOS hides buttons nested in a button from
  // VoiceOver (and from tests), so a nested × couldn't be reached.
  return (
    <View>
      <Pressable accessibilityRole="button" accessibilityLabel={`${clipName(c)}, ${note}`} accessibilityHint="Uses this piece" style={[st.card, c.pinned && { borderColor: C.gold }]}
        onPress={() => void pickClip({ get, set }, c).catch((e: Error) => set({ toast: e.message }))}>
        <View style={st.cardImg}>{photo ? <Image source={{ uri: photo }} style={{ width: '100%', height: '100%' }} resizeMode="contain" /> : null}</View>
        <Text style={st.cardName} numberOfLines={2}>{clipName(c)}</Text>
        <Text style={[st.cardNote, c.status === 'failed' && { color: C.ink }]} numberOfLines={1}>{note}</Text>
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={`Delete ${clipName(c)}`} style={st.x} hitSlop={6}
        onPress={() => void removeClip({ get, set }, c).catch((e: Error) => set({ toast: e.message }))}>
        <Text style={st.xText}>×</Text>
      </Pressable>
    </View>
  );
}

/** Everything shared into Blift. Each clip is kept 3 days after it was last used; pieces in the look stay. */
function Tray() {
  const { S } = useApp();
  if (DEMO || !S.tray.length) return null;
  return (
    <View>
      <View style={{ flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between' }}>
        <Lab>{`Your tray · ${S.tray.length}`}</Lab>
        <Text style={st.slotHint}>Cleared 3 days after last use</Text>
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, paddingTop: 6 }}>
        {S.tray.map((c) => <TrayCard key={c.id} c={c} />)}
      </ScrollView>
    </View>
  );
}

export function Shop() {
  const { S, get, set, go, later } = useApp();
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
    await addFromShare(text, { get, set });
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
          onPress={() => takeOut({ get, set }, n)}>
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
        <FixClip />
        <View style={st.slots}>{(['Top', 'Bottom', 'Layer', 'Shoes'] as const).map(slot)}</View>
        <Tray />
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
  card: { width: 104, borderWidth: 1, borderColor: C.pline, borderRadius: 14, backgroundColor: '#fff', padding: 6, gap: 2 },
  cardImg: { width: '100%', height: 72, borderRadius: 8, backgroundColor: C.soft, overflow: 'hidden' },
  cardName: { fontFamily: F.regular, fontSize: 11, lineHeight: 14, color: C.ink },
  cardNote: { fontFamily: F.regular, fontSize: 10, color: C.mute },
  thumb: { width: 64, height: 64, borderRadius: 6 },
  src: { fontFamily: F.regular, fontSize: 11, lineHeight: 14, color: C.mute, paddingHorizontal: 6, textAlign: 'center' },
  x: { position: 'absolute', right: 4, top: 4, width: 26, height: 26, borderRadius: 13, backgroundColor: C.soft, alignItems: 'center', justifyContent: 'center' },
  xText: { fontFamily: F.bold, fontSize: 13, color: C.ink },
});
