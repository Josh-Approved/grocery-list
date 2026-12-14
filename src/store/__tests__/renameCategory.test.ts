/**
 * lists.renameCategory — fixing a mistyped custom aisle.
 *
 * Renaming keeps the aisle's place and its items; renaming onto an existing
 * aisle (case-insensitively) merges into it; built-ins and empty names are
 * refused. State-only: the SQLite persist is stubbed.
 */
jest.mock('../db', () => ({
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

import { useListsStore } from '../lists';
import type { GroceryItem } from '../../data/list';

const LIST_ID = 'l_rename';

function item(id: string, name: string, category: string): GroceryItem {
  return {
    id,
    name,
    quantity: 1,
    category,
    checked: false,
    addedAt: 1,
    updatedAt: 1,
  };
}

function list() {
  return useListsStore.getState().lists.find((l) => l.id === LIST_ID)!;
}

const categoryOf = (id: string) =>
  list().items.find((it) => it.id === id)!.category;

beforeEach(() => {
  useListsStore.setState({
    hydrated: true,
    lists: [
      {
        id: LIST_ID,
        name: 'Shop',
        nameUpdatedAt: 1,
        items: [
          item('i_ham', 'Ham', 'Deli'),
          item('i_salami', 'Salami', 'Deli'),
          item('i_apples', 'Apples', 'Produce'),
        ],
        categoryOrder: ['Produce', 'Deli', 'Other'],
        createdAt: 1,
        updatedAt: 1,
      },
    ],
  });
});

afterEach(() => useListsStore.setState({ lists: [], hydrated: true }));

describe('lists.renameCategory', () => {
  test('renames in place and moves its items', () => {
    const result = useListsStore
      .getState()
      .renameCategory(LIST_ID, 'Deli', 'Deli counter');

    expect(result).toBe('Deli counter');
    expect(list().categoryOrder).toEqual(['Produce', 'Deli counter', 'Other']);
    expect(categoryOf('i_ham')).toBe('Deli counter');
    expect(categoryOf('i_salami')).toBe('Deli counter');
    expect(categoryOf('i_apples')).toBe('Produce');
    const moved = list().items.filter((it) => it.id !== 'i_apples');
    for (const it of moved) expect(it.updatedAt).toBeGreaterThan(1);
  });

  test('renaming onto an existing aisle merges into it', () => {
    const result = useListsStore
      .getState()
      .renameCategory(LIST_ID, 'Deli', 'produce');

    expect(result).toBe('Produce');
    expect(list().categoryOrder).toEqual(['Produce', 'Other']);
    expect(categoryOf('i_ham')).toBe('Produce');
    expect(categoryOf('i_salami')).toBe('Produce');
  });

  test('a built-in aisle cannot be renamed', () => {
    const before = list();
    const result = useListsStore
      .getState()
      .renameCategory(LIST_ID, 'Produce', 'Fruit & veg');

    expect(result).toBeNull();
    expect(list()).toBe(before);
  });

  test('an empty name is refused', () => {
    const before = list();
    const result = useListsStore.getState().renameCategory(LIST_ID, 'Deli', '   ');

    expect(result).toBeNull();
    expect(list()).toBe(before);
  });
});
