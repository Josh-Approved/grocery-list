/**
 * The day someone updates from 1.0.15 or earlier: every kit gets one place.
 *
 * Real stores and store/db.ts over a real SQLite, set up exactly as 1.0.15 left
 * it. Each launch starts the app's code afresh on the same database.
 */

import { type FakeSqlite, makeFakeSqlite } from '../fakeSqlite';
import type { Kit } from '../../data/kit';

const mockDisk: { now: FakeSqlite } = { now: undefined as unknown as FakeSqlite };
jest.mock('expo-sqlite', () => ({ openDatabaseAsync: async () => mockDisk.now.db }));

const DAY = 24 * 3600 * 1000;
const KEY = (n: number) => Buffer.alloc(32, n).toString('base64');
const AT = Date.now() - 5 * DAY;

/** The tables as 1.0.15 (64bf9d3) made them. */
const OLD_TABLES = `
  CREATE TABLE lists (id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL, nameUpdatedAt INTEGER, items TEXT NOT NULL,
    categoryOrder TEXT NOT NULL, shareIdentity TEXT, createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL);
  CREATE TABLE tombstones (id TEXT PRIMARY KEY NOT NULL, deletedAt INTEGER NOT NULL);
  CREATE TABLE sync_meta (k TEXT PRIMARY KEY NOT NULL, v TEXT NOT NULL);
  CREATE TABLE app_settings (k TEXT PRIMARY KEY NOT NULL, v TEXT NOT NULL);
  CREATE TABLE item_history (name TEXT PRIMARY KEY NOT NULL, count INTEGER NOT NULL, lastUsed INTEGER NOT NULL);
  CREATE TABLE kits (id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL, nameUpdatedAt INTEGER, items TEXT NOT NULL,
    createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL, deletedAt INTEGER);
`;

const q = (v: unknown) => (v == null ? 'NULL' : typeof v === 'number' ? String(v) : `'${String(v).replace(/'/g, "''")}'`);
function insert(table: string, row: { [column: string]: unknown }): void {
  const keys = Object.keys(row);
  mockDisk.now.exec(`INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map((k) => q(row[k])).join(', ')})`);
}
function oldList(id: string, secret?: string, over: object = {}): void {
  insert('lists', {
    id,
    name: id,
    nameUpdatedAt: AT,
    items: '[]',
    categoryOrder: '["Produce","Other"]',
    shareIdentity: secret === undefined ? null : JSON.stringify({ secret, createdAt: AT }),
    createdAt: AT,
    updatedAt: AT,
    ...over,
  });
}
const salsa = { id: 'i1', name: 'Salsa', quantity: 2, category: 'Pantry', updatedAt: AT, later: { a: 1 } };
function oldKit(id: string, over: object = {}): void {
  insert('kits', {
    id,
    name: `Kit ${id}`,
    nameUpdatedAt: AT,
    items: JSON.stringify([salsa]),
    createdAt: AT,
    updatedAt: AT,
    deletedAt: null,
    ...over,
  });
}

interface Running {
  kits: typeof import('../kits').useKitsStore;
  lists: typeof import('../lists').useListsStore;
  db: typeof import('../db');
}
async function launch(): Promise<Running> {
  let app!: Running;
  await jest.isolateModulesAsync(async () => {
    app = { kits: require('../kits').useKitsStore, lists: require('../lists').useListsStore, db: require('../db') };
    await Promise.all([app.lists.getState().hydrate(), app.kits.getState().hydrate()]);
  });
  return app;
}
const wait = () => new Promise((r) => setTimeout(r, 30));
const disk = () => mockDisk.now;
const placed = () => disk().rows('SELECT place, id FROM placed_kits ORDER BY place, id').map((r) => `${r.place}/${r.id}`);
const meta = (k: string) => disk().rows('SELECT v FROM sync_meta WHERE k = ?', k)[0]?.v;
const live = (app: Running) => app.kits.getState().kits.filter((k) => k.deletedAt == null);
const tables = () => disk().rows("SELECT name FROM sqlite_master WHERE type = 'table'").map((r) => r.name);

let warn: jest.SpyInstance;
let clock: jest.SpyInstance | null = null;
beforeEach(() => {
  mockDisk.now = makeFakeSqlite();
  disk().exec(OLD_TABLES);
  warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  warn.mockRestore();
  clock?.mockRestore();
  clock = null;
});

describe('where the kits go', () => {
  test('no shared list: every kit is just yours', async () => {
    oldList('home');
    oldKit('k1');
    oldKit('k2');
    const app = await launch();
    expect(placed()).toEqual(['/k1', '/k2']);
    expect(live(app).map((k) => k.place)).toEqual([undefined, undefined]);
    expect(meta('kitsHome')).toBeUndefined();
    expect(meta('whatsNew')).toBeUndefined();
  });

  test('one shared list: every kit goes there, and new ones start there', async () => {
    oldList('home', KEY(1));
    oldList('party');
    oldKit('k1');
    const app = await launch();
    expect(placed()).toEqual(['home/k1']);
    expect(meta('whatsNew')).toBe('one');
    expect(app.kits.getState().getKit(app.kits.getState().createKit('Pasta'))!.place).toBe('home');
  });

  test('several shared lists: each gets its own copy, under the same id, deleted ones too', async () => {
    oldList('home', KEY(1));
    oldList('work', KEY(2));
    oldList('party');
    oldKit('k1');
    oldKit('gone', { deletedAt: AT + 1, updatedAt: AT + 1 });
    const app = await launch();
    expect(placed()).toEqual(['home/gone', 'home/k1', 'work/gone', 'work/k1']);
    expect(live(app)).toHaveLength(2);
    expect(app.kits.getState().getKit('work/gone')!.deletedAt).toBe(AT + 1);
    expect(meta('whatsNew')).toBe('several');
    expect(app.kits.getState().getKit(app.kits.getState().createKit('Pasta'))!.place).toBeUndefined();
  });

  test('a list whose sharing key cannot work is not a place', async () => {
    oldList('home', 'not a real key!');
    oldKit('k1');
    await launch();
    expect(placed()).toEqual(['/k1']);
  });

  test('a list name with a quote in its id does not stop it', async () => {
    oldList("it's", KEY(1));
    oldKit('k1');
    await launch();
    expect(placed()).toEqual(["it's/k1"]);
  });

  test('sharing exactly one list without any kits: new kits stay just yours', async () => {
    oldList('home', KEY(1));
    oldKit('gone', { deletedAt: AT });
    const app = await launch();
    expect(app.kits.getState().getKit(app.kits.getState().createKit('Pasta'))!.place).toBeUndefined();
  });

  test('new kits stop starting on that list once a second one is shared, or it goes', async () => {
    oldList('home', KEY(1));
    oldList('party');
    oldKit('k1');
    const app = await launch();
    const start = () => app.kits.getState().getKit(app.kits.getState().createKit('Pasta'))!.place;
    app.lists.getState().shareList('party');
    expect(start()).toBeUndefined();
    app.lists.getState().deleteList('home');
    expect(start()).toBeUndefined();
  });

  test('a new install: nothing to move, nothing to say, no table for older versions', async () => {
    mockDisk.now = makeFakeSqlite();
    const app = await launch();
    expect(app.kits.getState().hydrated).toBe(true);
    expect(tables()).not.toContain('kits');
    expect(meta('whatsNew')).toBeUndefined();
    app.lists.getState().joinShared(KEY(1));
    await wait();
    const again = await launch();
    expect(meta('whatsNew')).toBeUndefined();
    expect(again.kits.getState().getKit(again.kits.getState().createKit('Pasta'))!.place).toBeUndefined();
  });
});

describe('nothing is lost', () => {
  test('kits arrive exactly as they were, with fields this version does not know', async () => {
    oldList('home', KEY(1));
    oldKit('k1');
    const app = await launch();
    expect(live(app)).toEqual([
      { place: 'home', id: 'k1', name: 'Kit k1', nameUpdatedAt: AT, items: [salsa], createdAt: AT, updatedAt: AT },
    ]);
  });

  test('a kit that cannot be read is carried along as it is', async () => {
    oldList('home', KEY(1));
    oldKit('k1');
    oldKit('bad', { items: '[{"id":' });
    const app = await launch();
    expect(live(app).map((k) => k.id)).toEqual(['k1']);
    expect(disk().rows("SELECT items FROM placed_kits WHERE id = 'bad'")).toEqual([{ items: '[{"id":' }]);
  });

  test('it happens once: later edits, deletions and new lists stay as they are', async () => {
    oldList('home', KEY(1));
    oldList('party');
    oldKit('k1');
    oldKit('k2');
    const app = await launch();
    app.kits.getState().renameKit('home/k1', 'My tacos');
    app.kits.getState().deleteKit('home/k2');
    app.lists.getState().shareList('party');
    await wait();
    const again = await launch();
    expect(placed()).toEqual(['home/k1', 'home/k2']);
    expect(live(again).map((k) => k.name)).toEqual(['My tacos']);
  });

  test.each([
    ['the copying', /INSERT OR IGNORE INTO placed_kits/],
    ['every write', /INSERT/],
  ])('when %s fails, nothing is half done, the kits still show, and the next launch does it', async (_l, failing) => {
    oldList('home', KEY(1));
    oldList('work', KEY(2));
    oldKit('k1');
    disk().failOn = failing;
    const app = await launch();
    expect(live(app).map((k) => `${k.place}/${k.id}`).sort()).toEqual(['home/k1', 'work/k1']);
    expect(placed()).toEqual([]);
    expect(meta('kitsPlacedAt')).toBeUndefined();
    disk().failOn = null;
    const again = await launch();
    expect(placed()).toEqual(['home/k1', 'work/k1']);
    expect(live(again)).toHaveLength(2);
  });

  test('a failure part of the way through is made good by the next launch', async () => {
    oldList('home', KEY(1));
    oldList('work', KEY(2));
    oldKit('k1');
    // The second list's copies are refused by the database itself.
    disk().exec(`CREATE TABLE placed_kits (place TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL, nameUpdatedAt INTEGER,
      items TEXT NOT NULL, createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL, deletedAt INTEGER, extra TEXT, PRIMARY KEY (place, id));
      CREATE TRIGGER full BEFORE INSERT ON placed_kits WHEN NEW.place = 'work' BEGIN SELECT RAISE(ABORT, 'disk full'); END;`);
    const app = await launch();
    expect(live(app)).toHaveLength(2);
    expect(placed()).toEqual([]);
    disk().exec('DROP TRIGGER full');
    await launch();
    expect(placed()).toEqual(['home/k1', 'work/k1']);
  });

  test('a list shared after a failed try gets none of the kits', async () => {
    oldList('party');
    oldKit('k1');
    disk().failOn = /INSERT/;
    const app = await launch();
    expect(live(app)).toHaveLength(1);
    disk().failOn = null;
    app.lists.getState().shareList('party');
    await wait();
    await launch();
    expect(placed()).toEqual(['/k1']);
  });

  test.each([false, true])('a list deleted right after an edit stays deleted (after a failed try: %s)', async (failed) => {
    oldList('home', KEY(1));
    oldList('work', KEY(2));
    oldKit('k1');
    if (failed) disk().failOn = /INSERT/;
    const app = await launch();
    disk().failOn = null;
    app.lists.getState().addItem('work', 'Milk');
    app.lists.getState().deleteList('work');
    await wait();
    expect(disk().rows('SELECT id FROM lists').map((r) => r.id)).toEqual(['home']);
  });

  test('an edit made after a failed try survives the next one', async () => {
    oldList('home', KEY(1));
    oldKit('k1');
    disk().failOn = /INSERT OR IGNORE INTO placed_kits/;
    const app = await launch();
    app.kits.getState().renameKit('home/k1', 'My tacos');
    await wait();
    disk().failOn = null;
    expect(live(await launch()).map((k) => k.name)).toEqual(['My tacos']);
  });
});

describe('the old table', () => {
  test('is kept as it was for 90 days, then goes', async () => {
    oldList('home', KEY(1));
    oldKit('k1');
    const before = disk().rows('SELECT * FROM kits');
    const app = await launch();
    app.kits.getState().deleteKit('home/k1');
    await wait();
    const start = Date.now();
    clock = jest.spyOn(Date, 'now');
    for (const day of [25, 50, 75, 89]) {
      clock.mockReturnValue(start + day * DAY);
      await launch();
      expect(disk().rows('SELECT * FROM kits')).toEqual(before);
    }
    clock.mockReturnValue(start + 91 * DAY);
    const later = await launch();
    expect(tables()).not.toContain('kits');
    expect(later.kits.getState().getKit('home/k1')!.deletedAt).toBeDefined();
    await launch();
    expect(placed()).toEqual(['home/k1']);
  });
});

describe('fields this version does not know', () => {
  test('on a list and on a kit survive a restart', async () => {
    oldList('home', KEY(1));
    oldKit('k1');
    const app = await launch();
    const theirs = { ...(live(app)[0] as Kit), updatedAt: Date.now(), colour: 'red', place: 'party' } as Kit;
    app.kits.getState().mergeRemoteKits('home', [theirs]);
    app.lists.getState().mergeRemoteList({
      ...app.lists.getState().getList('home')!,
      updatedAt: Date.now(),
      server: { id: 7 },
    } as never);
    await wait();
    const again = await launch();
    expect(again.kits.getState().getKit('home/k1')).toMatchObject({ colour: 'red', place: 'home' });
    expect(again.lists.getState().getList('home')).toMatchObject({ server: { id: 7 } });
  });
});

describe('when a list leaves this phone', () => {
  test('its kits stay with this person, without a second copy of one that is still here', async () => {
    oldList('home', KEY(1));
    oldList('work', KEY(2));
    oldKit('same');
    oldKit('own');
    const app = await launch();
    app.kits.getState().renameKit('work/own', 'Office lunch');
    app.lists.getState().deleteList('work');
    await wait();
    const again = await launch();
    await wait();
    expect(live(again).map((k) => `${k.place ?? ''}/${k.name}`).sort()).toEqual(['/Office lunch', 'home/Kit own', 'home/Kit same']);
    expect(placed()).toEqual(['/own', 'home/own', 'home/same']);
  });

  test('a list that is there but cannot be read keeps its kits', async () => {
    oldList('home', KEY(1));
    oldKit('k1');
    await launch();
    disk().exec("UPDATE lists SET items = '[{' WHERE id = 'home'");
    await launch();
    expect(placed()).toEqual(['home/k1']);
  });
});
