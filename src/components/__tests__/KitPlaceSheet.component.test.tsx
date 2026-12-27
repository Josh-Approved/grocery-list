/**
 * "Who has this kit?": each choice, what asks first and what doesn't, and the
 * warning about an older phone.
 */

import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { act, render, screen, userEvent } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

const METRICS = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};

jest.mock('expo-font', () => ({
  useFonts: () => [true, null],
  isLoaded: () => true,
  loadAsync: () => Promise.resolve(),
}));
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('../../store/db', () => ({
  loadAllKits: jest.fn(async () => []),
  saveKit: jest.fn(async () => {}),
  saveKits: jest.fn(async () => {}),
  removeKitRow: jest.fn(async () => {}),
  loadAllLists: jest.fn(async () => []),
  saveList: jest.fn(async () => {}),
  getSyncMeta: jest.fn(async () => null),
  setSyncMeta: jest.fn(async () => {}),
}));

import { useKitPlaceSheet } from '../KitPlaceSheet';
import { useKitsStore } from '../../store/kits';
import { useListsStore } from '../../store/lists';
import { placeOf } from '../../store/kitPlaces';
import { makeList } from '../../data/list';
import { kitKey, makeKit, visibleKits } from '../../data/kit';
import { makeShareIdentity } from '../../sync/share';
import { channelId } from '../../sync/crypto';
import { noteHeard, usePhonesStore } from '../../sync/phones';

const home = { ...makeList('Home'), shareIdentity: makeShareIdentity() };
const cabin = { ...makeList('Cabin'), shareIdentity: makeShareIdentity() };
const moved = jest.fn();

function Harness({ kit }: { kit: string }) {
  const sheet = useKitPlaceSheet(moved);
  return (
    <View>
      <Pressable accessibilityRole="button" accessibilityLabel="trigger" onPress={() => sheet.open(kit)}>
        <Text>trigger</Text>
      </Pressable>
      {sheet.element}
    </View>
  );
}

async function openSheet(place?: string) {
  const kit = { ...makeKit('Tacos'), ...(place ? { place } : {}) };
  useKitsStore.setState({ kits: [kit], hydrated: true });
  const user = userEvent.setup();
  await render(
    <SafeAreaProvider initialMetrics={METRICS}>
      <Harness kit={kitKey(kit)} />
    </SafeAreaProvider>
  );
  await user.press(screen.getByRole('button', { name: 'trigger' }));
  return user;
}

const places = () => visibleKits(useKitsStore.getState().kits).map((k) => placeOf(k, [home, cabin]));
const chosen = (name: string) => screen.getByRole('radio', { name }).props.accessibilityState.checked;

beforeEach(() => {
  moved.mockClear();
  useListsStore.setState({ lists: [home, cabin], hydrated: true });
  usePhonesStore.setState({ phones: {} });
});

describe('Who has this kit?', () => {
  it('offers just you and each shared list, with the place chosen', async () => {
    await openSheet();
    expect(screen.getByRole('header', { name: 'Who has this kit?' })).toBeOnTheScreen();
    expect(screen.getAllByRole('radio')).toHaveLength(3);
    expect(chosen('Just you')).toBe(true);
    expect(chosen('Home')).toBe(false);
  });

  it('gives a kit of your own to a list at once', async () => {
    const user = await openSheet();
    await user.press(screen.getByRole('radio', { name: 'Home' }));
    expect(places()).toEqual([home.id]);
    expect(chosen('Home')).toBe(true);
    expect(moved).toHaveBeenCalledWith(kitKey(visibleKits(useKitsStore.getState().kits)[0]));
  });

  it('asks before taking a kit off a list', async () => {
    const user = await openSheet(home.id);
    await user.press(screen.getByRole('radio', { name: 'Just you' }));
    expect(screen.getByText('Take it off Home?')).toBeOnTheScreen();
    expect(places()).toEqual([home.id]);
    await user.press(screen.getByRole('button', { name: 'Take it off' }));
    expect(places()).toEqual(['']);
  });

  it('asks before moving a kit between lists, and Cancel leaves it', async () => {
    const user = await openSheet(home.id);
    await user.press(screen.getByRole('radio', { name: 'Cabin' }));
    expect(screen.getByText('Move it to Cabin?')).toBeOnTheScreen();
    await user.press(screen.getByRole('button', { name: 'Cancel' }));
    expect(places()).toEqual([home.id]);
    await user.press(screen.getByRole('radio', { name: 'Cabin' }));
    await user.press(screen.getByRole('button', { name: 'Move it' }));
    expect(places()).toEqual([cabin.id]);
  });

  it('warns about an older phone on the chosen list only', async () => {
    noteHeard(channelId(home.shareIdentity.secret), 'them', Date.now(), true);
    await openSheet(home.id);
    expect(screen.getByText(/older version of the app on Home/)).toBeOnTheScreen();
    await act(async () => usePhonesStore.setState({ phones: {} }));
    expect(screen.queryByText(/older version/)).toBeNull();
  });

  it('closes with Done', async () => {
    const user = await openSheet();
    await user.press(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('header', { name: 'Who has this kit?' })).toBeNull();
  });
});
