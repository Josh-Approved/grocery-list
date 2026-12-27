/**
 * Screen test — ShareScreen (Uplevel-3 T3 action coverage).
 *
 * Renders the real pairing screen and exercises every user-facing action:
 * close (dismiss), "Send link" (opens the OS share sheet with the pairing
 * link), and "Scan a code instead" (requests camera permission, then flips to
 * the scanner where close backs out of scanning instead of the screen).
 * Queries by role/label/text only — no testIDs, no snapshots.
 */

import React from 'react';
import { render, screen, userEvent, act } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { Dimensions, Share, StyleSheet } from 'react-native';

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
  loadHistory: jest.fn(() => Promise.resolve([])),
  recordHistory: jest.fn(() => Promise.resolve()),
  deleteHistory: jest.fn(() => Promise.resolve()),
  putHistory: jest.fn(() => Promise.resolve()),
  loadAllLists: jest.fn(() => Promise.resolve([])),
  saveList: jest.fn(() => Promise.resolve()),
  deleteListFromDb: jest.fn(() => Promise.resolve()),
  loadAllKits: jest.fn(() => Promise.resolve([])),
  saveKit: jest.fn(() => Promise.resolve()),
  putTombstone: jest.fn(() => Promise.resolve()),
  removeTombstone: jest.fn(() => Promise.resolve()),
  getSyncMeta: jest.fn(() => Promise.resolve(null)),
  setSyncMeta: jest.fn(() => Promise.resolve()),
  getAppSetting: jest.fn(() => Promise.resolve(null)),
  setAppSetting: jest.fn(() => Promise.resolve()),
}));

// The QR renderer and camera are native; stub them to plain views so the
// screen renders in jsdom without a device.
jest.mock('react-native-qrcode-svg', () => {
  const React = require('react');
  const { View } = require('react-native');
  return function QRCode() {
    return React.createElement(View, { accessibilityLabel: 'qr' });
  };
});

jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn(async () => true) }));

// Camera permission is controllable per-test via this mutable holder.
const cameraState = {
  granted: false,
  requestResult: { granted: true },
  onBarcodeScanned: null as null | ((e: { data: string }) => void),
};
jest.mock('expo-camera', () => {
  const React = require('react');
  const { View } = require('react-native');
  return {
    useCameraPermissions: () => [
      { granted: cameraState.granted },
      jest.fn(() => Promise.resolve(cameraState.requestResult)),
    ],
    CameraView: (props: any) => {
      cameraState.onBarcodeScanned = props.onBarcodeScanned;
      return React.createElement(View, { accessibilityLabel: 'camera' });
    },
  };
});

import * as Clipboard from 'expo-clipboard';
import ShareScreen from '../ShareScreen';
import { useKitsStore } from '../../store/kits';
import { makeKit } from '../../data/kit';
import { channelId } from '../../sync/crypto';
import { noteHeard, usePhonesStore } from '../../sync/phones';
import { useSyncStatusStore } from '../../sync/status';
import { useListsStore } from '../../store/lists';
import { makeList } from '../../data/list';
import { buildShareLink } from '../../sync/share';

function seedList() {
  const list = makeList('Weekly shop');
  useListsStore.setState({ lists: [list], hydrated: true });
  return list;
}

async function renderScreen(
  listId: string,
  navOverrides: Record<string, jest.Mock> = {}
) {
  const navigation = {
    navigate: jest.fn(),
    goBack: jest.fn(),
    replace: jest.fn(),
    setOptions: jest.fn(),
    ...navOverrides,
  } as any;
  const route = { params: { listId } } as any;
  const utils = await render(
    <SafeAreaProvider initialMetrics={METRICS}>
      <ShareScreen route={route} navigation={navigation} />
    </SafeAreaProvider>
  );
  return { navigation, ...utils };
}

describe('ShareScreen', () => {
  beforeEach(() => {
    useListsStore.setState({ lists: [], hydrated: true });
    cameraState.granted = false;
    cameraState.requestResult = { granted: true };
    cameraState.onBarcodeScanned = null;
    jest.restoreAllMocks();
  });

  describe('at the largest text size', () => {
    const window = Dimensions.get('window');
    afterEach(() => Dimensions.set({ window }));

    it('lets the title wrap and keeps the Close button in its row', async () => {
      Dimensions.set({ window: { ...window, width: 390, height: 844, fontScale: 3.6 } });
      const list = seedList();
      await renderScreen(list.id);

      expect(StyleSheet.flatten(screen.getByRole('header').props.style)).toMatchObject({ flex: 1 });
      expect(
        StyleSheet.flatten(screen.getByRole('button', { name: 'Close' }).props.style)
      ).toMatchObject({ flexShrink: 0 });
    });
  });

  it('closes (goes back) when the X is pressed', async () => {
    const list = seedList();
    const user = userEvent.setup();
    const { navigation } = await renderScreen(list.id);

    await user.press(screen.getByRole('button', { name: 'Close' }));
    expect(navigation.goBack).toHaveBeenCalledTimes(1);
  });

  const secretOf = (id: string) =>
    useListsStore.getState().lists.find((l) => l.id === id)?.shareIdentity?.secret;

  it('shares nothing by being opened, or by scanning', async () => {
    const list = seedList();
    cameraState.granted = true;
    const user = userEvent.setup();
    await renderScreen(list.id);

    expect(screen.getByRole('header', { name: 'Share this list' })).toBeOnTheScreen();
    expect(screen.queryByLabelText('qr')).toBeNull();
    expect(screen.queryByText('On this list')).toBeNull();
    await user.press(screen.getByRole('button', { name: 'Scan a code instead' }));
    expect(screen.getByText(/get that list and its kits/)).toBeOnTheScreen();
    expect(secretOf(list.id)).toBeUndefined();
  });

  it('says which kits go along', async () => {
    await renderScreen(seedList().id);
    expect(screen.getByText(/the kits on this list, not your others/)).toBeOnTheScreen();
  });

  it('opens the OS share sheet with the pairing link on Send link', async () => {
    const list = seedList();
    const shareSpy = jest
      .spyOn(Share, 'share')
      .mockResolvedValue({ action: 'sharedAction' } as any);
    const user = userEvent.setup();
    await renderScreen(list.id);

    await user.press(screen.getByRole('button', { name: 'Send link' }));

    // Sharing minted the list's secret, and the OS sheet got its link.
    const secret = secretOf(list.id)!;
    expect(shareSpy).toHaveBeenCalledWith({ message: buildShareLink(secret) });
    expect(screen.getByRole('header', { name: 'Sharing' })).toBeOnTheScreen();
  });

  it('copies the link on Copy, and says so', async () => {
    const list = seedList();
    const user = userEvent.setup();
    await renderScreen(list.id);

    await user.press(screen.getByRole('button', { name: 'Copy' }));

    expect(Clipboard.setStringAsync).toHaveBeenCalledWith(buildShareLink(secretOf(list.id)!));
    expect(screen.getByRole('button', { name: 'Copied' })).toBeOnTheScreen();
  });

  it('shows the code on Show the code', async () => {
    const list = seedList();
    const user = userEvent.setup();
    await renderScreen(list.id);

    await user.press(screen.getByRole('button', { name: 'Show the code' }));

    expect(secretOf(list.id)).toBeDefined();
    expect(screen.getByRole('image', { name: 'QR code for this list' })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Show the code' })).toBeNull();
  });

  it('once shared, says who was seen and opens the kits on the list', async () => {
    const list = seedList();
    const secret = useListsStore.getState().shareList(list.id)!;
    useKitsStore.setState({ kits: [{ ...makeKit('Tacos'), place: list.id }, makeKit('Soup')] });
    usePhonesStore.setState({ phones: {} });
    useSyncStatusStore.setState({ bySecret: {} });
    const user = userEvent.setup();
    const { navigation } = await renderScreen(list.id);

    expect(screen.getByText('Nothing from the other phone yet')).toBeOnTheScreen();
    expect(screen.queryByText(/older version/)).toBeNull();
    expect(screen.getByText(/we do not know who they are/)).toBeOnTheScreen();
    await user.press(screen.getByRole('button', { name: 'Kits on this list, 1' }));
    expect(navigation.navigate).toHaveBeenCalledWith('ListKits', { listId: list.id });

    await act(async () => {
      noteHeard(channelId(secret), 'them', Date.now(), true);
      useSyncStatusStore.getState().patch(secret, { lastReceivedAt: Date.now() });
    });
    expect(screen.getByText('Other phone seen just now')).toBeOnTheScreen();
    expect(screen.getByText(/older version of the app/)).toBeOnTheScreen();
  });

  it('requests camera permission and enters scan mode on Scan a code instead', async () => {
    const list = seedList();
    const user = userEvent.setup();
    await renderScreen(list.id);

    await user.press(
      screen.getByRole('button', { name: 'Scan a code instead' })
    );

    // The camera view mounts and the scan title/hint appear.
    expect(await screen.findByLabelText('camera')).toBeTruthy();
    expect(screen.getByText('Scan a list code')).toBeTruthy();
  });

  it('stays on the screen (does not scan) when camera permission is denied', async () => {
    const list = seedList();
    cameraState.requestResult = { granted: false };
    const user = userEvent.setup();
    await renderScreen(list.id);

    await user.press(
      screen.getByRole('button', { name: 'Scan a code instead' })
    );

    // Permission denied → no camera, the share body still shows.
    expect(screen.queryByLabelText('camera')).toBeNull();
    expect(screen.getByRole('button', { name: 'Send link' })).toBeTruthy();
  });

  it('close backs out of scanning first, not the whole screen', async () => {
    const list = seedList();
    cameraState.granted = true;
    const user = userEvent.setup();
    const { navigation } = await renderScreen(list.id);

    await user.press(
      screen.getByRole('button', { name: 'Scan a code instead' })
    );
    expect(await screen.findByLabelText('camera')).toBeTruthy();

    // Pressing Close while scanning returns to the share view, not goBack.
    await user.press(screen.getByRole('button', { name: 'Close' }));
    expect(navigation.goBack).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Send link' })).toBeTruthy();
  });

  it('joins a shared list and navigates when a valid code is scanned', async () => {
    const list = seedList();
    cameraState.granted = true;
    // A second list already shared — scanning its link should pair to it.
    useListsStore.getState().shareList(list.id);
    const secret =
      useListsStore.getState().lists.find((l) => l.id === list.id)!
        .shareIdentity!.secret;

    const user = userEvent.setup();
    const { navigation } = await renderScreen(list.id);

    await user.press(
      screen.getByRole('button', { name: 'Scan a code instead' })
    );
    await screen.findByLabelText('camera');

    // Simulate the barcode scanner delivering the link.
    await act(async () => {
      cameraState.onBarcodeScanned!({ data: buildShareLink(secret) });
    });

    expect(navigation.replace).toHaveBeenCalledWith(
      'ListDetail',
      expect.objectContaining({ listId: expect.any(String) })
    );
  });
});
