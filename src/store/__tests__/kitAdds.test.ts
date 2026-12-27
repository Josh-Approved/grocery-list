/**
 * Adding a kit to a list: numbers add up, notes join, undo puts both back, and
 * the phone knows when the same kit is still waiting there.
 */

const mockMeta = new Map<string, string>();
jest.mock('../db', () => ({
  loadAllLists: jest.fn(async () => []),
  saveList: jest.fn(async () => {}),
  saveKit: jest.fn(async () => {}),
  saveKits: jest.fn(async () => {}),
  loadAllKits: jest.fn(async () => []),
  getSyncMeta: jest.fn(async (k: string) => mockMeta.get(k) ?? null),
  setSyncMeta: jest.fn(async (k: string, v: string) => void mockMeta.set(k, v)),
}));

import { useListsStore } from '../lists';
import { useKitsStore } from '../kits';
import { addKitToList, isKitWaiting, loadKitAdds, useKitAddsStore } from '../kitAdds';
import { MAX_KIT_ITEMS } from '../../data/kit';

const L = () => useListsStore.getState();
const K = () => useKitsStore.getState();
let listId = '';
let lasagna = '';
const row = (name: string) => L().getList(listId)!.items.find((it) => it.name === name && it.deletedAt == null);
const kitItem = (key: string, name: string) => K().getKit(key)!.items.find((it) => it.name === name)!;
const waiting = (key = lasagna) => isKitWaiting(useKitAddsStore.getState().adds, L().getList(listId)!, key);

function kit(name: string, items: [string, number, string?][]): string {
  const key = K().createKit(name);
  for (const [item, quantity, note] of items) {
    K().addKitItem(key, item, 'en', 'Pantry', quantity);
    if (note) K().setKitItemNote(key, kitItem(key, item).id, note);
  }
  return key;
}

beforeEach(() => {
  mockMeta.clear();
  L(); // the stores exist
  useListsStore.setState({ lists: [], hydrated: true });
  useKitsStore.setState({ kits: [], hydrated: true });
  useKitAddsStore.setState({ adds: {} });
  listId = L().createList('Weekly');
  lasagna = kit('Lasagna', [['Flour', 2, '500 g'], ['Milk', 1]]);
});

test('a new row takes the number and the note, with the name of the kit', () => {
  const done = addKitToList(listId, lasagna);
  expect(done).toMatchObject({ empty: false, count: 2, raised: [] });
  expect(row('Flour')).toMatchObject({ quantity: 2, note: '500 g · Lasagna' });
  expect(row('Milk')!.note).toBeUndefined();
});

test('what was there already is raised, its note joined, and undo puts both back', () => {
  L().addItem(listId, 'flour');
  L().setNote(listId, row('flour')!.id, 'for Ana');
  const done = addKitToList(listId, lasagna);
  expect(done).toMatchObject({ count: 2, raised: ['flour'] });
  expect(row('flour')).toMatchObject({ quantity: 3, note: 'for Ana\n500 g · Lasagna' });

  done.undo();
  expect(row('flour')).toMatchObject({ quantity: 1, note: 'for Ana' });
  expect(row('Milk')).toBeUndefined();
  expect(waiting()).toBe(false);
});

test('undo leaves a number or a note that somebody changed since', () => {
  L().addItem(listId, 'Flour');
  const done = addKitToList(listId, lasagna);
  L().setQuantity(listId, row('Flour')!.id, 7);
  done.undo();
  expect(row('Flour')!.quantity).toBe(7);
  expect(row('Flour')!.note).toBeUndefined();
});

test('99 is the most, and nothing to change is nothing added', () => {
  const water = kit('Water', [['Water', 99]]);
  L().addItem(listId, 'Water');
  expect(addKitToList(listId, water).count).toBe(1);
  expect(row('Water')!.quantity).toBe(99);
  expect(addKitToList(listId, water)).toMatchObject({ empty: false, count: 0 });
});

test('a crossed-off item comes back with the number and note of the kit, keeping what a person wrote', () => {
  const tacos = kit('Tacos', [['Flour', 5, '1 kg']]);
  addKitToList(listId, tacos);
  L().setNote(listId, row('Flour')!.id, `${row('Flour')!.note}\nfor Ana`);
  L().setChecked(listId, row('Flour')!.id, true);
  const before = row('Flour')!;

  const done = addKitToList(listId, lasagna);
  expect(done.raised).toEqual([]);
  expect(row('Flour')).toMatchObject({ checked: false, quantity: 2, note: 'for Ana\n500 g · Lasagna' });
  done.undo();
  expect(row('Flour')).toMatchObject({ checked: true, quantity: 5, note: before.note });
});

test('a kit that has the same name twice gives one row with both', () => {
  useKitsStore.setState((s) => ({
    kits: s.kits.map((k) =>
      k.name === 'Lasagna'
        ? { ...k, items: [...k.items, { ...k.items[0], id: 'twin', name: 'flour ', quantity: 3, note: 'fine' }] }
        : k
    ),
  }));
  addKitToList(listId, lasagna);
  expect(row('Flour')).toMatchObject({ quantity: 5, note: '500 g · Lasagna\nfine · Lasagna' });
});

test('a kit is waiting until all of it is crossed off, also after a restart', async () => {
  expect(waiting()).toBe(false);
  addKitToList(listId, lasagna);
  expect(waiting()).toBe(true);

  useKitAddsStore.setState({ adds: {} });
  await loadKitAdds();
  expect(waiting()).toBe(true);

  L().setChecked(listId, row('Flour')!.id, true);
  expect(waiting()).toBe(true);
  L().setChecked(listId, row('Milk')!.id, true);
  expect(waiting()).toBe(false);
});

test('undoing a second add leaves the first one waiting', () => {
  addKitToList(listId, lasagna);
  addKitToList(listId, lasagna).undo();
  expect(row('Flour')!.quantity).toBe(2);
  expect(waiting()).toBe(true);
});

test.each(['null', '[]', '{"x":3}', 'not json', '{"__proto__":{}}'])('saved memory that is %s does no harm', async (text) => {
  mockMeta.set('kitAdds', text);
  await loadKitAdds();
  expect(waiting()).toBe(false);
  addKitToList(listId, lasagna);
  expect(waiting()).toBe(true);
});

test('an empty kit adds nothing', () => {
  expect(addKitToList(listId, kit('Empty', []))).toMatchObject({ empty: true, count: 0 });
  expect(addKitToList(listId, 'no such kit')).toMatchObject({ empty: true });
});

test('a kit takes 100 items and then no more, except more of one it has', () => {
  const big = kit('Big', Array.from({ length: MAX_KIT_ITEMS }, (_, i) => [`item ${i}`, 1] as [string, number]));
  expect(K().addKitItem(big, 'one more')).toBe(false);
  expect(K().getKit(big)!.items).toHaveLength(MAX_KIT_ITEMS);
  expect(K().addKitItem(big, 'item 5')).toBe(true);
});

test('a kit note changes only when the words do', () => {
  const before = kitItem(lasagna, 'Flour');
  K().setKitItemNote(lasagna, before.id, ' 500 g ');
  expect(kitItem(lasagna, 'Flour')).toBe(before);
  K().setKitItemNote(lasagna, before.id, '');
  expect(kitItem(lasagna, 'Flour').note).toBeUndefined();
});
