/**
 * Scanning a code that cannot work (issue #21, item 3).
 *
 * A damaged Grocery List code must not add a list, and the person must be told
 * something, since the camera otherwise just sits there. The wording is free;
 * what matters is that the screen changes.
 */

import React from 'react';
import { act, cleanup, render, screen, userEvent } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { Alert } from 'react-native';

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
jest.mock('../../store/db', () => ({
  loadAllLists: jest.fn(async () => []),
  saveList: jest.fn(async () => {}),
  deleteListFromDb: jest.fn(async () => {}),
  putTombstone: jest.fn(async () => {}),
  removeTombstone: jest.fn(async () => {}),
  getSyncMeta: jest.fn(async () => null),
  setSyncMeta: jest.fn(async () => {}),
  loadAllKits: jest.fn(async () => []),
  saveKit: jest.fn(async () => {}),
}));
jest.mock('react-native-qrcode-svg', () => () => null);
const mockCamera: { scan: null | ((e: { data: string }) => void) } = { scan: null };
jest.mock('expo-camera', () => {
  const { View } = require('react-native');
  return {
    useCameraPermissions: () => [{ granted: true }, jest.fn(async () => ({ granted: true }))],
    CameraView: (props: { onBarcodeScanned: (e: { data: string }) => void }) => {
      mockCamera.scan = props.onBarcodeScanned;
      return <View accessibilityLabel="camera" />;
    },
  };
});

import ShareScreen from '../ShareScreen';
import { useListsStore } from '../../store/lists';
import { makeList } from '../../data/list';
import { newSecret } from '../../sync/crypto';
import { buildShareLink } from '../../sync/share';

const navigation = { navigate: jest.fn(), goBack: jest.fn(), replace: jest.fn(), setOptions: jest.fn() };

async function scan(data: string): Promise<void> {
  const list = makeList('Weekly shop');
  useListsStore.setState({ lists: [list], hydrated: true });
  await render(
    <SafeAreaProvider initialMetrics={METRICS}>
      {/* eslint-disable-next-line @typescript-eslint/no-explicit-any */}
      <ShareScreen route={{ params: { listId: list.id } } as any} navigation={navigation as any} />
    </SafeAreaProvider>
  );
  await userEvent.setup().press(screen.getByRole('button', { name: 'Scan a code instead' }));
  await screen.findByLabelText('camera');
  const before = JSON.stringify(screen.toJSON());
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  await act(async () => mockCamera.scan!({ data }));
  changed = JSON.stringify(screen.toJSON()) !== before || alert.mock.calls.length > 0;
  alert.mockRestore();
}
let changed = false;

beforeEach(() => jest.clearAllMocks());
afterEach(cleanup);

test('a good code asks first: nothing is joined yet', async () => {
  const secret = newSecret();
  await scan(buildShareLink(secret));
  expect(navigation.navigate).toHaveBeenCalledWith('JoinList', { secret });
  expect(useListsStore.getState().lists).toHaveLength(1);
  // The camera goes on reporting the same code; one question is enough.
  await act(async () => mockCamera.scan!({ data: buildShareLink(secret) }));
  expect(navigation.navigate).toHaveBeenCalledTimes(1);
});

describe.each([
  ['cut short', buildShareLink(newSecret()).slice(0, -12)],
  ['made up', 'https://joshapproved.com/grocery-list/join#?s=this-is-not-a-real-key'],
])('a Grocery List code that is %s', (_label, code) => {
  test('adds nothing and stays on this screen', async () => {
    await scan(code);
    expect(useListsStore.getState().lists).toHaveLength(1);
    expect(navigation.replace).not.toHaveBeenCalled();
  });

  test('tells the person something', async () => {
    await scan(code);
    expect(navigation.replace).not.toHaveBeenCalled();
    expect(changed).toBe(true);
  });
});
