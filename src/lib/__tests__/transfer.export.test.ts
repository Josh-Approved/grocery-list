/**
 * What leaves the phone in an export file (issue #21, item 2).
 *
 * An export is a file a person hands to somebody else or leaves in a cloud
 * folder, so it may hold the list and nothing that opens the list. The rule
 * tested here is "only named fields leave": a field the export doesn't know
 * about stays on the phone, whatever it is called and wherever it sits.
 *
 * The file also has to open on phones that haven't updated, so it is read back
 * with the importer exactly as 1.0.15 shipped it (qa/compat).
 */

const mockFiles = new Map<string, string>();
const mockShared: string[] = [];
let mockPicked: string | null = null;
jest.mock('expo-file-system/legacy', () => ({
  cacheDirectory: 'file:///cache/',
  writeAsStringAsync: jest.fn(async (uri: string, body: string) => {
    mockFiles.set(uri, body);
  }),
  readAsStringAsync: jest.fn(async (uri: string) => mockFiles.get(uri)),
  getInfoAsync: jest.fn(async (uri: string) => ({
    exists: mockFiles.has(uri),
    isDirectory: false,
    size: (mockFiles.get(uri) ?? '').length,
    uri,
  })),
  deleteAsync: jest.fn(async (uri: string) => {
    mockFiles.delete(uri);
  }),
}));
jest.mock('expo-sharing', () => ({
  isAvailableAsync: jest.fn(async () => true),
  // Read the file at the moment it is handed over: that is what leaves.
  shareAsync: jest.fn(async (uri: string) => {
    mockShared.push(mockFiles.get(uri) as string);
  }),
}));
jest.mock('expo-document-picker', () => ({
  getDocumentAsync: jest.fn(async () =>
    mockPicked == null
      ? { canceled: true, assets: null }
      : {
          canceled: false,
          assets: [
            {
              uri: mockPicked,
              name: 'export.json',
              mimeType: 'application/json',
              size: (mockFiles.get(mockPicked) ?? '').length,
            },
          ],
        }
  ),
}));

import { exportLists } from '../transfer';
import { pickAndParseLists as pickAndParseLists1015 } from '../../../qa/compat/transfer-1.0.15';
import { newSecret } from '../../sync/crypto';
import { makeItem, makeList, type GroceryList } from '../../data/list';
import { makeKit, makeKitItem, type Kit } from '../../data/kit';

const SECRET = newSecret();

function sharedList(): GroceryList {
  const list = makeList('Weekly shop');
  list.items = [
    { ...makeItem('Milk', 'en', 'Dairy & eggs'), quantity: 2, note: 'The blue one' },
    { ...makeItem('Olives', 'en', 'Deli'), checked: true, checkedAt: Date.now() },
  ];
  list.categoryOrder = ['Deli', ...list.categoryOrder];
  list.shareIdentity = { secret: SECRET, createdAt: Date.now() };
  return list;
}

function tacoKit(): Kit {
  const kit = makeKit('Taco night');
  kit.items = [
    makeKitItem('Taco shells', 'en', 'Pantry', 2),
    { ...makeKitItem('Salsa', 'en', 'Pantry'), note: 'The hot one', noteAt: 5, noteOf: 'x' },
  ];
  return kit;
}

async function exportedText(lists: GroceryList[], kits: Kit[] = []): Promise<string> {
  await exportLists(lists, kits);
  expect(mockShared).toHaveLength(1);
  return mockShared[0];
}

/** Every key name used anywhere in a parsed file. */
function allKeys(v: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(v)) v.forEach((x) => allKeys(x, out));
  else if (v && typeof v === 'object')
    for (const [k, x] of Object.entries(v)) {
      out.add(k);
      allKeys(x, out);
    }
  return out;
}

beforeEach(() => {
  mockFiles.clear();
  mockShared.length = 0;
  mockPicked = null;
});

describe('the key to a shared list never leaves in an export', () => {
  test('the file does not contain the key', async () => {
    expect(await exportedText([sharedList()])).not.toContain(SECRET);
  });

  test('the file has no sharing identity, at any depth', async () => {
    const keys = allKeys(JSON.parse(await exportedText([sharedList()])));
    expect([...keys].filter((k) => /secret|identity/i.test(k))).toEqual([]);
  });

  test('a field the export does not know about stays on the phone', async () => {
    const list = sharedList() as GroceryList & { someLaterField?: string };
    list.someLaterField = 'stays-here-list';
    (list.items[0] as unknown as { someLaterField?: string }).someLaterField = 'stays-here-item';
    const kit = tacoKit() as Kit & { someLaterField?: string };
    kit.someLaterField = 'stays-here-kit';
    (kit.items[0] as unknown as { someLaterField?: string }).someLaterField = 'stays-here-kit-item';

    expect(await exportedText([list], [kit])).not.toContain('stays-here');
  });
});

describe('only these fields are in the file', () => {
  // Written out in full so that adding one is a decision, not a side effect.
  test('at each level', async () => {
    const list = sharedList();
    list.items[1].checkedAt = Date.now();
    const file = JSON.parse(await exportedText([list], [tacoKit()]));
    const fields = (records: object[]) => [...new Set(records.flatMap((r) => Object.keys(r)))].sort();
    expect(fields([file])).toEqual(['app', 'exportedAt', 'kits', 'lists', 'version']);
    expect(fields(file.lists)).toEqual(['categoryOrder', 'items', 'name']);
    expect(fields(file.lists[0].items)).toEqual([
      'addedAt',
      'category',
      'checked',
      'checkedAt',
      'name',
      'note',
      'quantity',
    ]);
    expect(fields(file.kits)).toEqual(['items', 'name']);
    expect(fields(file.kits[0].items)).toEqual(['category', 'name', 'note', 'quantity']);
  });
});

describe('the export holds what the person has now', () => {
  test('lists go out with names, quantities, notes, aisles and check marks', async () => {
    const file = JSON.parse(await exportedText([sharedList()]));
    expect(file.lists).toHaveLength(1);
    expect(file.lists[0].name).toBe('Weekly shop');
    expect(file.lists[0].categoryOrder[0]).toBe('Deli');
    expect(file.lists[0].items).toEqual([
      expect.objectContaining({
        name: 'Milk',
        quantity: 2,
        note: 'The blue one',
        category: 'Dairy & eggs',
        checked: false,
      }),
      expect.objectContaining({ name: 'Olives', category: 'Deli', checked: true }),
    ]);
  });

  test('kits go out too, with names, quantities and aisles', async () => {
    const file = JSON.parse(await exportedText([sharedList()], [tacoKit()]));
    expect(file.kits).toHaveLength(1);
    expect(file.kits[0].name).toBe('Taco night');
    expect(file.kits[0].items).toEqual([
      expect.objectContaining({ name: 'Taco shells', quantity: 2, category: 'Pantry' }),
      expect.objectContaining({ name: 'Salsa', quantity: 1, category: 'Pantry' }),
    ]);
  });

  test('a deleted item is not in the file', async () => {
    const list = sharedList();
    list.items.push({ ...makeItem('Birthday present'), deletedAt: Date.now() });
    const text = await exportedText([list]);
    expect(text).not.toContain('Birthday present');
    expect(JSON.parse(text).lists[0].items).toHaveLength(2);
  });

  test('a deleted kit, and a deleted item in a kit, are not in the file', async () => {
    const kept = tacoKit();
    kept.items.push({ ...makeKitItem('Old idea'), deletedAt: Date.now() });
    const gone: Kit = { ...makeKit('Deleted kit'), deletedAt: Date.now() };
    const text = await exportedText([], [kept, gone]);
    expect(text).not.toContain('Old idea');
    expect(text).not.toContain('Deleted kit');
    expect(JSON.parse(text).kits).toHaveLength(1);
  });
});

describe('a phone still on 1.0.15 can open the file', () => {
  test('the envelope keeps its shape', async () => {
    const file = JSON.parse(await exportedText([sharedList()], [tacoKit()]));
    expect(file.app).toBe('grocery-list');
    expect(typeof file.version).toBe('number');
    expect(typeof file.exportedAt).toBe('number');
    expect(Array.isArray(file.lists)).toBe(true);
  });

  test("1.0.15's own importer reads the lists back", async () => {
    await exportLists([sharedList()], [tacoKit()]);
    mockPicked = [...mockFiles.keys()][0];
    const [list, ...rest] = await pickAndParseLists1015();
    expect(rest).toEqual([]);
    expect(list.name).toBe('Weekly shop (imported)');
    expect(list.shareIdentity).toBeUndefined();
    expect(list.categoryOrder[0]).toBe('Deli');
    expect(
      list.items.map(({ name, quantity, note, category, checked }) => ({
        name,
        quantity,
        note,
        category,
        checked,
      }))
    ).toEqual([
      { name: 'Milk', quantity: 2, note: 'The blue one', category: 'Dairy & eggs', checked: false },
      { name: 'Olives', quantity: 1, note: undefined, category: 'Deli', checked: true },
    ]);
  });
});
