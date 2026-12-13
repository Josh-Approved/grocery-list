/**
 * Screen test — ListsHomeScreen footer placement.
 *
 * On a short list the Support / Send feedback footer must rest at the BOTTOM
 * of the screen, not right under the last row. FlatList wraps
 * ListFooterComponent in its own cell, so the footer holder's
 * `marginTop: 'auto'` has nothing to push against unless the list also gives
 * that cell `flexGrow: 1, justifyContent: 'flex-end'` via
 * ListFooterComponentStyle. This walks up from the Support button looking for
 * that pinning style (mirrors home-maintenance's listTabs footer check).
 */

import React from 'react';
import { render, screen } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { StyleSheet } from 'react-native';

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
import { useListsStore } from '../../store/lists';
import { makeList } from '../../data/list';

/** True when some ancestor of `el` pins its content to the bottom. */
function footerPinnedToBottom(el: { parent: unknown; props: { style?: unknown } } | null): boolean {
  for (let n = el; n; n = n.parent as typeof el) {
    const st = (StyleSheet.flatten(n.props?.style as never) ?? {}) as {
      flexGrow?: number;
      justifyContent?: string;
    };
    if (st.flexGrow === 1 && st.justifyContent === 'flex-end') return true;
  }
  return false;
}

type Node = { parent: unknown; props: { style?: unknown } } | null;

function ancestors(el: Node): Node[] {
  const out: Node[] = [];
  for (let n = el; n; n = n.parent as Node) out.push(n);
  return out;
}

/** True when the empty state itself (an ancestor of `inside` that does NOT
 *  also contain the footer) grows to absorb the free space, which is what
 *  pushes the footer to the bottom when there is nothing to list. */
function emptyStateFillsAboveFooter(inside: Node, footer: Node): boolean {
  const footerChain = new Set(ancestors(footer));
  return ancestors(inside).some((n) => {
    if (footerChain.has(n)) return false;
    const st = (StyleSheet.flatten(n!.props?.style as never) ?? {}) as { flexGrow?: number };
    return st.flexGrow === 1;
  });
}

async function renderScreen() {
  const navigation = { navigate: jest.fn(), goBack: jest.fn() } as any;
  await render(
    <SafeAreaProvider initialMetrics={METRICS}>
      <ListsHomeScreen navigation={navigation} route={{ key: 'Lists', name: 'Lists' } as any} />
    </SafeAreaProvider>
  );
}

afterEach(() => useListsStore.setState({ lists: [], hydrated: true }));

describe('ListsHomeScreen footer', () => {
  it('pins the Support footer to the bottom of a short list', async () => {
    useListsStore.setState({ lists: [makeList('Weekly shop')], hydrated: true });
    await renderScreen();

    expect(footerPinnedToBottom(screen.getByRole('button', { name: 'Support' }) as never)).toBe(true);
  });

  it('pushes the Support footer to the bottom when there are no lists', async () => {
    useListsStore.setState({ lists: [], hydrated: true });
    await renderScreen();

    expect(
      emptyStateFillsAboveFooter(
        screen.getByRole('button', { name: 'Create a list' }) as never,
        screen.getByRole('button', { name: 'Support' }) as never
      )
    ).toBe(true);
  });
});
