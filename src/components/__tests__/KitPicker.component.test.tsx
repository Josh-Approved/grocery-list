/**
 * Adding a kit from the Add-items sheet: the order, numbers that add up, what
 * the message says, Undo, and asking before the same kit goes on twice.
 */

import React from 'react';
import { render, screen, userEvent } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

const METRICS = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};

jest.mock('expo-haptics', () => ({ selectionAsync: () => Promise.resolve() }));
jest.mock('expo-font', () => ({
  useFonts: () => [true, null],
  isLoaded: () => true,
  loadAsync: () => Promise.resolve(),
}));
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('../../store/db', () => ({
  saveKit: jest.fn(async () => {}),
  saveList: jest.fn(async () => {}),
  getSyncMeta: jest.fn(async () => null),
  setSyncMeta: jest.fn(async () => {}),
}));

import KitPicker from '../KitPicker';
import { useKitsStore } from '../../store/kits';
import { useListsStore } from '../../store/lists';
import { useKitAddsStore } from '../../store/kitAdds';
import { makeItem, makeList, visibleItems } from '../../data/list';
import { makeKit, makeKitItem, type Kit } from '../../data/kit';
import { makeShareIdentity } from '../../sync/share';

const home = { ...makeList('Home'), id: 'home', shareIdentity: makeShareIdentity() };

function kit(name: string, items: string[], extra: Partial<Kit> = {}): Kit {
  return { ...makeKit(name), items: items.map((i) => makeKitItem(i)), ...extra };
}

async function renderPicker() {
  await render(
    <SafeAreaProvider initialMetrics={METRICS}>
      <KitPicker listId="home" />
    </SafeAreaProvider>
  );
  return userEvent.setup();
}

const wanted = () =>
  visibleItems(useListsStore.getState().lists[0]).map((it) => `${it.name} ${it.quantity}`);
const add = (name: string) => screen.getByRole('button', { name: new RegExp(`^${name},`) });

function seed(kits: Kit[], items: string[] = []) {
  useListsStore.setState({
    lists: [{ ...home, items: items.map((i) => makeItem(i)) }],
    hydrated: true,
  });
  useKitsStore.setState({ kits, hydrated: true });
  useKitAddsStore.setState({ adds: {} });
}

describe('KitPicker', () => {
  it("lists this list's kits first, and a same copy only once", async () => {
    seed([
      kit('Soup', ['Leek'], { updatedAt: 9 }),
      kit('Tacos', ['Beans'], { place: 'home', updatedAt: 1 }),
      kit('Tacos', ['Beans'], { updatedAt: 5 }),
    ]);
    await renderPicker();
    expect(
      screen.getAllByRole('button').map((b) => b.props.accessibilityLabel)
    ).toEqual(['Tacos, 1 items', 'Soup, 1 items']);
  });

  it('says which numbers went up, and Undo puts them back', async () => {
    seed([kit('Omelette', ['Eggs', 'Chives'])], ['Eggs']);
    const user = await renderPicker();

    await user.press(add('Omelette'));
    expect(screen.getByText('Added 2 items, including more Eggs.')).toBeOnTheScreen();
    expect(wanted()).toEqual(expect.arrayContaining(['Eggs 2', 'Chives 1']));

    await user.press(screen.getByRole('button', { name: 'Undo' }));
    expect(wanted()).toEqual(['Eggs 1']);
  });

  it('has words for one raised item', async () => {
    seed([kit('Omelette', ['Eggs'])], ['Eggs']);
    const user = await renderPicker();
    await user.press(add('Omelette'));
    expect(screen.getByText('Added more Eggs.')).toBeOnTheScreen();
  });

  it('asks before adding a kit that is still on the list', async () => {
    seed([kit('Omelette', ['Eggs'])]);
    const user = await renderPicker();

    await user.press(add('Omelette'));
    expect(screen.getByText('Added 1 item')).toBeOnTheScreen();
    await user.press(add('Omelette'));
    expect(screen.getByRole('header', { name: 'Add Omelette again?' })).toBeOnTheScreen();
    await user.press(screen.getByRole('button', { name: 'Cancel' }));
    expect(wanted()).toEqual(['Eggs 1']);

    await user.press(add('Omelette'));
    await user.press(screen.getByRole('button', { name: 'Add again' }));
    expect(wanted()).toEqual(['Eggs 2']);
  });
});
