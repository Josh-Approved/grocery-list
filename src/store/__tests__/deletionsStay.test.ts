/**
 * What a person deletes stays deleted, however old the copy that turns up later:
 * a phone that was away for months, or a message a relay sends again.
 */
const mockDisk = new Map<string, string>();
const mockMeta = new Map<string, string>();
jest.mock('../../sync/transport', () => ({ DropBoxTransport: class {}, RELAYS: [] }));
jest.mock('../db', () => ({
  loadAllLists: async () => [...mockDisk.values()].map((l) => JSON.parse(l)),
  saveList: async (l: { id: string }) => void mockDisk.set(l.id, JSON.stringify(l)),
  deleteListFromDb: async (id: string) => void mockDisk.delete(id),
  putTombstone: async () => {},
  removeTombstone: async () => {},
  getSyncMeta: async (k: string) => mockMeta.get(k) ?? null,
  setSyncMeta: async (k: string, v: string) => void mockMeta.set(k, v),
}));

import { MAX_DELETIONS, readDeletions, rememberDropped } from '../../data/deletions';
import { MAX_TOMBSTONES, type GroceryItem, type GroceryList } from '../../data/list';
import { _resetForTest as resetClock } from '../../sync/clock';
import { mergeList } from '../../sync/merge';
import { useListsStore } from '../lists';

const DAY = 24 * 3600 * 1000;
const SECRET = 'Q'.repeat(43) + '=';
const store = () => useListsStore.getState();
const list = () => store().lists[0];
const live = (l: GroceryList = list()) =>
  l.items.filter((it) => it.deletedAt == null).map((it) => it.name);
const copy = (): GroceryList => JSON.parse(JSON.stringify(list()));
const idOf = (name: string) => `i-${name}`;

let later = 0;
const trueNow = Date.now;
beforeAll(() => void jest.spyOn(Date, 'now').mockImplementation(() => trueNow() + later));
afterAll(() => jest.restoreAllMocks());

const item = (name: string, at: number, checked = false): GroceryItem => ({
  id: idOf(name), name, quantity: 1, category: 'Produce', checked,
  checkedAt: checked ? at : undefined, checkedUpdatedAt: at, addedAt: at, updatedAt: at,
});
async function begin(names: string[], checked: string[] = []) {
  // The app's clock reads the real time, so each test starts there.
  later = 0;
  resetClock();
  mockDisk.clear();
  mockMeta.clear();
  const at = Date.now() - DAY;
  mockDisk.set('l', JSON.stringify({
    id: 'l', name: 'Groceries', nameUpdatedAt: at,
    items: names.map((n) => item(n, at, checked.includes(n))),
    categoryOrder: ['Produce', 'Other'],
    shareIdentity: { secret: SECRET, createdAt: at }, createdAt: at, updatedAt: at,
  }));
  await store().hydrate();
}
const reopen = async () => {
  await store().flushPending();
  await store().hydrate();
};

test('an old copy does not bring back an item deleted months ago', async () => {
  await begin(['Milk', 'Eggs']);
  const old = copy();
  store().deleteItem('l', idOf('Milk'));
  later += 90 * DAY;
  await reopen();
  expect(list().items.map((it) => it.name)).toEqual(['Eggs']); // its marker is gone
  await reopen(); // and what remembers it is on the disk

  store().mergeRemoteList(old);
  expect(live()).toEqual(['Eggs']);
  // The marker is back, so a phone that had only the old copy drops it too.
  expect(live(mergeList(old, list()))).toEqual(['Eggs']);
  await reopen();
  store().mergeRemoteList(old);
  expect(live()).toEqual(['Eggs']);
});

test('nor one of very many cleared at once', async () => {
  const names = Array.from({ length: MAX_TOMBSTONES + 40 }, (_, i) => `Item ${i}`);
  await begin([...names, 'Eggs'], names);
  const old = copy();
  store().clearChecked('l');
  expect(list().items.length).toBeLessThan(names.length);
  store().mergeRemoteList(old);
  expect(live()).toEqual(['Eggs']);
});

test('an item changed after it was deleted here does come back', async () => {
  await begin(['Milk', 'Eggs']);
  const theirs = copy();
  store().deleteItem('l', idOf('Milk'));
  later += 30 * DAY;
  await reopen();
  theirs.items[0] = { ...theirs.items[0], quantity: 4, updatedAt: Date.now() };
  store().mergeRemoteList(theirs);
  expect(live().sort()).toEqual(['Eggs', 'Milk']);
});

test('the record is not sent, and goes with its list', async () => {
  await begin(['Milk', 'Eggs']);
  store().deleteItem('l', idOf('Milk'));
  later += 30 * DAY;
  await reopen();
  expect(mockMeta.get('deletions')).toContain(idOf('Milk'));
  expect(JSON.stringify(list())).not.toContain(idOf('Milk'));
  store().deleteList('l');
  expect(mockMeta.get('deletions')).toBe('{}');
});

test('a record that cannot be read costs nothing else', () => {
  for (const bad of [null, '', 'x', 'null', '5', '{"l":null}', '{"l":{"a":"x","b":-1}}'])
    expect(readDeletions(bad).size).toBe(0);
  expect(readDeletions('{"l":{"a":5,"b":null}}').get('l')).toEqual({ a: 5 });
});

test('the newest are kept when there are too many', () => {
  const items = Array.from({ length: MAX_DELETIONS + 1 }, (_, i) => ({
    ...item(`${i}`, 1),
    deletedAt: i + 1,
  }));
  const before = { items } as unknown as GroceryList;
  const known = rememberDropped({}, before, { items: [] } as unknown as GroceryList);
  expect(Object.keys(known)).toHaveLength(MAX_DELETIONS);
  expect(known[idOf('0')]).toBeUndefined();
});
