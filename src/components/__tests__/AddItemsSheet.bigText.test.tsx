/**
 * The add-items sheet at the largest text size: the title wraps and the Done
 * button stays inside the top bar instead of being pushed off the right edge.
 */

import React from 'react';
import { Dimensions, StyleSheet } from 'react-native';
import { render, screen } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

const METRICS = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};

jest.mock('expo-haptics', () => ({ selectionAsync: () => Promise.resolve() }));
jest.mock('expo-font', () => ({ useFonts: () => [true, null], isLoaded: () => true }));
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('../../store/db', () => ({
  loadHistory: jest.fn(async () => []),
  recordHistory: jest.fn(async () => {}),
  deleteHistory: jest.fn(async () => {}),
  putHistory: jest.fn(async () => {}),
  loadAllLists: jest.fn(async () => []),
  saveList: jest.fn(async () => {}),
  deleteListFromDb: jest.fn(async () => {}),
  loadAllKits: jest.fn(async () => []),
  saveKit: jest.fn(async () => {}),
  putTombstone: jest.fn(async () => {}),
  removeTombstone: jest.fn(async () => {}),
  getSyncMeta: jest.fn(async () => null),
  setSyncMeta: jest.fn(async () => {}),
  getAppSetting: jest.fn(async () => null),
  setAppSetting: jest.fn(async () => {}),
}));

import AddItemsSheet from '../AddItemsSheet';
import { useAccountStore } from '../../store/account';

const window = Dimensions.get('window');

beforeEach(() => jest.useFakeTimers());
afterEach(() => {
  jest.useRealTimers();
  Dimensions.set({ window });
  useAccountStore.setState({ history: [], staples: [] });
});

test('at 3.6x text the title wraps and the Done button keeps its place', async () => {
  Dimensions.set({ window: { ...window, width: 390, height: 844, fontScale: 3.6 } });
  await render(
    <SafeAreaProvider initialMetrics={METRICS}>
      <AddItemsSheet visible listId="l1" onClose={jest.fn()} />
    </SafeAreaProvider>
  );

  expect(StyleSheet.flatten(screen.getByRole('header').props.style)).toMatchObject({ flex: 1 });
  expect(StyleSheet.flatten(screen.getByTestId('addSheetDone').props.style)).toMatchObject({
    flexShrink: 0,
  });
});
