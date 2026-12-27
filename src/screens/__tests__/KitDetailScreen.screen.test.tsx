/**
 * Screen test — KitDetailScreen (Uplevel-3 T3 action coverage).
 *
 * Renders the real screen against a seeded kits store and exercises every
 * user-facing action: back, rename-via-title, the kit options menu (rename /
 * duplicate / delete), add-ingredient, tap-an-item to rename, and the per-item
 * edit menu. Queries by role/label/text only — no testIDs, no snapshots.
 */

import React from 'react';
import { act, render, screen, userEvent, waitFor } from '@testing-library/react-native';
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
// The stores import ./db (real SQLite). Replace every persistence call with an
// async no-op so state lives purely in memory.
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
  saveKits: jest.fn(() => Promise.resolve()),
  removeKitRow: jest.fn(() => Promise.resolve()),
  putTombstone: jest.fn(() => Promise.resolve()),
  removeTombstone: jest.fn(() => Promise.resolve()),
  getSyncMeta: jest.fn(() => Promise.resolve(null)),
  setSyncMeta: jest.fn(() => Promise.resolve()),
  getAppSetting: jest.fn(() => Promise.resolve(null)),
  setAppSetting: jest.fn(() => Promise.resolve()),
}));

import KitDetailScreen from '../KitDetailScreen';
import { t } from '../../i18n';
import { useKitsStore } from '../../store/kits';
import { makeKit, makeKitItem } from '../../data/kit';
import { useListsStore } from '../../store/lists';
import { makeList } from '../../data/list';
import { makeShareIdentity } from '../../sync/share';
import { useRemovedKitStore } from '../../navigation/removedKit';

function seedKit() {
  const kit = makeKit('Weeknight pasta');
  kit.items = [makeKitItem('Spaghetti'), makeKitItem('Passata')];
  useKitsStore.setState({ kits: [kit], hydrated: true });
  return kit;
}

async function renderScreen(
  kitId: string,
  navOverrides: Record<string, jest.Mock> = {}
) {
  const navigation = {
    navigate: jest.fn(),
    goBack: jest.fn(),
    replace: jest.fn(),
    setOptions: jest.fn(),
    ...navOverrides,
  } as any;
  const route = { params: { kitId } } as any;
  const utils = await render(
    <SafeAreaProvider initialMetrics={METRICS}>
      <KitDetailScreen route={route} navigation={navigation} />
    </SafeAreaProvider>
  );
  return { navigation, ...utils };
}

describe('KitDetailScreen', () => {
  beforeEach(() => {
    useKitsStore.setState({ kits: [], hydrated: true });
    useListsStore.setState({ lists: [], hydrated: true });
    useRemovedKitStore.setState({ removed: null });
  });

  it('goes back when the back button is pressed', async () => {
    const kit = seedKit();
    const user = userEvent.setup();
    const { navigation } = await renderScreen(kit.id);

    await user.press(screen.getByRole('button', { name: 'Back' }));
    expect(navigation.goBack).toHaveBeenCalledTimes(1);
  });

  it('renames the kit from the header title prompt', async () => {
    const kit = seedKit();
    const user = userEvent.setup();
    await renderScreen(kit.id);

    await user.press(
      screen.getByRole('button', { name: 'Weeknight pasta, rename' })
    );
    // The rename prompt opens with a text field labelled by its title.
    const field = await screen.findByLabelText('Rename kit');
    await user.clear(field);
    await user.type(field, 'Sunday sauce');
    await user.press(screen.getByRole('button', { name: 'Save' }));

    expect(useKitsStore.getState().kits.find((k) => k.id === kit.id)?.name).toBe(
      'Sunday sauce'
    );
  });

  it('opens the kit options menu and duplicates the kit', async () => {
    const kit = seedKit();
    const user = userEvent.setup();
    const { navigation } = await renderScreen(kit.id);

    await user.press(screen.getByRole('button', { name: 'Kit options' }));
    await user.press(await screen.findByRole('button', { name: 'Duplicate' }));

    // A new kit exists and we navigated to it. Menu actions are deferred past
    // the sheet dismissal (~260ms).
    await waitFor(() => expect(useKitsStore.getState().kits.length).toBe(2));
    expect(navigation.replace).toHaveBeenCalledWith(
      'KitDetail',
      expect.objectContaining({ kitId: expect.any(String) })
    );
  });

  it('asks before deleting the kit, then deletes it and leaves', async () => {
    const kit = seedKit();
    const user = userEvent.setup();
    const { navigation } = await renderScreen(kit.id);
    const deletedAt = () =>
      useKitsStore.getState().kits.find((k) => k.id === kit.id)?.deletedAt;

    await user.press(screen.getByRole('button', { name: 'Kit options' }));
    await user.press(await screen.findByRole('button', { name: 'Delete kit' }));
    expect(await screen.findByText(t('kits.deleteKitConfirm', { name: 'Weeknight pasta' }))).toBeOnTheScreen();
    expect(deletedAt()).toBeUndefined();
    expect(navigation.goBack).not.toHaveBeenCalled();

    await user.press(screen.getByRole('button', { name: 'Delete' }));

    // Kits soft-delete (a tombstone converges across devices); the observable
    // outcome is the kit tombstoned and the screen leaving. Menu actions are
    // deferred past the sheet dismissal (~260ms).
    await waitFor(() => expect(deletedAt()).toBeGreaterThan(0));
    expect(navigation.goBack).toHaveBeenCalled();
  });

  it('renames the kit from the options menu', async () => {
    const kit = seedKit();
    const user = userEvent.setup();
    await renderScreen(kit.id);

    await user.press(screen.getByRole('button', { name: 'Kit options' }));
    await user.press(await screen.findByRole('button', { name: 'Rename kit' }));
    const field = await screen.findByLabelText('Rename kit');
    await user.clear(field);
    await user.type(field, 'Pasta night');
    await user.press(screen.getByRole('button', { name: 'Save' }));

    expect(useKitsStore.getState().kits.find((k) => k.id === kit.id)?.name).toBe(
      'Pasta night'
    );
  });

  it('opens the add-ingredient sheet', async () => {
    const kit = seedKit();
    const user = userEvent.setup();
    await renderScreen(kit.id);

    await user.press(screen.getByRole('button', { name: 'Add an ingredient' }));
    // The AddIngredientsSheet becomes visible — its title appears.
    expect(await screen.findByText('Add ingredients')).toBeTruthy();
  });

  it('opens the edit sheet from an item name, with name, note and number only', async () => {
    const kit = seedKit();
    const user = userEvent.setup();
    await renderScreen(kit.id);

    await user.press(screen.getByRole('button', { name: 'Spaghetti' }));
    expect(screen.getByRole('header', { name: 'Edit item' })).toBeOnTheScreen();
    expect(screen.queryByText('Aisle')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Usual' })).toBeNull();
    expect(screen.getByText('The note goes on the list with the item.')).toBeOnTheScreen();

    const field = screen.getByLabelText('Item');
    await user.clear(field);
    await user.type(field, 'Bucatini');
    await user.type(screen.getByLabelText('Note'), '500 g');
    await user.press(screen.getByRole('button', { name: 'Done' }));

    expect(screen.getByRole('button', { name: 'Bucatini, note 500 g' })).toBeOnTheScreen();
    expect(screen.getByText('500 g')).toBeOnTheScreen();
  });

  it('keeps what you typed when someone else changes the item', async () => {
    const kit = seedKit();
    const user = userEvent.setup();
    await renderScreen(kit.id);

    await user.press(screen.getByRole('button', { name: 'Edit Spaghetti' }));
    await user.type(screen.getByLabelText('Note'), 'thin');
    await act(async () =>
      useKitsStore.getState().setKitItemName(kit.id, kit.items[0].id, 'Linguine')
    );
    expect(screen.getByLabelText('Note').props.value).toBe('thin');
    await user.press(screen.getByRole('button', { name: 'Done' }));

    const item = useKitsStore.getState().getKit(kit.id)!.items[0];
    expect([item.name, item.note]).toEqual(['Linguine', 'thin']);
  });

  it('deletes an item from the edit sheet (pencil), with Undo', async () => {
    const kit = seedKit();
    const user = userEvent.setup();
    await renderScreen(kit.id);
    const names = () =>
      useKitsStore.getState().getKit(kit.id)!.items.filter((i) => i.deletedAt == null).map((i) => i.name);

    await user.press(screen.getByRole('button', { name: 'Edit Passata' }));
    await user.press(screen.getByRole('button', { name: 'Delete' }));
    expect(names()).toEqual(['Spaghetti']);

    await user.press(screen.getByRole('button', { name: 'Undo' }));
    expect(names()).toEqual(['Spaghetti', 'Passata']);
  });

  it('says when the kit is full instead of adding more', async () => {
    const kit = seedKit();
    kit.items = Array.from({ length: 100 }, (_, i) => makeKitItem(`Item ${i}`));
    const user = userEvent.setup();
    await renderScreen(kit.id);

    await user.press(screen.getByRole('button', { name: 'Add an ingredient' }));
    expect(screen.getByText('This kit is full at 100 items.')).toBeOnTheScreen();
    expect(screen.queryByText('Add ingredients')).toBeNull();
  });

  it('has no "Who has it" row without a shared list', async () => {
    const kit = seedKit();
    await renderScreen(kit.id);
    expect(screen.queryByRole('button', { name: /Who has it/ })).toBeNull();
  });

  it('shows who has it, and follows the kit when you move it', async () => {
    const home = { ...makeList('Home'), shareIdentity: makeShareIdentity() };
    useListsStore.setState({ lists: [home], hydrated: true });
    const kit = seedKit();
    const user = userEvent.setup();
    const { navigation } = await renderScreen(kit.id);

    await user.press(screen.getByRole('button', { name: 'Who has it, Just you' }));
    await user.press(screen.getByRole('radio', { name: 'Home' }));
    await user.press(screen.getByRole('button', { name: 'Done' }));

    expect(screen.getByRole('button', { name: 'Who has it, Home' })).toBeOnTheScreen();
    expect(screen.getByText('Spaghetti')).toBeOnTheScreen();
    expect(navigation.goBack).not.toHaveBeenCalled();
    expect(useRemovedKitStore.getState().removed).toBeNull();
  });

  it('goes back and leaves word when someone else deletes it', async () => {
    const kit = seedKit();
    const { navigation } = await renderScreen(kit.id);
    await act(async () => useKitsStore.getState().deleteKit(kit.id));

    expect(navigation.goBack).toHaveBeenCalledTimes(1);
    expect(useRemovedKitStore.getState().removed).toEqual({ key: kit.id, name: 'Weeknight pasta' });
  });
});
