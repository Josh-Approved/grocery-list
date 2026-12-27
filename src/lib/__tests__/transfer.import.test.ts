/**
 * What an import file is allowed to do (issue #21, follow-up to item 2).
 *
 * An import file is outside data: it may come from another person, another
 * version, or a text editor. Whatever is in it, importing adds usable lists
 * and kits or adds nothing. It never crashes, never pairs the phone with
 * anybody, and never brings in a record the app could not have made itself.
 *
 * Kits joining what is already on the phone (names that clash, importing the
 * same file twice) is covered through the Settings screen in
 * src/screens/__tests__/SettingsScreen.importExport.test.tsx.
 */

/** `picked` is the size the file picker reports: some pickers report none. */
const mockFile: { text: string; size: number; picked?: number } = { text: '', size: 0 };
jest.mock('expo-file-system/legacy', () => ({
  cacheDirectory: 'file:///cache/',
  readAsStringAsync: jest.fn(async () => mockFile.text),
  getInfoAsync: jest.fn(async (uri: string) => ({
    exists: true,
    isDirectory: false,
    size: mockFile.size,
    uri,
  })),
}));
jest.mock('expo-sharing', () => ({
  isAvailableAsync: jest.fn(async () => true),
  shareAsync: jest.fn(async () => {}),
}));
jest.mock('expo-document-picker', () => ({
  getDocumentAsync: jest.fn(async () => ({
    canceled: false,
    assets: [
      {
        uri: 'file:///picked/import.json',
        name: 'import.json',
        mimeType: 'application/json',
        size: mockFile.picked,
      },
    ],
  })),
}));

import { readFileSync } from 'fs';
import { join } from 'path';
import * as FileSystem from 'expo-file-system/legacy';
import { pickAndParseLists, type ImportFile } from '../transfer';
import { kitProblems, listProblems } from '../../qa/wellFormed';
import type { GroceryList } from '../../data/list';

async function importText(text: string, size = text.length): Promise<ImportFile> {
  mockFile.text = text;
  mockFile.size = size;
  mockFile.picked = size;
  return pickAndParseLists();
}
const importFile = (file: unknown) => importText(JSON.stringify(file));

const file = (lists: unknown[], more: object = {}) => ({
  app: 'grocery-list',
  version: 1,
  exportedAt: 1_790_000_000_000,
  lists,
  ...more,
});
const list = (items: unknown[], more: object = {}) => ({ name: 'Weekly shop', items, ...more });
const milk = { name: 'Milk', quantity: 2, category: 'Dairy & eggs', checked: false };

const names = (l: GroceryList) => l.items.map((it) => it.name);

beforeEach(() => {
  (FileSystem.readAsStringAsync as jest.Mock).mockClear();
});

describe('a file exported by 1.0.15 (no kits, still holding a sharing key)', () => {
  const old = () => readFileSync(join(__dirname, '../../../qa/compat/export-1.0.15.json'), 'utf8');

  test('imports every list with its live items, notes, quantities, aisles and check marks', async () => {
    const { lists } = await importText(old());
    expect(lists.map((l) => l.name)).toEqual(['Weekly shop (imported)', 'Party (imported)']);
    const live = lists[0].items.filter((it) =>
      ['Milk', 'Apples', 'Olives', 'Eggs'].includes(it.name)
    );
    expect(
      live.map(({ name, quantity, note, category, checked }) => [name, quantity, note, category, checked])
    ).toEqual([
      ['Milk', 2, undefined, 'Dairy & eggs', false],
      ['Apples', 1, 'The crisp green ones', 'Produce', false],
      ['Olives', 1, undefined, 'Deli', false],
      ['Eggs', 1, undefined, 'Dairy & eggs', true],
    ]);
    expect(lists[0].categoryOrder).toContain('Deli');
    expect(names(lists[1])).toEqual(['Crisps']);
  });

  test('never brings in the sharing key: an imported list is not shared', async () => {
    const text = old();
    const key = JSON.parse(text).lists[0].shareIdentity.secret as string;
    const { lists } = await importText(text);
    expect(lists.some((l) => l.shareIdentity)).toBe(false);
    expect(JSON.stringify(lists)).not.toContain(key);
  });

  test('gives everything fresh ids', async () => {
    const text = old();
    const before = [...text.matchAll(/"id": "([^"]+)"/g)].map((m) => m[1]);
    const { lists } = await importText(text);
    const after = lists.flatMap((l) => [l.id, ...l.items.map((it) => it.id)]);
    expect(after.filter((id) => before.includes(id))).toEqual([]);
    expect(new Set(after).size).toBe(after.length);
  });

  test('does not bring back items the person had deleted', async () => {
    const { lists } = await importText(old());
    expect(names(lists[0])).toEqual(['Milk', 'Apples', 'Olives', 'Eggs']);
  });
});

describe('whether anything was left out', () => {
  test('a file read in full, deleted items and all, says nothing was', async () => {
    const res = await importFile(file([list([milk, { ...milk, name: '', deletedAt: 5 }])], { kits: [{ name: 'Tacos', items: [] }] }));
    expect(res).toMatchObject({ outcome: 'read', leftOut: false });
  });

  test.each<[string, object]>([
    ['a list', file([null, list([milk])])],
    ['an item', file([list([milk, { name: 7 }])])],
    ['a kit', file([list([milk])], { kits: [{ name: 'Tacos' }] })],
    ['a kit item', file([list([milk])], { kits: [{ name: 'Tacos', items: ['Salsa'] }] })],
    ['the whole kits part', file([list([milk])], { kits: 'Tacos' })],
    ['a kits part of nothing', file([list([milk])], { kits: null })],
    ['an aisle order', file([list([milk], { categoryOrder: 'Deli' })])],
    ['a place in the aisle order', file([list([milk], { categoryOrder: ['Deli', 5] })])],
    ['an amount', file([list([{ ...milk, quantity: '6' }])])],
    ['an amount beyond the highest', file([list([{ ...milk, quantity: 995 }])])],
    ['a note', file([list([{ ...milk, note: { a: 1 } }])])],
    ['an aisle', file([list([{ ...milk, category: 5 }])])],
    ['a check mark', file([list([{ ...milk, checked: 'yes' }])])],
    ['a date', file([list([{ ...milk, addedAt: 'today' }])])],
    ['the date of a check mark', file([list([{ ...milk, checked: true, checkedAt: -5 }])])],
    ['an amount in a kit', file([list([milk])], { kits: [{ name: 'Tacos', items: [{ name: 'Salsa', quantity: 0.2 }] }] })],
    ['an aisle in a kit', file([list([milk])], { kits: [{ name: 'Tacos', items: [{ name: 'Salsa', category: [] }] }] })],
  ])('%s that makes no sense is reported', async (_label, f) => {
    const res = await importFile(f);
    expect(res).toMatchObject({ outcome: 'read', leftOut: true });
    expect(names(res.lists[0])).toEqual(['Milk']);
  });

  test('a damaged lists part is reported, and the kits still come in', async () => {
    const res = await importFile({ ...file([]), lists: { 0: list([milk]) }, kits: [{ name: 'Tacos', items: [] }] });
    expect(res).toMatchObject({ outcome: 'read', lists: [], leftOut: true });
    expect(res.kits.map((k) => k.name)).toEqual(['Tacos']);
  });

  test('fields older versions did not have, and dates from a fast clock, are not damage', async () => {
    const res = await importFile(
      file([list([{ name: 'Milk' }, { ...milk, note: null, addedAt: Date.now() + 1e9, checked: true, checkedAt: Date.now() + 1e9 }])])
    );
    expect(res).toMatchObject({ outcome: 'read', leftOut: false });
  });

  test('a file exported by 1.0.15 is read in full', async () => {
    const old = readFileSync(join(__dirname, '../../../qa/compat/export-1.0.15.json'), 'utf8');
    expect(await importText(old)).toMatchObject({ outcome: 'read', leftOut: false });
  });
});

describe('what a list keeps', () => {
  test('a custom aisle, its place in the order, and the items in it', async () => {
    const { lists } = await importFile(
      file([list([{ ...milk, category: 'Deli' }], { categoryOrder: ['Bakery', 'Deli', 'Produce'] })])
    );
    expect(lists[0].categoryOrder.slice(0, 3)).toEqual(['Bakery', 'Deli', 'Produce']);
    expect(lists[0].categoryOrder).toContain('Pantry');
    expect(lists[0].items[0].category).toBe('Deli');
  });

  test('when an item was crossed off, so it is not taken for last week', async () => {
    const checkedAt = Date.now() - 60_000;
    const { lists } = await importFile(
      file([list([{ ...milk, checked: true, checkedAt }, { ...milk, name: 'Eggs', checkedAt }])])
    );
    expect(lists[0].items.map((it) => [it.checked, it.checkedAt])).toEqual([
      [true, checkedAt],
      [false, undefined],
    ]);
  });
});

test('a note on a kit item comes along, and an older file without one is no damage', async () => {
  const items = [{ name: 'Beef', quantity: 1, category: 'Deli', note: '500 g' }, { name: 'Salsa', quantity: 1, category: 'Pantry' }];
  const res = await importFile(file([], { kits: [{ name: 'Tacos', items }] }));
  expect(res.kits[0].items.map((it) => it.note)).toEqual(['500 g', undefined]);
  expect(res.leftOut).toBe(false);
});

describe('names of imported lists', () => {
  const imported = async (inFile: string[], onPhone: string[] = []) => {
    mockFile.text = JSON.stringify(file(inFile.map((name) => list([milk], { name }))));
    mockFile.size = mockFile.text.length;
    return (await pickAndParseLists(onPhone)).lists.map((l) => l.name);
  };

  test('a name that already says so does not say it twice', async () => {
    expect(await imported(['Party (imported)', 'Shop (imported) (imported)'])).toEqual([
      'Party (imported)',
      'Shop (imported)',
    ]);
  });

  test('two in one file with the same name can be told apart', async () => {
    expect(await imported(['Party', 'party', 'Party (imported)'])).toEqual([
      'Party (imported)',
      'party (imported 2)',
      'Party (imported 3)',
    ]);
  });

  test('the same file again can be told apart from the first time', async () => {
    expect(await imported(['Party'], ['Party', 'Party (imported)'])).toEqual(['Party (imported 2)']);
  });
});

test('a file saved by an editor that adds a byte-order mark still opens', async () => {
  const { lists } = await importText('\uFEFF' + JSON.stringify(file([list([milk])])));
  expect(names(lists[0])).toEqual(['Milk']);
});

describe('entries that make no sense are skipped, the rest still imports', () => {
  test.each<[string, unknown]>([
    ['null', null],
    ['a number', 7],
    ['text', 'Weekly shop'],
    ['a list with no name', { items: [milk] }],
    ['a list whose name is a number', { name: 5, items: [milk] }],
    ['a list with no items', { name: 'Empty' }],
    ['a list whose items are text', { name: 'Odd', items: 'Milk' }],
  ])('a bad list entry: %s', async (_label, bad) => {
    const { lists } = await importFile(file([bad, list([milk])]));
    expect(lists.map((l) => l.name)).toEqual(['Weekly shop (imported)']);
    expect(names(lists[0])).toEqual(['Milk']);
  });

  test.each<[string, unknown]>([
    ['null', null],
    ['a number', 7],
    ['text', 'Eggs'],
    ['an item with no name', { quantity: 1 }],
    ['an item whose name is a number', { name: 5 }],
    ['an item with an empty name', { ...milk, name: '' }],
    ['an item whose name is only spaces', { ...milk, name: '   ' }],
  ])('a bad item entry: %s', async (_label, bad) => {
    const { lists } = await importFile(file([list([bad, milk])]));
    expect(names(lists[0])).toEqual(['Milk']);
  });

  test.each<[string, string]>([
    ['not JSON', 'Milk, eggs, bread'],
    ['empty', ''],
    ['cut off half way', '{"app":"grocery-list","lists":[{"name":"Week'],
    ['null', 'null'],
    ['a bare number', '42'],
    ['a bare list', '[]'],
    ['lists is not a list', '{"app":"grocery-list","version":1,"lists":{"name":"x"}}'],
    ['nested far too deep', '['.repeat(200_000) + ']'.repeat(200_000)],
  ])('a file that is %s adds nothing and does not crash', async (_label, text) => {
    const { outcome, lists, kits } = await importText(text);
    expect(outcome).toBe('unreadable');
    expect(lists).toEqual([]);
    expect(kits).toEqual([]);
  });
});

describe('what comes in is always something the app could have made', () => {
  // Written as text because JSON can carry 1e999, which reads back as Infinity.
  test.each<[string, string]>([
    ['a huge quantity', '"quantity":1e9'],
    ['an infinite quantity', '"quantity":1e999'],
    ['a fraction below one', '"quantity":0.4'],
    ['a negative quantity', '"quantity":-3'],
    ['a quantity as text', '"quantity":"12"'],
    ['an added date far in the future', '"addedAt":1e300'],
    ['an infinite added date', '"addedAt":1e999'],
    ['a negative added date', '"addedAt":-5'],
    ['a note that is a record', '"note":{"a":1}'],
    ['an aisle that is a record', '"category":{"a":1}'],
    ['a check mark as text', '"checked":"yes"'],
  ])('%s', async (_label, field) => {
    const { lists } = await importText(
      `{"app":"grocery-list","version":1,"lists":[{"name":"Weekly shop","items":[{"name":"Milk",${field}}]}]}`
    );
    expect(names(lists[0])).toEqual(['Milk']);
    expect(lists.flatMap(listProblems)).toEqual([]);
  });

  test('a list whose name is only spaces gets a usable name', async () => {
    const { lists } = await importFile(file([list([milk], { name: '   ' })]));
    for (const l of lists) expect(l.name.replace('(imported)', '').trim()).not.toBe('');
  });

  test('an aisle repeated in the file appears once', async () => {
    const { lists } = await importFile(
      file([list([milk], { categoryOrder: ['Deli', 'Deli', 5, null, ' ', 'Produce'] })])
    );
    const order = lists[0].categoryOrder;
    expect(order.filter((c) => c === 'Deli')).toHaveLength(1);
    expect(new Set(order).size).toBe(order.length);
  });

  test('a file cannot plant fields through special names', async () => {
    const { lists } = await importText(
      '{"app":"grocery-list","version":1,"__proto__":{"planted":1},"lists":[{"name":"Weekly shop","__proto__":{"planted":1},"constructor":{"prototype":{"planted":1}},"items":[{"name":"Milk","__proto__":{"planted":1}}]}]}'
    );
    expect(names(lists[0])).toEqual(['Milk']);
    expect(({} as { planted?: number }).planted).toBeUndefined();
    expect((lists[0] as unknown as { planted?: number }).planted).toBeUndefined();
    expect((lists[0].items[0] as unknown as { planted?: number }).planted).toBeUndefined();
  });

  test('kits in the file never arrive damaged', async () => {
    const { kits } = await importText(
      '{"app":"grocery-list","version":2,"lists":[],"kits":[null,7,"x",{"name":5,"items":[]},{"name":"No items"},' +
        '{"name":"Taco night","items":[null,{"name":""},{"name":"Salsa","quantity":1e999,"category":{}}]}]}'
    );
    expect(kits.flatMap(kitProblems)).toEqual([]);
  });
});

describe('size', () => {
  test('thousands of real entries import', async () => {
    const items = Array.from({ length: 3000 }, (_, i) => ({ ...milk, name: `Item ${i}` }));
    const { lists } = await importFile(
      file([list(items), ...Array.from({ length: 200 }, (_, i) => list([milk], { name: `List ${i}` }))])
    );
    expect(lists).toHaveLength(201);
    expect(lists[0].items).toHaveLength(3000);
  });

  test('a file with more entries than anyone has is turned away whole', async () => {
    const res = await importFile(file(Array.from({ length: 5000 }, () => list([milk]))));
    expect(res).toMatchObject({ outcome: 'unreadable', lists: [], kits: [] });
  });

  test('text is never shortened, however long', async () => {
    const long = '\u{1F34B} of a very long recipe. '.repeat(20_000).trim();
    const { lists, kits, leftOut } = await importFile(
      file([list([{ ...milk, name: long, note: long, category: long }], { name: long, categoryOrder: [long] })], {
        kits: [{ name: long, items: [{ name: long, category: long }] }],
      })
    );
    const [item] = lists[0].items;
    const kitItem = kits[0].items[0];
    const kept = [item.name, item.note, item.category, lists[0].categoryOrder[0], kits[0].name, kitItem.name, kitItem.category];
    // Compared as true or false, so a failure does not print all of it.
    expect(kept.map((s) => s === long)).toEqual(kept.map(() => true));
    expect(lists[0].name === `${long} (imported)`).toBe(true);
    expect(leftOut).toBe(false);
  });

  test('half a character, which nothing can save, is dropped', async () => {
    const { lists } = await importText(
      '{"app":"grocery-list","version":1,"lists":[{"name":"Shop","items":[{"name":"Milk\\ud83c","note":"\\udf4bblue\\u0000"}]}]}'
    );
    expect(lists[0].items[0]).toMatchObject({ name: 'Milk', note: 'blue' });
  });

  test('a file of hundreds of megabytes is turned away without being read', async () => {
    const { outcome, lists } = await importText(JSON.stringify(file([list([milk])])), 600 * 1024 * 1024);
    expect(FileSystem.readAsStringAsync).not.toHaveBeenCalled();
    expect(outcome).toBe('unreadable');
    expect(lists).toEqual([]);
  });

  test('and so is one whose size only the disk knows', async () => {
    mockFile.text = JSON.stringify(file([list([milk])]));
    mockFile.size = 600 * 1024 * 1024;
    mockFile.picked = undefined;
    const { outcome } = await pickAndParseLists();
    expect(FileSystem.readAsStringAsync).not.toHaveBeenCalled();
    expect(outcome).toBe('unreadable');
  });
});
