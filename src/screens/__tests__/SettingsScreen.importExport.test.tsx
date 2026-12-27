/**
 * Export and import as the person meets them (issue #21, item 2).
 *
 * The rows in Settings, with the real file code and the real stores behind
 * them; only the file system, the share sheet and the file picker are
 * stand-ins. What is exported holds the kits as well as the lists. What is
 * imported is added next to what is already on the phone and never changes it,
 * and the line under the rows says what happened.
 */

import React from 'react';
import { cleanup, render, screen, userEvent, waitFor } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

const METRICS = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};

const mockDisk = { written: '', picked: '', cancel: false };
jest.mock('expo-file-system/legacy', () => ({
  cacheDirectory: 'file:///cache/',
  writeAsStringAsync: jest.fn(async (_uri: string, text: string) => {
    mockDisk.written = text;
  }),
  readAsStringAsync: jest.fn(async () => mockDisk.picked),
  getInfoAsync: jest.fn(async (uri: string) => ({
    exists: true,
    isDirectory: false,
    size: mockDisk.picked.length,
    uri,
  })),
}));
jest.mock('expo-sharing', () => ({
  isAvailableAsync: jest.fn(async () => true),
  shareAsync: jest.fn(async () => {}),
}));
jest.mock('expo-document-picker', () => ({
  getDocumentAsync: jest.fn(async () =>
    mockDisk.cancel
      ? { canceled: true, assets: null }
      : {
          canceled: false,
          assets: [
            {
              uri: 'file:///picked/import.json',
              name: 'import.json',
              mimeType: 'application/json',
              size: mockDisk.picked.length,
            },
          ],
        }
  ),
}));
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
  loadAllLists: jest.fn(async () => []),
  saveList: jest.fn(async () => {}),
  deleteListFromDb: jest.fn(async () => {}),
  putTombstone: jest.fn(async () => {}),
  removeTombstone: jest.fn(async () => {}),
  getSyncMeta: jest.fn(async () => null),
  setSyncMeta: jest.fn(async () => {}),
  loadAllKits: jest.fn(async () => []),
  saveKit: jest.fn(async () => {}),
  getAppSetting: jest.fn(async () => null),
  setAppSetting: jest.fn(async () => {}),
}));
jest.mock('../../components/TipJarSheet', () => ({ __esModule: true, default: () => null }));
jest.mock('../../feedback/FeedbackProvider', () => ({ useFeedback: () => ({ open: jest.fn() }) }));

import SettingsScreen from '../SettingsScreen';
import { useListsStore } from '../../store/lists';
import { useKitsStore } from '../../store/kits';
import { saveKit } from '../../store/db';
import { kitProblems } from '../../qa/wellFormed';
import { makeItem, makeList, type GroceryList } from '../../data/list';
import { makeKit, makeKitItem, type Kit } from '../../data/kit';
import { resetToBaseStrings, setLocaleStrings, t } from '../../i18n';
import { LOCALES } from '../../i18n/locales';

const lists = () => useListsStore.getState().lists;
const kits = () => useKitsStore.getState().kits;
const contents = (k: Kit) => k.items.map((it) => [it.name, it.quantity, it.category]);

function listOf(name: string, ...items: string[]): GroceryList {
  return { ...makeList(name), items: items.map((n) => makeItem(n)) };
}
function kitOf(name: string, ...items: [string, number, string][]): Kit {
  return { ...makeKit(name), items: items.map(([n, q, c]) => makeKitItem(n, 'en', c, q)) };
}
const tacos = () => kitOf('Taco night', ['Salsa', 2, 'Pantry'], ['Tortillas', 1, 'Bakery']);

async function open() {
  await cleanup();
  await render(
    <SafeAreaProvider initialMetrics={METRICS}>
      <SettingsScreen
        /* eslint-disable @typescript-eslint/no-explicit-any */
        navigation={{ navigate: jest.fn(), goBack: jest.fn() } as any}
        route={{ params: {} } as any}
        /* eslint-enable @typescript-eslint/no-explicit-any */
      />
    </SafeAreaProvider>
  );
  return userEvent.setup();
}

/** Press Export and return the file that went to the share sheet. */
async function exportFile(): Promise<{ lists: GroceryList[]; kits?: Kit[] }> {
  mockDisk.written = '';
  const user = await open();
  await user.press(screen.getByRole('button', { name: /^export/i }));
  await waitFor(() => expect(mockDisk.written).not.toBe(''));
  return JSON.parse(mockDisk.written);
}

const texts = () => screen.queryAllByText(/./).map((n) => String(n.props.children));

/** Press Import with this file picked; returns the line the person is shown. */
async function importFile(file: unknown): Promise<string> {
  mockDisk.picked = typeof file === 'string' ? file : JSON.stringify(file);
  const user = await open();
  const before = texts();
  await user.press(screen.getByRole('button', { name: t('settings.importLists') }));
  await waitFor(() => expect(texts().length).toBeGreaterThan(before.length));
  return texts().find((line) => !before.includes(line))!;
}

const file = (over: object) => ({ app: 'grocery-list', version: 2, exportedAt: Date.now(), lists: [], ...over });

beforeEach(() => {
  mockDisk.cancel = false;
  useListsStore.setState({ lists: [], hydrated: true });
  useKitsStore.setState({ kits: [], hydrated: true });
  jest.clearAllMocks();
});
afterEach(cleanup);

describe('export', () => {
  test('a long note and a long name come back whole, and nothing is said to be missing', async () => {
    const note = 'Recipe step. '.repeat(1_000).trim();
    const name = 'A pasted shopping list, '.repeat(30).trim();
    const list = listOf('Weekly shop', name);
    list.items[0].note = note;
    useListsStore.setState({ lists: [list] });
    const out = await exportFile();
    useListsStore.setState({ lists: [] });
    expect(await importFile(out)).toBe('Added 1 list.');
    expect(lists()[0].items[0]).toMatchObject({ name, note });
  });

  test('the file holds the kits as well as the lists', async () => {
    useListsStore.setState({ lists: [listOf('Weekly shop', 'Milk')] });
    useKitsStore.setState({ kits: [tacos()] });
    const out = await exportFile();
    expect(out.lists.map((l) => l.name)).toEqual(['Weekly shop']);
    expect(out.kits?.map((k) => [k.name, contents(k)])).toEqual([['Taco night', contents(tacos())]]);
  });
});

describe('import', () => {
  test('lists and kits come back on an empty phone', async () => {
    useListsStore.setState({ lists: [listOf('Weekly shop', 'Milk', 'Eggs')] });
    useKitsStore.setState({ kits: [tacos()] });
    const out = await exportFile();
    useListsStore.setState({ lists: [] });
    useKitsStore.setState({ kits: [] });

    await importFile(out);

    expect(lists().map((l) => l.items.map((it) => it.name))).toEqual([['Milk', 'Eggs']]);
    expect(kits().map(contents)).toEqual([contents(tacos())]);
    expect(saveKit).toHaveBeenCalledWith(expect.objectContaining({ id: kits()[0].id }));
  });

  test('a kit gets a new id, and one already here is left exactly as it was', async () => {
    const mine = { ...tacos(), name: 'Mine' };
    useKitsStore.setState({ kits: [mine] });
    // The same id with other contents and a later date: a sync would take it.
    const theirs = { ...kitOf('Theirs', ['Rice', 1, 'Pantry']), id: mine.id, updatedAt: Date.now() + 60_000 };

    await importFile(file({ kits: [theirs] }));

    expect(kits().find((k) => k.id === mine.id)).toEqual(mine);
    const added = kits().filter((k) => k.id !== mine.id);
    expect(added.map(contents)).toEqual([contents(theirs)]);
    expect(added[0].items[0].id).not.toBe(theirs.items[0].id);
  });

  test('a kit that is already here, item for item, is not added again', async () => {
    useKitsStore.setState({ kits: [tacos()] });
    const same = tacos();
    same.items.reverse();
    await importFile(file({ lists: [listOf('Party', 'Crisps')], kits: [same] }));
    expect(lists()).toHaveLength(1);
    expect(kits()).toHaveLength(1);
  });

  test('importing the same file twice adds its kits once', async () => {
    const f = file({ kits: [tacos(), kitOf('Curry', ['Rice', 1, 'Pantry'])] });
    await importFile(f);
    const first = kits().map((k) => k.name).sort();
    await importFile(f);
    expect(first).toHaveLength(2);
    expect(kits().map((k) => k.name).sort()).toEqual(first);
  });

  test('a different kit with a name already in use is told apart', async () => {
    const mine = tacos();
    useKitsStore.setState({ kits: [mine] });
    await importFile(file({ kits: [kitOf('Taco night', ['Beans', 1, 'Pantry'])] }));
    expect(kits().map((k) => k.name).sort()).toEqual(['Taco night', 'Taco night (imported)']);
    expect(kits().find((k) => k.id === mine.id)).toEqual(mine);
  });

  test('a kit deleted on this phone can be brought back from a file', async () => {
    const f = file({ kits: [tacos()] });
    useKitsStore.setState({ kits: [{ ...tacos(), deletedAt: Date.now() }] });
    await importFile(f);
    expect(kits().filter((k) => k.deletedAt == null).map(contents)).toEqual([contents(tacos())]);
  });

  test('damaged kits are left out or repaired, and the good ones arrive', async () => {
    const good = tacos();
    await importFile(
      file({
        kits: [
          null,
          5,
          'Taco night',
          {},
          { name: 'No items' },
          { name: { a: 1 }, items: [] },
          { name: 'Deleted', items: [], deletedAt: 5 },
          {
            name: 'Odd amounts',
            items: [null, 7, {}, { name: 5 }, { name: 'Rice', quantity: 1e9 }, { name: 'Oil', quantity: -1, category: {} }],
          },
          good,
        ],
      })
    );
    expect(kits().map((k) => k.name)).toEqual(expect.arrayContaining(['Taco night']));
    expect(kits().map((k) => k.name)).not.toContain('Deleted');
    expect(kits().flatMap(kitProblems)).toEqual([]);
  });

  test('lists already here are left exactly as they were', async () => {
    const mine = listOf('Weekly shop', 'Milk');
    useListsStore.setState({ lists: [mine] });
    await importFile(file({ version: 1, lists: [{ ...mine, items: [] }] }));
    expect(lists().find((l) => l.id === mine.id)).toEqual(mine);
    expect(lists()).toHaveLength(2);
  });
});

describe('the line that says what happened', () => {
  test('counts the lists that were added', async () => {
    expect(await importFile(file({ version: 1, lists: [listOf('A'), listOf('B')] }))).toMatch(/2/);
  });

  test('counts the kits that were added', async () => {
    const line = await importFile(
      file({ kits: [tacos(), kitOf('B', ['Rice', 1, 'Pantry']), kitOf('C', ['Eggs', 6, 'Dairy & eggs'])] })
    );
    expect(line).toMatch(/3/);
    expect(line).toMatch(/kit/i);
  });

  test('a file that cannot be read is not reported the same way as an empty one', async () => {
    const empty = await importFile(file({}));
    const unreadable = await importFile('this is not an export');
    expect(unreadable).not.toBe(empty);
  });

  test('a file whose kits are all here already is not reported as unreadable or empty', async () => {
    useKitsStore.setState({ kits: [tacos()] });
    const empty = await importFile(file({}));
    const unreadable = await importFile('this is not an export');
    const allHere = await importFile(file({ kits: [tacos()] }));
    expect(allHere).not.toBe(empty);
    expect(allHere).not.toBe(unreadable);
  });
});

/** What each import in the table does to a phone that has one kit, "Curry". */
const curry = () => kitOf('Curry', ['Rice', 1, 'Pantry']);
const soup = () => kitOf('Soup', ['Leek', 1, 'Produce']);
const IMPORTS: Record<string, () => unknown> = {
  'one list': () => file({ lists: [listOf('A', 'Milk')] }),
  'two lists': () => file({ lists: [listOf('A', 'Milk'), listOf('B')] }),
  'one kit': () => file({ kits: [tacos()] }),
  'two kits': () => file({ kits: [tacos(), kitOf('C')] }),
  'one of each': () => file({ lists: [listOf('A')], kits: [tacos()] }),
  'a list, two new kits and one that is here': () =>
    file({ lists: [listOf('A')], kits: [tacos(), kitOf('C'), curry()] }),
  'two lists and two kits that are here': () =>
    file({ lists: [listOf('A'), listOf('B')], kits: [curry(), soup()] }),
  'only a kit that is here': () => file({ kits: [curry()] }),
  'a kit that is here and a damaged one': () => file({ kits: [curry(), 7] }),
  'a list with a damaged item': () => file({ lists: [{ name: 'A', items: [7] }] }),
  'a list and a kits part that is damaged': () => file({ lists: [listOf('A', 'Milk')], kits: 'broken' }),
  'a kit and a lists part that is damaged': () => file({ lists: 'broken', kits: [tacos()] }),
  'a kit that is here and a lists part that is damaged': () => file({ lists: 'broken', kits: [curry()] }),
  'a list with an amount that is not a number': () => file({ lists: [{ name: 'A', items: [{ name: 'Eggs', quantity: 'six' }] }] }),
  'nothing but damage': () => file({ lists: [7] }),
  'no lists and a kits part that is damaged': () => file({ kits: 'broken' }),
  'no lists or kits': () => file({}),
  'something else': () => 'this is not an export',
};

const ENGLISH: [keyof typeof IMPORTS, string][] = [
  ['one list', 'Added 1 list.'],
  ['two lists', 'Added 2 lists.'],
  ['one kit', 'Added 1 kit.'],
  ['two kits', 'Added 2 kits.'],
  ['one of each', 'Added 1 list and 1 kit.'],
  [
    'a list, two new kits and one that is here',
    'Added 1 list and 2 kits.\n1 kit was already in the app.',
  ],
  ['two lists and two kits that are here', 'Added 2 lists.\n2 kits were already in the app.'],
  ['only a kit that is here', 'Everything in that file is already in the app.'],
  [
    'a kit that is here and a damaged one',
    "1 kit was already in the app.\nPart of the file couldn't be read, so it was left out.",
  ],
  [
    'a list with a damaged item',
    "Added 1 list.\nPart of the file couldn't be read, so it was left out.",
  ],
  ['a list and a kits part that is damaged', "Added 1 list.\nPart of the file couldn't be read, so it was left out."],
  ['a kit and a lists part that is damaged', "Added 1 kit.\nPart of the file couldn't be read, so it was left out."],
  ['a kit that is here and a lists part that is damaged', "1 kit was already in the app.\nPart of the file couldn't be read, so it was left out."],
  ['a list with an amount that is not a number', "Added 1 list.\nPart of the file couldn't be read, so it was left out."],
  ['nothing but damage', "Couldn't read that file."],
  ['no lists and a kits part that is damaged', "Couldn't read that file."],
  ['no lists or kits', 'There are no lists or kits in that file.'],
  ['something else', "Couldn't read that file."],
];

describe('the words, exactly', () => {
  beforeEach(() => useKitsStore.setState({ kits: [curry(), soup()] }));
  afterEach(resetToBaseStrings);

  test.each(ENGLISH)('%s', async (what, line) => {
    expect(await importFile(IMPORTS[what]())).toBe(line);
  });

  test('closing the file picker adds nothing and says so', async () => {
    mockDisk.cancel = true;
    expect(await importFile(IMPORTS['one of each']())).toBe('Nothing imported.');
    expect(lists()).toHaveLength(0);
    expect(kits()).toHaveLength(2);
  });

  test.each(Object.keys(LOCALES))('%s says all of it in its own words', async (locale) => {
    setLocaleStrings(LOCALES[locale] as Parameters<typeof setLocaleStrings>[0]);
    for (const [what, english] of ENGLISH) {
      useListsStore.setState({ lists: [] });
      useKitsStore.setState({ kits: [curry(), soup()] });
      const said = await importFile(IMPORTS[what]());
      expect(said).not.toBe(english);
      // Same counts, every blank filled in, no key names, no em dashes.
      expect(said.match(/\d+/g)).toEqual(english.match(/\d+/g));
      expect(said).not.toMatch(/[{}\u2014]|settings\./);
    }
  });
});
