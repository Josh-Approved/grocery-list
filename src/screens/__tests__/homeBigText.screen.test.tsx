/**
 * The two home screens at the iPhone's accessibility text sizes. The title and
 * the New button used to share one row that never scrolled, so the title broke
 * into single letters, filled the screen, and no list could be reached.
 */

import React from 'react';
import { Dimensions, StyleSheet } from 'react-native';
import { render, screen, within } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

const METRICS = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};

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
// Stub the SQLite persistence layer so the Zustand store runs in node.
jest.mock('../../store/db', () => ({
  loadAllKits: jest.fn(async () => []),
  saveKit: jest.fn(async () => {}),
  loadAllLists: jest.fn(async () => []),
  saveList: jest.fn(async () => {}),
  deleteListFromDb: jest.fn(async () => {}),
  putTombstone: jest.fn(async () => {}),
  removeTombstone: jest.fn(async () => {}),
  getSyncMeta: jest.fn(async () => null),
  setSyncMeta: jest.fn(async () => {}),
  getAppSetting: jest.fn(async () => null),
  setAppSetting: jest.fn(async () => {}),
}));

jest.mock('../../sync', () => ({ resyncNow: jest.fn() }));
// The pull-to-reveal footer is reanimated + gesture-handler worklets; the
// list's own props (the thing under test) stay real.
jest.mock('react-native-reanimated', () => {
  const { View, FlatList } = require('react-native');
  return {
    __esModule: true,
    default: { View, FlatList },
    useAnimatedStyle: (fn: () => unknown) => fn(),
    interpolate: (v: number, inRange: number[], outRange: number[]) =>
      outRange[0] + (v - inRange[0]) * (outRange[1] - outRange[0]),
  };
});
jest.mock('../../feedback/FeedbackProvider', () => ({ useFeedback: () => ({ open: jest.fn() }) }));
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
import KitsHomeScreen from '../KitsHomeScreen';
import { useListsStore } from '../../store/lists';
import { useKitsStore } from '../../store/kits';
import { makeList } from '../../data/list';
import { makeKit } from '../../data/kit';

const window = Dimensions.get('window');

async function renderAt(fontScale: number, Screen: React.ComponentType<any>) {
  Dimensions.set({ window: { ...window, width: 390, height: 844, fontScale } });
  await render(
    <SafeAreaProvider initialMetrics={METRICS}>
      <Screen navigation={{ navigate: jest.fn() }} route={{ params: {} }} />
    </SafeAreaProvider>
  );
}

afterEach(() => {
  Dimensions.set({ window });
  useListsStore.setState({ lists: [] });
  useKitsStore.setState({ kits: [] });
});

describe.each([
  ['lists', ListsHomeScreen, 'Grocery List', 'New list'],
  ['kits', KitsHomeScreen, 'Kits', 'New kit'],
])('%s home', (_name, Screen, title, button) => {
  const inList = () => within(screen.getByTestId('home-list'));
  beforeEach(() => {
    useListsStore.setState({ lists: [makeList('Weekly')], hydrated: true });
    useKitsStore.setState({ kits: [makeKit('Tacos')], hydrated: true });
  });

  test.each([1.8, 3.6])('at %sx text the title has its own line and scrolls with the list', async (scale) => {
    await renderAt(scale, Screen);
    const heading = inList().getByText(title);
    expect(inList().getByRole('button', { name: button })).toBeTruthy();
    expect(StyleSheet.flatten(heading.parent!.props.style)).toMatchObject({ width: '100%', flex: 0 });
  });

  test.each([1, 1.35])('at %sx text the header stays above the list', async (scale) => {
    await renderAt(scale, Screen);
    expect(screen.getByText(title)).toBeTruthy();
    expect(inList().queryByText(title)).toBeNull();
  });
});
