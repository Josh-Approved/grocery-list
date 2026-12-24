/**
 * Every screen still opens after a bad message (issue #21, item 4).
 *
 * Each test sends a message in through the real sync engine and then opens a
 * real screen over whatever the stores hold.
 */

import React from 'react';
import { cleanup, render, screen } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

const METRICS = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};

jest.mock('../transport', () => ({
  DropBoxTransport: class {
    start() {}
    publish() {}
    publishStored() {}
    close() {}
  },
  RELAYS: [],
}));
jest.mock('../../store/db', () => ({
  loadHistory: async () => [],
  recordHistory: async () => {},
  deleteHistory: async () => {},
  putHistory: async () => {},
  loadAllLists: async () => [],
  saveList: async () => {},
  deleteListFromDb: async () => {},
  loadAllKits: async () => [],
  saveKit: async () => {},
  putTombstone: async () => {},
  removeTombstone: async () => {},
  getSyncMeta: async () => null,
  setSyncMeta: async () => {},
  getAppSetting: async () => null,
  setAppSetting: async () => {},
}));
jest.mock('expo-haptics', () => ({
  selectionAsync: () => Promise.resolve(),
  notificationAsync: () => Promise.resolve(),
  NotificationFeedbackType: { Warning: 'warning' },
}));
jest.mock('expo-font', () => ({
  useFonts: () => [true, null],
  isLoaded: () => true,
  loadAsync: () => Promise.resolve(),
}));
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('../../feedback/FeedbackProvider', () => ({ useFeedback: () => ({ open: jest.fn() }) }));
jest.mock('../../lib/tipJar', () => ({
  isStoreKnownUnavailable: () => true,
  useTipJar: () => ({ status: 'unavailable', products: [] }),
}));
// Gestures and animation are native machinery with no part in this.
jest.mock('react-native-reanimated', () => {
  const { View, FlatList } = require('react-native');
  return {
    __esModule: true,
    default: { View, FlatList },
    useAnimatedStyle: (fn: () => unknown) => fn(),
    interpolate: () => 0,
  };
});
jest.mock('../../components/usePullRevealFooter', () => ({
  usePullRevealFooter: () => ({
    pullToReveal: false,
    reveal: { value: 0 },
    gesture: {},
    onScroll: undefined,
    onScrollJS: jest.fn(),
    onScrollViewLayout: jest.fn(),
    onContentSizeChange: jest.fn(),
    footerHeight: 0,
    onFooterLayout: jest.fn(),
  }),
}));
jest.mock('react-native-gesture-handler', () => {
  const { View } = require('react-native');
  return {
    GestureDetector: ({ children }: { children: React.ReactNode }) => <View>{children}</View>,
    GestureHandlerRootView: View,
  };
});

import ListsHomeScreen from '../../screens/ListsHomeScreen';
import ListDetailScreen from '../../screens/ListDetailScreen';
import KitsHomeScreen from '../../screens/KitsHomeScreen';
import KitDetailScreen from '../../screens/KitDetailScreen';
import ReorderAislesScreen from '../../screens/ReorderAislesScreen';
import KitPicker from '../../components/KitPicker';
import { useListsStore } from '../../store/lists';
import { useKitsStore } from '../../store/kits';
import { newSecret, seal } from '../crypto';
import { startSyncEngine, stopSyncEngine, __setTransportFactory } from '../index';
import { makeItem, makeList, type GroceryList } from '../../data/list';
import { makeKit, makeKitItem, type Kit } from '../../data/kit';

const SECRET = newSecret();
let receive: (ciphertext: string) => void;
let restore: () => void;
let list: GroceryList;
let kit: Kit;

/** A message from someone who holds the key. A throw is another test's
 *  business (hostileInput.test.ts); here it must not hide what was let in. */
function fromPartner(payload: unknown): void {
  try {
    receive(seal(SECRET, JSON.stringify(payload)));
  } catch {
    /* see above */
  }
}

beforeEach(() => {
  restore = __setTransportFactory((_channel, onMessage) => {
    receive = onMessage;
    return { start() {}, publish() {}, publishStored() {}, close() {} };
  });
  const ago = Date.now() - 3_600_000;
  list = {
    ...makeList('Weekly shop'),
    nameUpdatedAt: ago,
    createdAt: ago,
    updatedAt: ago,
    items: [{ ...makeItem('Milk', 'en', 'Dairy & eggs'), addedAt: ago, updatedAt: ago, checkedUpdatedAt: ago }],
    shareIdentity: { secret: SECRET, createdAt: ago },
  };
  kit = {
    ...makeKit('Taco night'),
    nameUpdatedAt: ago,
    createdAt: ago,
    updatedAt: ago,
    items: [{ ...makeKitItem('Salsa', 'en', 'Pantry'), updatedAt: ago }],
  };
  useListsStore.setState({ lists: [list], hydrated: true });
  useKitsStore.setState({ kits: [kit], hydrated: true });
  startSyncEngine();
});
afterEach(async () => {
  await cleanup();
  stopSyncEngine();
  restore();
});

/* eslint-disable @typescript-eslint/no-explicit-any */
const navigation = {
  navigate: jest.fn(),
  goBack: jest.fn(),
  replace: jest.fn(),
  setOptions: jest.fn(),
  addListener: jest.fn(() => () => {}),
} as any;
const route = (name: string, params?: object) => ({ key: name, name, params }) as any;
/* eslint-enable @typescript-eslint/no-explicit-any */

async function expectOpens(ui: React.ReactElement, showing: string | RegExp): Promise<void> {
  // React reports the error it hit while drawing; the thrown one is enough.
  const quiet = jest.spyOn(console, 'error').mockImplementation(() => {});
  try {
    await render(<SafeAreaProvider initialMetrics={METRICS}>{ui}</SafeAreaProvider>);
    expect((await screen.findAllByText(showing)).length).toBeGreaterThan(0);
    await cleanup();
  } finally {
    quiet.mockRestore();
  }
}

const everyScreen: [string, () => Promise<void>][] = [
  ['Lists', () => expectOpens(<ListsHomeScreen navigation={navigation} route={route('Lists')} />, 'Weekly shop')],
  [
    'List detail',
    () => expectOpens(<ListDetailScreen navigation={navigation} route={route('ListDetail', { listId: list.id })} />, 'Milk'),
  ],
  [
    'Reorder aisles',
    () =>
      expectOpens(
        <ReorderAislesScreen navigation={navigation} route={route('ReorderAisles', { listId: list.id })} />,
        'Produce'
      ),
  ],
  ['Kits', () => expectOpens(<KitsHomeScreen navigation={navigation} route={route('Kits')} />, 'Taco night')],
  [
    'Kit detail',
    () => expectOpens(<KitDetailScreen navigation={navigation} route={route('KitDetail', { kitId: kit.id })} />, 'Salsa'),
  ],
  ['Kit picker', () => expectOpens(<KitPicker listId={list.id} />, 'Taco night')],
];

const now = () => Date.now();
const theirList = (over: object) => ({ ...list, id: 'theirs', updatedAt: now(), nameUpdatedAt: now(), ...over });
const theirItem = (over: object) => ({ ...makeItem('Eggs', 'en', 'Pantry'), ...over });
const theirKit = (over: object) => ({ _sync: 'kits', kits: [{ ...makeKit('Curry'), items: [makeKitItem('Rice')], ...over }] });

const badMessages: [string, () => unknown][] = [
  ['nothing bad (every screen opens to begin with)', () => theirList({})],
  ['an aisle order of null', () => theirList({ categoryOrder: null })],
  ['an aisle order that is a record', () => theirList({ categoryOrder: { a: 1 } })],
  ['an aisle that is a record', () => theirList({ categoryOrder: ['Produce', { a: 1 }] })],
  ['a list named with a record', () => theirList({ name: { a: 1 } })],
  ['an item whose aisle is a record', () => theirList({ items: [...list.items, theirItem({ category: { a: 1 } })] })],
  ['an item whose note is a record', () => theirList({ items: [...list.items, theirItem({ note: { a: 1 } })] })],
  ['an item whose quantity is a record', () => theirList({ items: [...list.items, theirItem({ quantity: { a: 1 } })] })],
  ['a kit named with a record', () => theirKit({ name: { a: 1 } })],
  ['a kit with no name', () => theirKit({ name: undefined })],
  ['a kit whose items are text', () => theirKit({ items: 'Rice' })],
  ['a kit item named with a record', () => theirKit({ items: [{ ...makeKitItem('Rice'), name: { a: 1 } }] })],
  [
    'an ingredient named with a record, in a kit already here',
    () => ({
      _sync: 'kits',
      kits: [{ ...kit, updatedAt: now(), items: [...kit.items, { ...makeKitItem('Rice'), name: { a: 1 } }] }],
    }),
  ],
  [
    'an ingredient whose aisle is a record, in a kit already here',
    () => ({
      _sync: 'kits',
      kits: [{ ...kit, updatedAt: now(), items: [...kit.items, { ...makeKitItem('Rice'), category: { a: 1 } }] }],
    }),
  ],
  [
    'an ingredient whose quantity is a record, in a kit already here',
    () => ({
      _sync: 'kits',
      kits: [{ ...kit, updatedAt: now(), items: [...kit.items, { ...makeKitItem('Rice'), quantity: { a: 1 } }] }],
    }),
  ],
];

describe.each(badMessages)('after %s', (_label, message) => {
  test.each(everyScreen)('%s opens', async (_name, open) => {
    fromPartner(message());
    await open();
  });
});
