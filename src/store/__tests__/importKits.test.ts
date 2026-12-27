/**
 * Adding kits from an import file. Whatever is in the file, the kits already
 * on the phone stay exactly as they are; a kit that is here already is not
 * added again; and any other arrives under a name that can be told apart.
 */
jest.mock('../db', () => ({
  loadAllKits: jest.fn(async () => []),
  saveKit: jest.fn(async () => {}),
}));

import { saveKit } from '../db';
import { useKitsStore } from '../kits';
import { makeKit, makeKitItem, visibleKits, type Kit } from '../../data/kit';

type Row = [name: string, quantity?: number, aisle?: string];
const kit = (name: string, ...rows: Row[]): Kit => ({
  ...makeKit(name),
  items: rows.map(([n, q = 1, aisle = 'Pantry']) => makeKitItem(n, 'en', aisle, q)),
});
const tacos = (name = 'Taco night') => kit(name, ['Salsa', 2], ['Tortillas', 1, 'Bakery']);

const store = () => useKitsStore.getState();
const live = () => visibleKits(store().kits);
const names = () => live().map((k) => k.name);
const importKits = (...kits: Kit[]) => store().importKits(kits);

beforeEach(() => {
  useKitsStore.setState({ kits: [], hydrated: true });
  jest.clearAllMocks();
});

/** Runs an import and proves nothing that was here changed, on screen or on disk. */
function importLeavingTheRestAlone(...kits: Kit[]) {
  const before = store().kits;
  const copy = JSON.stringify(before);
  const result = importKits(...kits);
  expect(JSON.stringify(before)).toBe(copy);
  for (const k of before) expect(store().kits).toContain(k);
  const saved = (saveKit as jest.Mock).mock.calls.map(([k]) => (k as Kit).id);
  expect(saved.filter((id) => before.some((k) => k.id === id))).toEqual([]);
  expect(saved).toHaveLength(result.added);
  return result;
}

test('kits arrive with their names, in the order of the file', () => {
  expect(importLeavingTheRestAlone(tacos(), kit('Curry', ['Rice']))).toEqual({ added: 2, alreadyHere: 0 });
  expect(names()).toEqual(['Taco night', 'Curry']);
});

test('ids are always new, even when the file reuses one from this phone', () => {
  const mine = tacos('Mine');
  useKitsStore.setState({ kits: [mine] });
  const theirs = { ...kit('Theirs', ['Rice']), id: mine.id };
  importLeavingTheRestAlone(theirs);
  const added = live().find((k) => k.name === 'Theirs')!;
  expect(added.id).not.toBe(mine.id);
  expect(added.items[0].id).not.toBe(theirs.items[0].id);
});

test('the same file a second time adds nothing', () => {
  const inFile = () => [tacos(), kit('Curry', ['Rice']), kit('Empty'), kit('Taco night', ['Beans'])];
  importKits(...inFile());
  const first = store().kits;
  expect(importKits(...inFile())).toEqual({ added: 0, alreadyHere: 4 });
  expect(store().kits).toEqual(first);
});

test('"already here" ignores order, capitals and an "(imported)" in the name', () => {
  useKitsStore.setState({ kits: [tacos('taco night (imported)')] });
  const same = kit('Taco Night', ['tortillas', 1, 'Bakery'], ['SALSA', 2]);
  expect(importLeavingTheRestAlone(same)).toEqual({ added: 0, alreadyHere: 1 });
});

test.each<[string, Kit]>([
  ['another quantity', kit('Taco night', ['Salsa', 3], ['Tortillas', 1, 'Bakery'])],
  ['another aisle', kit('Taco night', ['Salsa', 2], ['Tortillas', 1, 'Tortilleria'])],
  ['one more item', kit('Taco night', ['Salsa', 2], ['Tortillas', 1, 'Bakery'], ['Limes'])],
  ['the same item twice', kit('Taco night', ['Salsa', 2], ['Salsa', 2], ['Tortillas', 1, 'Bakery'])],
  ['no items', kit('Taco night')],
])('a kit of the same name with %s is added next to the one here', (_label, other) => {
  useKitsStore.setState({ kits: [tacos()] });
  expect(importLeavingTheRestAlone(other)).toEqual({ added: 1, alreadyHere: 0 });
  expect(names()).toEqual(['Taco night (imported)', 'Taco night']);
});

test('a kit edited here since the export keeps the edits, and the old copy is added once', () => {
  importKits(tacos());
  const mine = store().kits[0];
  store().addKitItem(mine.id, 'Limes');
  jest.clearAllMocks();
  expect(importLeavingTheRestAlone(tacos())).toEqual({ added: 1, alreadyHere: 0 });
  expect(names()).toEqual(['Taco night (imported)', 'Taco night']);
  expect(importKits(tacos())).toEqual({ added: 0, alreadyHere: 1 });
});

test('an item deleted here counts as an edit, not as still being there', () => {
  importKits(tacos());
  store().deleteKitItem(store().kits[0].id, store().kits[0].items[0].id);
  expect(importKits(tacos())).toEqual({ added: 1, alreadyHere: 0 });
});

test('a kit deleted here comes back as a new kit, and the delete still stands', () => {
  importKits(tacos());
  const gone = store().kits[0].id;
  store().deleteKit(gone);
  jest.clearAllMocks();
  importLeavingTheRestAlone(tacos());
  expect(names()).toEqual(['Taco night']);
  expect(store().kits.find((k) => k.id === gone)!.deletedAt).toEqual(expect.any(Number));
});

test('a file from a phone with several shared lists brings each kit once', () => {
  const twice = (): Kit[] => [tacos(), kit('Soup', ['Leek'])];
  expect(useKitsStore.getState().importKits([...twice(), ...twice()])).toEqual({ added: 2, alreadyHere: 0 });
  expect(names()).toEqual(['Taco night', 'Soup']);
  expect(useKitsStore.getState().importKits([...twice(), ...twice()])).toEqual({ added: 0, alreadyHere: 2 });
  expect(names()).toEqual(['Taco night', 'Soup']);
});

test('kits in one file with the same name can all be told apart', () => {
  importKits(tacos(), kit('taco night', ['Beans']), kit('Taco night (imported)', ['Rice']), kit('Taco night', ['Corn']));
  expect(names()).toEqual([
    'Taco night',
    'taco night (imported)',
    'Taco night (imported 2)',
    'Taco night (imported 3)',
  ]);
});

test('an "(imported)" name that is free is kept as it is', () => {
  importKits(tacos('Taco night (imported)'));
  expect(names()).toEqual(['Taco night (imported)']);
});
