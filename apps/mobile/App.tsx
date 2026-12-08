import { Geist_400Regular, Geist_500Medium, Geist_600SemiBold, Geist_700Bold, useFonts } from '@expo-google-fonts/geist';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useRef, type ReactNode } from 'react';
import { AppState, Platform, View } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { addFromShare, refreshTray } from './src/shop';
import { Dressing } from './src/screens/Dressing';
import { Photo } from './src/screens/Photo';
import { Feel, Fit, Read } from './src/screens/Profile';
import { Model, Result, Save } from './src/screens/Results';
import { Shop } from './src/screens/Shop';
import { Style } from './src/screens/Style';
import { Stores, Us } from './src/screens/UsStores';
import { Welcome } from './src/screens/Welcome';
import { StateProvider, useApp } from './src/state';
import { C } from './src/theme';

function Screen() {
  const { step } = useApp();
  return <><StatusBar style={step === 'welcome' ? 'light' : 'dark'} /><Body /></>;
}

function Body() {
  const { step } = useApp();
  switch (step) {
    case 'welcome': return <Welcome />;
    case 'style': return <Style />;
    case 'us': return <Us />;
    case 'stores': return <Stores />;
    case 'shop': return <Shop />;
    case 'mdress': return <Dressing key="m" onModel />;
    case 'model': return <Model />;
    case 'save': return <Save />;
    case 'photo': return <Photo />;
    case 'read': return <Read />;
    case 'fit': return <Fit />;
    case 'feel': return <Feel />;
    case 'dress': return <Dressing key="d" onModel={false} />;
    case 'result': return <Result />;
  }
}

/** Products shared into Blift from a store's app land in the slots (native builds only). */
function ShareIntake() {
  // Loaded lazily: the native module does not exist on web.
  const { useShareIntentContext } = require('expo-share-intent') as typeof import('expo-share-intent');
  const { hasShareIntent, shareIntent, resetShareIntent } = useShareIntentContext();
  const { get, set, go, step } = useApp();
  const last = useRef('');
  useEffect(() => {
    if (!hasShareIntent) return;
    const text = shareIntent.webUrl ?? shareIntent.text ?? '';
    resetShareIntent();
    if (!text || text === last.current) return;
    last.current = text;
    if (['welcome', 'style', 'us', 'stores'].includes(step)) go('shop');
    // Android: save and go straight back to the store's app (the share sheet's "two taps").
    void addFromShare(text, { get, set }, { leave: Platform.OS === 'android' });
  }, [hasShareIntent, shareIntent, resetShareIntent, get, set, go, step]);
  return null;
}

/** Loads the saved tray on launch and each time Blift comes back to the front. */
function TraySync() {
  const { get, set } = useApp();
  useEffect(() => {
    void refreshTray({ get, set });
    const sub = AppState.addEventListener('change', (s) => { if (s === 'active') void refreshTray({ get, set }); });
    return () => sub.remove();
  }, [get, set]);
  return null;
}

function ShareProvider({ children }: { children: ReactNode }) {
  if (Platform.OS === 'web') return <>{children}</>;
  const { ShareIntentProvider } = require('expo-share-intent') as typeof import('expo-share-intent');
  return <ShareIntentProvider>{children}</ShareIntentProvider>;
}

export default function App() {
  const [loaded] = useFonts({ Geist_400Regular, Geist_500Medium, Geist_600SemiBold, Geist_700Bold });
  if (!loaded) return <View style={{ flex: 1, backgroundColor: C.navy }} />;
  return (
    <SafeAreaProvider>
      <ShareProvider>
        <StateProvider>
          <Screen />
          <TraySync />
          {Platform.OS !== 'web' && <ShareIntake />}
        </StateProvider>
      </ShareProvider>
    </SafeAreaProvider>
  );
}
