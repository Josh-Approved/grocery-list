/**
 * Opening the app over damaged saved data (issue #21, items 3 and 4).
 *
 * Whatever is on disk, the app opens, shows every list and kit it can read,
 * keeps the other lists syncing, and never deletes or overwrites what it could
 * not read.
 *
 * Real stores, real store/db.ts and the real App start-up order, over a small
 * in-memory stand-in for SQLite that keeps what is written, so a second launch
 * can be tested too.
 */

type Row = { [column: string]: unknown };
const mockTables: { [table: string]: Row[] } = {};
const mockDeleted: string[] = [];
/** Reading the kits waits for this, so a test can make them slow. */
const mockKits: { ready: Promise<void> | null } = { ready: null };
const mockClock = { unreadable: false };
const mockDb = {
  execAsync: async () => {},
  getFirstAsync: async (sql: string) => {
    if (mockClock.unreadable && /FROM sync_meta/.test(sql)) throw new Error('disk I/O error');
    return null;
  },
  getAllAsync: async (sql: string) => {
    if (/PRAGMA table_info\(lists\)/.test(sql)) return [{ name: 'nameUpdatedAt' }];
    const from = /FROM (\w+)/.exec(sql);
    if (from?.[1] === 'sqlite_master') return [{ name: 'kits' }];
    if (from?.[1] === 'placed_kits') await mockKits.ready;
    return from ? (mockTables[from[1]] ?? []).map((r) => ({ ...r })) : [];
  },
  runAsync: async (sql: string, params: unknown[] = []) => {
    // The step that gives the kits of an older version their places.
    if (/INSERT OR IGNORE INTO placed_kits/.test(sql)) {
      const places = params.slice(0, sql.match(/SELECT \? AS place/g)!.length);
      const table = (mockTables.placed_kits ??= []);
      for (const row of mockTables.kits.filter((r) => params.slice(places.length).includes(r.id))) {
        for (const place of places) {
          if (!table.some((r) => r.place === place && r.id === row.id)) table.push({ place, ...row, extra: null });
        }
      }
      return;
    }
    const insert = /INSERT OR REPLACE INTO (\w+)\s*\(([^)]+)\)/.exec(sql);
    if (insert) {
      const columns = insert[2].split(',').map((c) => c.trim());
      const table = (mockTables[insert[1]] ??= []);
      for (let from = 0; from < params.length; from += columns.length) {
        const row: Row = {};
        columns.forEach((c, i) => (row[c] = params[from + i]));
        const key = 'id' in row ? 'id' : 'k';
        const at = table.findIndex((r) => r[key] === row[key] && r.place === row.place);
        if (at >= 0) table[at] = row;
        else table.push(row);
      }
      return;
    }
    const del = /DELETE FROM (\w+) WHERE id = \?/.exec(sql);
    if (del) {
      mockDeleted.push(String(params[0]));
      mockTables[del[1]] = (mockTables[del[1]] ?? []).filter((r) => r.id !== params[0]);
    }
  },
};
jest.mock('expo-sqlite', () => ({ openDatabaseAsync: jest.fn(async () => mockDb) }));

// Opens WebSockets and pulls in pure-ESM @noble/*; record what gets started.
const mockChannels: string[] = [];
jest.mock('../../sync/transport', () => ({
  RELAYS: [],
  DropBoxTransport: function (channel: unknown) {
    return {
      start: () => mockChannels.push(channel as string),
      publish: () => {},
      publishStored: () => {},
      close: () => {},
    };
  },
}));
// The shell (splash, navigation container, fonts) has no part in this; it is
// reduced to "is the app ready", which App.tsx decides.
jest.mock('../../shell/AppShell', () => {
  const { Text } = require('react-native');
  return { AppShell: ({ ready }: { ready: boolean }) => <Text>{ready ? 'open' : 'loading'}</Text> };
});
jest.mock('expo-font', () => ({
  useFonts: () => [true, null],
  isLoaded: () => true,
  loadAsync: () => Promise.resolve(),
}));
jest.mock('expo-splash-screen', () => ({
  preventAutoHideAsync: () => Promise.resolve(),
  hideAsync: () => Promise.resolve(),
}));
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
// Screens are never drawn here (the shell above shows only "open"); leaving
// them out keeps their native parts out too.
jest.mock('../../screens/ListsHomeScreen', () => () => null);
jest.mock('../../screens/ListDetailScreen', () => () => null);
jest.mock('../../screens/KitsHomeScreen', () => () => null);
jest.mock('../../screens/KitDetailScreen', () => () => null);
jest.mock('../../screens/ReorderAislesScreen', () => () => null);
jest.mock('../../screens/SettingsScreen', () => () => null);
jest.mock('../../screens/ShareScreen', () => () => null);
jest.mock('../../components/Credits', () => () => null);

import React from 'react';
import { Alert, Linking } from 'react-native';
import { act, cleanup, render, screen } from '@testing-library/react-native';
import App from '../../../App';
import { useListsStore } from '../lists';
import { useKitsStore } from '../kits';
import { channelId, newSecret } from '../../sync/crypto';
import { startSyncEngine, stopSyncEngine } from '../../sync';
import { _resetForTest as resetClock } from '../../sync/clock';
import { clear as clearLog, serializeCurrent } from '../../feedback/log';
import { kitProblems, listProblems } from '../../qa/wellFormed';
import { makeItem, makeList, type GroceryList } from '../../data/list';
import { makeKit, makeKitItem, type Kit } from '../../data/kit';

const DAY = 24 * 3600 * 1000;
const BAD_KEY = 'this-is-not-a-real-key';

function listRow(l: GroceryList, over: Row = {}): Row {
  return {
    id: l.id,
    name: l.name,
    nameUpdatedAt: l.nameUpdatedAt,
    items: JSON.stringify(l.items),
    categoryOrder: JSON.stringify(l.categoryOrder),
    shareIdentity: l.shareIdentity ? JSON.stringify(l.shareIdentity) : null,
    createdAt: l.createdAt,
    updatedAt: l.updatedAt,
    ...over,
  };
}
function kitRow(k: Kit, over: Row = {}): Row {
  return {
    id: k.id,
    name: k.name,
    nameUpdatedAt: k.nameUpdatedAt,
    items: JSON.stringify(k.items),
    createdAt: k.createdAt,
    updatedAt: k.updatedAt,
    deletedAt: k.deletedAt ?? null,
    ...over,
  };
}
function list(name: string, secret?: string): GroceryList {
  const l = makeList(name);
  l.items = [makeItem('Milk'), { ...makeItem('Eggs'), quantity: 2, note: 'free range' }];
  if (secret !== undefined) l.shareIdentity = { secret, createdAt: Date.now() };
  return l;
}
function kit(name: string): Kit {
  return { ...makeKit(name), items: [makeKitItem('Salsa')] };
}

/** A launch: the stores start empty and read the disk. */
async function load(): Promise<void> {
  resetClock();
  useListsStore.setState({ lists: [], hydrated: false });
  useKitsStore.setState({ kits: [], hydrated: false });
  await useListsStore.getState().hydrate();
  await useKitsStore.getState().hydrate();
  await settle();
}
/** Let the background saves land. */
const settle = () => new Promise((r) => setTimeout(r, 5));

/** The lists, and the kits as they were before they had places. */
const asOldVersionLeftIt = () => JSON.stringify([mockTables.lists, mockTables.kits]);

const names = () => useListsStore.getState().lists.map((l) => l.name).sort();
const byName = (name: string) => useListsStore.getState().lists.find((l) => l.name === name)!;
const kitNames = () => useKitsStore.getState().kits.map((k) => k.name).sort();

let warn: jest.SpyInstance;
beforeEach(() => {
  for (const t of Object.keys(mockTables)) delete mockTables[t];
  mockTables.lists = [];
  mockTables.kits = [];
  mockDeleted.length = 0;
  mockKits.ready = null;
  mockClock.unreadable = false;
  mockChannels.length = 0;
  warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  clearLog();
});
afterEach(async () => {
  await cleanup();
  stopSyncEngine();
  warn.mockRestore();
});

describe('healthy data is left alone', () => {
  test('every list and kit loads exactly as saved, and nothing is written back', async () => {
    const shared = list('Shared', newSecret());
    shared.items.push({ ...makeItem('Gone'), deletedAt: Date.now() });
    // The one that changed last comes first.
    const kits = [{ ...kit('Old'), deletedAt: Date.now() }, kit('Tacos')].sort((a, b) => b.updatedAt - a.updatedAt);
    mockTables.lists = [listRow(shared), listRow(list('Party'))];
    mockTables.kits = kits.map((k) => kitRow(k));
    const before = asOldVersionLeftIt();

    await load();

    expect(names()).toEqual(['Party', 'Shared']);
    expect(byName('Shared')).toEqual(shared);
    expect(JSON.parse(JSON.stringify(useKitsStore.getState().kits))).toEqual(
      JSON.parse(JSON.stringify(kits.map((k) => ({ ...k, place: shared.id }))))
    );
    expect(asOldVersionLeftIt()).toBe(before);
  });

  test('a list saved before names had their own date still loads', async () => {
    const l = list('Weekly shop');
    mockTables.lists = [listRow(l, { nameUpdatedAt: null })];
    await load();
    expect(byName('Weekly shop').nameUpdatedAt).toBe(l.createdAt);
  });
});

describe('a saved sharing key that is not the usual length', () => {
  test('its list stays shared and connects, and nothing is written back', async () => {
    const short = Buffer.alloc(30, 7).toString('base64');
    const l = list('Family shop', short);
    mockTables.lists = [listRow(l)];
    const before = asOldVersionLeftIt();
    await load();
    expect(byName('Family shop')).toEqual(l);
    startSyncEngine();
    expect(mockChannels).toEqual([channelId(short)]);
    expect(asOldVersionLeftIt()).toBe(before);
  });
});

describe('a saved sharing key that is not a real key', () => {
  const cases: [string, string][] = [
    ['words instead of a key', JSON.stringify({ secret: BAD_KEY, createdAt: 1 })],
    ['a number', JSON.stringify({ secret: 5, createdAt: 1 })],
    ['missing', JSON.stringify({ createdAt: 1 })],
    ['text where a record should be', JSON.stringify(BAD_KEY)],
    ['not readable at all', '{"secret":"'],
  ];

  test.each(cases)('the list and everything in it stays, only the sharing goes: %s', async (_label, identity) => {
    const damaged = list('Damaged');
    mockTables.lists = [listRow(list('First', newSecret())), listRow(damaged, { shareIdentity: identity }), listRow(list('Last'))];

    await load();

    expect(names()).toEqual(['Damaged', 'First', 'Last']);
    expect(byName('Damaged').items).toEqual(damaged.items);
    expect(byName('Damaged').shareIdentity).toBeUndefined();
    expect(byName('First').shareIdentity).toBeDefined();
    expect(mockDeleted).toEqual([]);
    // The repair is saved, so the next launch starts clean.
    expect(mockTables.lists.find((r) => r.id === damaged.id)!.shareIdentity).toBeNull();
    expect(JSON.parse(mockTables.lists.find((r) => r.id === damaged.id)!.items as string)).toEqual(
      JSON.parse(JSON.stringify(damaged.items))
    );
  });

  test('the value is never written to the diagnostic log', async () => {
    mockTables.lists = [listRow(list('Damaged', BAD_KEY))];
    await load();
    expect(serializeCurrent() + warn.mock.calls.flat().map(String).join('\n')).not.toContain(BAD_KEY);
  });

  test('the app opens, and the other shared lists connect', async () => {
    const first = newSecret();
    const last = newSecret();
    mockTables.lists = [listRow(list('First', first)), listRow(list('Damaged', BAD_KEY)), listRow(list('Last', last))];
    useListsStore.setState({ lists: [], hydrated: false });
    useKitsStore.setState({ kits: [], hydrated: false });

    await render(<App />);
    await act(settle);

    expect(screen.getByText('open')).toBeTruthy();
    expect(names()).toEqual(['Damaged', 'First', 'Last']);
    expect([...mockChannels].sort()).toEqual([channelId(first), channelId(last)].sort());
  });

  test('the person can share that list again, with a working key', async () => {
    const damaged = list('Damaged', BAD_KEY);
    mockTables.lists = [listRow(damaged)];
    await load();
    const secret = useListsStore.getState().shareList(damaged.id)!;
    expect(secret).not.toBe(BAD_KEY);
    expect(() => channelId(secret)).not.toThrow();
  });
});

describe('a saved row that cannot be read', () => {
  test.each<[string, Row]>([
    ['its items are cut off', { items: '[{"id":"i1","na' }],
    ['its items are empty text', { items: '' }],
  ])('the other lists still load, and the row stays on disk: %s', async (_label, over) => {
    const bad = listRow(list('Damaged'), over);
    mockTables.lists = [listRow(list('First')), bad, listRow(list('Last'))];

    await load();
    await useListsStore.getState().flushPending();

    expect(names()).toEqual(expect.arrayContaining(['First', 'Last']));
    expect(useListsStore.getState().lists.flatMap(listProblems)).toEqual([]);
    expect(mockDeleted).toEqual([]);
    expect(mockTables.lists.find((r) => r.id === bad.id)!.items).toBe(over.items);
  });

  test.each(['null', '{}', '5'])('items saved as %s do not hide the other lists', async (items) => {
    const bad = listRow(list('Damaged'), { items });
    mockTables.lists = [listRow(list('First')), bad, listRow(list('Last'))];
    await load();
    expect(names()).toEqual(expect.arrayContaining(['First', 'Last']));
    expect(useListsStore.getState().lists.flatMap(listProblems)).toEqual([]);
    expect(mockDeleted).toEqual([]);
    expect(mockTables.lists.some((r) => r.id === bad.id)).toBe(true);
  });

  test('an unreadable aisle order costs the order, not the list', async () => {
    for (const categoryOrder of ['["Pro', 'null', '5']) {
      const l = list('Weekly shop');
      mockTables.lists = [listRow(l, { categoryOrder }), listRow(list('Last'))];
      await load();
      expect(names()).toEqual(['Last', 'Weekly shop']);
      expect(byName('Weekly shop').items).toEqual(l.items);
      expect(useListsStore.getState().lists.flatMap(listProblems)).toEqual([]);
    }
  });

  test('one unreadable kit does not hide the others', async () => {
    const bad = kitRow(kit('Damaged'), { items: '[{"id":' });
    mockTables.kits = [kitRow(kit('First')), bad, kitRow(kit('Last'))];
    await load();
    await useKitsStore.getState().flushPending();
    expect(kitNames()).toEqual(expect.arrayContaining(['First', 'Last']));
    expect(mockTables.kits.find((r) => r.id === bad.id)!.items).toBe('[{"id":');
  });

  test('what it held is not quoted in the diagnostic log', async () => {
    mockTables.lists = [listRow(list('Damaged'), { items: 'private words' })];
    mockTables.kits = [kitRow(kit('Damaged'), { items: 'private words' })];
    await load();
    expect(serializeCurrent() + warn.mock.calls.flat().map(String).join('\n')).not.toContain('private words');
  });
});

describe('saved records that are not usable', () => {
  test('bad items in a list are repaired or left out, and the good ones stay', async () => {
    const l = list('Weekly shop');
    const at = Date.now();
    const base = { category: 'Pantry', checked: false, addedAt: at, updatedAt: at, quantity: 1 };
    const items = [
      l.items[0],
      null,
      5,
      { ...base, id: 'b1' },
      { ...base, id: 'b2', name: { a: 1 } },
      { ...base, id: 'b3', name: 'Rice', category: { a: 1 } },
      { ...base, id: 'b4', name: 'Oil', note: { a: 1 } },
      { ...base, id: 'b5', name: 'Salt', quantity: null },
      { ...base, id: 'b6', name: 'Tea', updatedAt: 'later' },
      { ...base, id: 'b7', name: 'Jam', updatedAt: at + 3650 * DAY },
      l.items[1],
    ];
    mockTables.lists = [listRow(l, { items: JSON.stringify(items) }), listRow(list('Party'))];

    await load();

    expect(names()).toEqual(['Party', 'Weekly shop']);
    expect(byName('Weekly shop').items).toEqual(expect.arrayContaining(l.items));
    expect(useListsStore.getState().lists.flatMap(listProblems)).toEqual([]);

    // And the same again on the next launch.
    await load();
    expect(byName('Weekly shop').items).toEqual(expect.arrayContaining(l.items));
    expect(useListsStore.getState().lists.flatMap(listProblems)).toEqual([]);
  });

  test('bad kits and kit items are repaired or left out, and the good ones stay', async () => {
    const good = kit('Tacos');
    const at = Date.now();
    const base = { quantity: 1, category: 'Pantry', updatedAt: at };
    mockTables.kits = [
      kitRow(good, {
        items: JSON.stringify([
          null,
          { ...base, id: 'b1' },
          { ...base, id: 'b2', name: 'Rice', category: { a: 1 } },
          { ...base, id: 'b3', name: 'Oil', quantity: 1e9 },
          good.items[0],
        ]),
      }),
      kitRow(kit('Null items'), { items: 'null' }),
      kitRow(kit('Text date'), { updatedAt: 'later' }),
      kitRow(kit('Curry')),
    ];

    await load();

    expect(kitNames()).toEqual(expect.arrayContaining(['Curry', 'Tacos']));
    const kept = useKitsStore.getState().kits.find((k) => k.name === 'Tacos')!;
    expect(kept.items).toEqual(expect.arrayContaining(good.items));
    expect(useKitsStore.getState().kits.flatMap(kitProblems)).toEqual([]);
  });

  test('a kit saved with a date years ahead can be renamed and deleted for good', async () => {
    const ahead = Date.now() + 3650 * DAY;
    const k = { ...kit('Tacos'), nameUpdatedAt: ahead, updatedAt: ahead };
    const home = list('Home', newSecret());
    const key = `${home.id}/${k.id}`;
    mockTables.lists = [listRow(home)];
    mockTables.kits = [kitRow(k)];
    await load();
    expect(useKitsStore.getState().kits.flatMap(kitProblems)).toEqual([]);

    useKitsStore.getState().renameKit(key, 'My tacos');
    useKitsStore.getState().mergeRemoteKits(home.id, [{ ...k, nameUpdatedAt: ahead, updatedAt: ahead }]);
    expect(useKitsStore.getState().getKit(key)!.name).toBe('My tacos');
    useKitsStore.getState().deleteKit(key);
    useKitsStore.getState().mergeRemoteKits(home.id, [{ ...k, nameUpdatedAt: ahead, updatedAt: ahead }]);
    expect(useKitsStore.getState().getKit(key)!.deletedAt).toBeDefined();
  });
});

describe('starting up', () => {
  function closed(): void {
    resetClock();
    useListsStore.setState({ lists: [], hydrated: false });
    useKitsStore.setState({ kits: [], hydrated: false });
  }

  test('syncing waits until the kits have been read too', async () => {
    let kitsRead!: () => void;
    mockKits.ready = new Promise((resolve) => (kitsRead = resolve));
    mockTables.lists = [listRow(list('Shared', newSecret()))];
    mockTables.kits = [kitRow(kit('Tacos'))];
    closed();

    await render(<App />);
    await act(settle);
    expect(names()).toEqual(['Shared']);
    expect(mockChannels).toEqual([]);

    await act(async () => {
      kitsRead();
      await settle();
    });
    expect(kitNames()).toEqual(['Tacos']);
    expect(mockChannels).toHaveLength(1);
  });

  test('the lists open even when the saved clock cannot be read', async () => {
    const l = list('Weekly shop');
    mockTables.lists = [listRow(l)];
    mockClock.unreadable = true;
    await load();
    expect(byName('Weekly shop')).toEqual(l);
    // Edits are still dated after everything that was saved.
    useListsStore.getState().renameList(l.id, 'Big shop');
    expect(byName('Big shop').nameUpdatedAt).toBeGreaterThan(l.nameUpdatedAt);
  });

  test('a link that cannot work says so, and adds nothing', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const url = jest
      .spyOn(Linking, 'getInitialURL')
      .mockResolvedValue('https://joshapproved.com/join/grocery-list/#?s=abc');
    mockTables.lists = [listRow(list('Weekly shop'))];
    closed();

    await render(<App />);
    await act(settle);

    expect(alert.mock.calls.map(([title]) => title)).toEqual(["This link doesn't work"]);
    expect(names()).toEqual(['Weekly shop']);
    alert.mockRestore();
    url.mockRestore();
  });
});
