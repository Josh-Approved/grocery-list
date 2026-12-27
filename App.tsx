/**
 * App root.
 *
 * Two top-level tabs (Lists | Kits) inside a stack that also holds ListDetail,
 * KitDetail, Settings, Share, and Acknowledgements. State lives in Zustand
 * stores over SQLite; the stores hydrate on mount and persist in the background.
 *
 * The shell (<AppShell/>) owns the chrome — gesture root, safe area, error
 * boundary, themed NavigationContainer, status bar, and the cold-start splash.
 * App.tsx owns the readiness gate, the screen list, and this app's startup
 * effects (hydrate, live sync, background-durability flush, share-link pairing).
 */

import React, { useEffect, useRef } from 'react';
import { Alert, useColorScheme, AppState } from 'react-native';
import * as SplashScreen from 'expo-splash-screen';
import { createNavigationContainerRef } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { ListChecks, Boxes } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  useAppFonts,
  lightColors,
  darkColors,
  typography,
  hairline,
} from './src/theme';
import { AppShell } from './src/shell/AppShell';
import { tabBarSidePadding } from './src/navigation/tabBarSidePadding';
import { useListsStore } from './src/store/lists';
import { useKitsStore } from './src/store/kits';
import { loadKitAdds } from './src/store/kitAdds';
import { useAccountStore } from './src/store/account';
import ListsHomeScreen from './src/screens/ListsHomeScreen';
import ListDetailScreen from './src/screens/ListDetailScreen';
import KitsHomeScreen from './src/screens/KitsHomeScreen';
import KitDetailScreen from './src/screens/KitDetailScreen';
import ReorderAislesScreen from './src/screens/ReorderAislesScreen';
import SettingsScreen from './src/screens/SettingsScreen';
import ShareScreen from './src/screens/ShareScreen';
import JoinListScreen from './src/screens/JoinListScreen';
import WhatsNewScreen from './src/screens/WhatsNewScreen';
import { showWhatsNew } from './src/navigation/whatsNew';
import Credits from './src/components/Credits';
import { startSyncEngine, stopSyncEngine, flushSyncEngine } from './src/sync';
import { drainPendingSiriItems, startSiriListSync } from './src/siri';
import { useShareLinkIntake } from './src/sync/shareIntake';
import { askAbout, inviteTarget } from './src/navigation/invites';
import { t } from './src/i18n';
import type { WhatsNew } from './src/store/whatsNew';
import { IOS_APP_STORE_ID, ANDROID_PACKAGE } from './src/lib/links';
import { QA_MODE } from './src/qa/qaMode';

// Hold the native launch screen until the JS splash takes over (no icon blink).
// Skipped under QA_MODE so the e2e screenshot harness sees deterministic frames.
if (!QA_MODE) {
  SplashScreen.preventAutoHideAsync().catch(() => {});
}

export type RootStackParamList = {
  Tabs: undefined;
  ListDetail: { listId: string };
  KitDetail: { kitId: string };
  ReorderAisles: { listId: string };
  Settings: undefined;
  Share: { listId: string };
  JoinList: { secret: string };
  WhatsNew: { kind: WhatsNew };
  /** The Kits screen showing one list's kits, from that list's sharing. */
  ListKits: { listId: string };
  Acknowledgements: undefined;
};

/** The two top-level tabs. Lists and Kits sit side by side so a kit is always
 *  one tap away — you build kits here and select them while adding to a list. */
export type TabParamList = {
  ListsTab: undefined;
  KitsTab: { listId?: string } | undefined;
};

const Stack = createNativeStackNavigator<RootStackParamList>();
const Tab = createBottomTabNavigator<TabParamList>();
const navigationRef = createNavigationContainerRef<RootStackParamList>();

/** How long the splash still covers the screen once the app is ready. */
const SPLASH_MS = QA_MODE ? 0 : 1100;

/** Store identity for the canonical review prompt. The shell owns the trigger
 *  (session count, 3/15/30 schedule, 3-per-install cap) — this app carries no
 *  trigger code. Module scope so the object identity is stable across renders. */
const REVIEW = {
  appName: 'Grocery List',
  iosAppStoreId: IOS_APP_STORE_ID,
  androidPackageName: ANDROID_PACKAGE,
};

/** Bottom tab bar — Lists | Kits. Design-system styling: ink for the active
 *  tab, muted ink for inactive (same icon, never two), a hairline top edge,
 *  Plex Sans label. */
function MainTabs() {
  const c = useColorScheme() === 'dark' ? darkColors : lightColors;
  const insets = useSafeAreaInsets();
  return (
    <Tab.Navigator
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: c.fg,
        tabBarInactiveTintColor: c.fgMuted,
        tabBarStyle: {
          backgroundColor: c.bg,
          borderTopColor: c.hairline,
          borderTopWidth: hairline,
          ...tabBarSidePadding(insets),
        },
        tabBarLabelStyle: { fontFamily: typography.body, fontSize: 12 },
      }}
    >
      <Tab.Screen
        name="ListsTab"
        component={ListsHomeScreen}
        options={{
          tabBarLabel: t('tabs.lists'),
          tabBarAccessibilityLabel: t('tabs.lists'),
          tabBarIcon: ({ color, size }) => (
            <ListChecks size={size} color={color} strokeWidth={1.5} />
          ),
        }}
      />
      <Tab.Screen
        name="KitsTab"
        component={KitsHomeScreen}
        options={{
          tabBarLabel: t('tabs.kits'),
          tabBarAccessibilityLabel: t('tabs.kits'),
          tabBarIcon: ({ color, size }) => (
            <Boxes size={size} color={color} strokeWidth={1.5} />
          ),
        }}
      />
    </Tab.Navigator>
  );
}

export default function App() {
  const [fontsLoaded] = useAppFonts();
  const hydrated = useListsStore((s) => s.hydrated);
  const hydrate = useListsStore((s) => s.hydrate);
  const accountHydrated = useAccountStore((s) => s.hydrated);
  const hydrateAccount = useAccountStore((s) => s.hydrate);
  const kitsHydrated = useKitsStore((s) => s.hydrated);
  const hydrateKits = useKitsStore((s) => s.hydrate);

  useEffect(() => {
    hydrate();
    hydrateAccount();
    hydrateKits();
    void loadKitAdds();
  }, [hydrate, hydrateAccount, hydrateKits]);

  // Sync engine: start once lists AND kits have been read, since it sends and
  // merges both. Stop on teardown.
  const canSync = hydrated && kitsHydrated;
  useEffect(() => {
    if (!canSync) return;
    startSyncEngine();
    return () => stopSyncEngine();
  }, [canSync]);

  // Siri (iOS only; no-op elsewhere): once the store is ready, pull in any
  // items dictated to Siri while we were closed, and keep Siri's view of the
  // lists mirrored so "add milk to <list>" can resolve the right list.
  useEffect(() => {
    if (!hydrated) return;
    void drainPendingSiriItems();
    return startSiriListSync();
  }, [hydrated]);

  // On the way to the background, durably flush local state and push the latest
  // copy to peers immediately. Without this, a check made just before switching
  // apps can be lost (fire-and-forget save not yet landed) or never published
  // (the 700ms publish debounce is suspended mid-wait). Fires on 'inactive'
  // (the transition) so it runs before iOS suspends the app.
  useEffect(() => {
    if (!hydrated) return;
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'inactive' || next === 'background') {
        flushSyncEngine();
        useListsStore.getState().flushPending();
        useKitsStore.getState().flushPending();
      }
      // Coming back to the foreground: drain anything added via Siri while away.
      if (next === 'active') {
        void drainPendingSiriItems();
      }
    });
    return () => sub.remove();
  }, [hydrated]);

  // Content is ready once fonts AND every store has hydrated (so a populated
  // database doesn't flash an empty "no lists yet" state on launch).
  const ready = fontsLoaded && hydrated && accountHydrated && kitsHydrated;

  // A tapped or scanned share link: open the list if this phone is on it, else
  // ask. The intake holds a link that launched the app until the stores have
  // read the disk; joining earlier lost the list on a cold start (customer
  // report 2026-10-24: "the QR code opens the app but doesn't give the shared
  // list"). The question also waits for the splash to be gone.
  const readyAt = useRef<number | null>(null);
  if (ready && readyAt.current === null) readyAt.current = Date.now();
  useShareLinkIntake({
    ready,
    join: (secret) => inviteTarget(secret, useListsStore.getState().lists),
    open: (target) => {
      if (!navigationRef.isReady()) return false;
      const secret = askAbout(target);
      if (secret === null) {
        navigationRef.navigate('ListDetail', { listId: target });
        return true;
      }
      if (Date.now() - (readyAt.current ?? Infinity) < SPLASH_MS) return false;
      navigationRef.navigate('JoinList', { secret });
      return true;
    },
    onBadLink: () =>
      Alert.alert(t('share.badLinkTitle'), t('share.badLinkBody'), [{ text: t('common.close') }]),
  });

  // The one-time card about what an update changed, after the splash.
  useEffect(() => {
    if (!ready) return;
    const id = setTimeout(() => void showWhatsNew(navigationRef), SPLASH_MS);
    return () => clearTimeout(id);
  }, [ready]);

  return (
    <AppShell ready={ready} navigationRef={navigationRef} review={REVIEW}>
      <Stack.Navigator
        initialRouteName="Tabs"
        screenOptions={{ headerShown: false, animation: QA_MODE ? 'none' : undefined }}
      >
        <Stack.Screen name="Tabs" component={MainTabs} />
        <Stack.Screen name="ListDetail" component={ListDetailScreen} />
        <Stack.Screen name="KitDetail" component={KitDetailScreen} />
        <Stack.Screen name="ListKits" component={KitsHomeScreen} />
        <Stack.Screen
          name="ReorderAisles"
          component={ReorderAislesScreen}
          options={{ presentation: 'modal' }}
        />
        <Stack.Screen name="Settings" component={SettingsScreen} />
        <Stack.Screen
          name="Share"
          component={ShareScreen}
          options={{ presentation: 'modal' }}
        />
        <Stack.Screen
          name="JoinList"
          component={JoinListScreen}
          options={{ presentation: 'transparentModal', animation: QA_MODE ? 'none' : 'fade' }}
        />
        <Stack.Screen
          name="WhatsNew"
          component={WhatsNewScreen}
          options={{ presentation: 'transparentModal', animation: QA_MODE ? 'none' : 'fade' }}
        />
        <Stack.Screen name="Acknowledgements">
          {(props) => <Credits onBack={() => props.navigation.goBack()} />}
        </Stack.Screen>
      </Stack.Navigator>
    </AppShell>
  );
}
