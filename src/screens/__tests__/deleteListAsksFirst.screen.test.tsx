/**
 * Deleting a list always asks first, in words, wherever it is started from.
 * There is no undo, and the menu's Delete is one tap away from the others.
 * (Kits: see KitsHomeScreen.screen and KitDetailScreen.screen.)
 */

import React from 'react';
import { render, screen, userEvent, waitFor } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

const METRICS = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};

jest.mock('../../sync', () => ({ resyncNow: jest.fn(), flushSyncEngine: jest.fn() }));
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

import ListsHomeScreen from '../ListsHomeScreen';
import ListDetailScreen from '../ListDetailScreen';
import { useListsStore } from '../../store/lists';
import { makeList } from '../../data/list';
import { t } from '../../i18n';

const list = makeList('Weekly shop');
const saved = () => useListsStore.getState().lists.map((l) => l.id);

beforeEach(() => useListsStore.setState({ lists: [list], hydrated: true }));

/** Opens the menu, taps its Delete, and checks the question comes first. */
async function deleteFrom(
  Screen: React.ComponentType<any>,
  menuButton: string,
  deleteRow: string
): Promise<{ goBack: jest.Mock }> {
  const user = userEvent.setup();
  const navigation = { navigate: jest.fn(), goBack: jest.fn(), setOptions: jest.fn() };
  await render(
    <SafeAreaProvider initialMetrics={METRICS}>
      <Screen
        navigation={navigation}
        route={{ key: 'screen', name: 'screen', params: { listId: list.id } }}
      />
    </SafeAreaProvider>
  );
  await user.press(screen.getByRole('button', { name: menuButton }));
  await user.press(await screen.findByRole('button', { name: deleteRow }));

  expect(
    await screen.findByText("Delete this list from this phone? If it's shared, other people keep their copy. This cannot be undone.")
  ).toBeOnTheScreen();
  expect(screen.getByText('Delete list')).toBeOnTheScreen();
  expect(saved()).toEqual([list.id]);
  expect(navigation.goBack).not.toHaveBeenCalled();

  await user.press(screen.getByRole('button', { name: 'Delete' }));
  await waitFor(() => expect(saved()).toEqual([]));
  return navigation;
}

it('asks when deleting from the Lists tab', async () => {
  await deleteFrom(ListsHomeScreen, t('common.optionsFor', { name: list.name }), 'Delete');
});

it('asks when deleting from inside the list, then leaves', async () => {
  const { goBack } = await deleteFrom(ListDetailScreen, 'List options', 'Delete list');
  expect(goBack).toHaveBeenCalled();
});
