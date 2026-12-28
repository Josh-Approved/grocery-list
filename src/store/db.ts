/**
 * SQLite persistence for grocery lists.
 *
 * One row per list with JSON-encoded `items` / `categoryOrder` / optional
 * `shareIdentity`. This blob shape is deliberately the same one the shared-
 * sync module (build step 4) replicates, so local and synced storage stay
 * identical and no relational migration is needed when sync lands.
 *
 * Persisting to the app's SQLite DB in the default Documents location also
 * gives us canon § Backup & restore Layer 1 (rides iCloud / Android auto-
 * backup) for free, with zero UI.
 *
 * All functions are async. Writes are fire-and-forget (UI is the source of
 * truth); the single hydrate() is awaited at app start.
 */

import * as SQLite from 'expo-sqlite';
import { getDb as getSharedDb } from '../storage/kv';
import type { GroceryList } from '../data/list';
import { kitKey, type Kit } from '../data/kit';
import { logError } from '../feedback/log';
import {
  META_KITS_HOME,
  META_KITS_PLACED_AT,
  META_WHATS_NEW,
  dropOldKits,
  hasTable,
  planTakeOver,
  rememberMove,
  takeOver,
  type KitRow,
} from './oldKits';

export { META_KITS_HOME, META_WHATS_NEW };

let _dbPromise: Promise<SQLite.SQLiteDatabase> | null = null;

/** Memoize the OPEN PROMISE, not the handle: hydrate fires several queries
 *  concurrently (Promise.all), and two racing first opens are themselves the
 *  Android fresh-install "path already points to a non-normal file" failure
 *  — every caller must await the same open. */
function getDb(): Promise<SQLite.SQLiteDatabase> {
  _dbPromise ??= openDb().catch((err) => {
    _dbPromise = null; // next caller retries a failed open from scratch
    throw err;
  });
  return _dbPromise;
}

/**
 * The connection comes from the shell's storage/kv.ts — the app's ONE database
 * connection — never from a second openDatabaseAsync here. This module used to
 * open its own handle, with a settle-and-retry to survive a fresh-install race
 * against expo-sqlite's ensureDatabasePathExists ("path already points to a
 * non-normal file"). That race was two connections to the same file — this
 * one and storage/kv.ts's — opening in the same tick (hydrate + a settings
 * read land together at cold start); the retry was papering over it, not
 * fixing it. Routing through the shared connection removes the second opener
 * entirely, so the race — and the retry that worked around it — no longer
 * applies (packing-list fixed the identical shape 2026-08-01: ~2-in-15 cold
 * launches raced and the loser's hydration failed open to an empty list).
 */
async function openDb(): Promise<SQLite.SQLiteDatabase> {
  const _db = await getSharedDb();
  await _db.execAsync(`
    CREATE TABLE IF NOT EXISTS lists (
      id            TEXT PRIMARY KEY NOT NULL,
      name          TEXT NOT NULL,
      nameUpdatedAt INTEGER,
      items         TEXT NOT NULL,
      categoryOrder TEXT NOT NULL,
      shareIdentity TEXT,
      createdAt     INTEGER NOT NULL,
      updatedAt     INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS tombstones (
      id        TEXT PRIMARY KEY NOT NULL,
      deletedAt INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sync_meta (
      k TEXT PRIMARY KEY NOT NULL,
      v TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS app_settings (
      k TEXT PRIMARY KEY NOT NULL,
      v TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS item_history (
      name     TEXT PRIMARY KEY NOT NULL,
      count    INTEGER NOT NULL,
      lastUsed INTEGER NOT NULL
    );
  `);
  const cols = await _db.getAllAsync<{ name: string }>('PRAGMA table_info(lists)');
  listColumns = new Set(cols.map((c) => c.name));
  await addWhatIsNew(_db).catch((err) => logError('db', err, { during: 'upgrade' }));
  return _db;
}

/** Columns of the lists table that the first version didn't have. */
const ADDED_TO_LISTS = [['nameUpdatedAt', 'INTEGER'], ['extra', 'TEXT']];
/** The columns that table has on this phone. */
let listColumns = new Set<string>();
/** Whether everything this version adds to the database is there. */
let upToDate = false;

/**
 * Add what older versions don't have: this version's kits table, and two columns
 * on the lists. (`nameUpdatedAt` is the name's own merge clock: rows from before
 * it stay NULL, see rowToList. `extra` holds fields this version doesn't know, so
 * that they survive a restart.)
 *
 * On a phone with no space left this fails. The lists and kits that are there
 * still have to show then, so nothing else waits for it, and it is tried again
 * before every change (see writable).
 */
async function addWhatIsNew(db: SQLite.SQLiteDatabase): Promise<void> {
  upToDate = false;
  for (const [column, type] of ADDED_TO_LISTS) {
    if (listColumns.has(column)) continue;
    try {
      await db.execAsync(`ALTER TABLE lists ADD COLUMN ${column} ${type}`);
    } catch (err) {
      // Another connection (a second app instance, a restored background task)
      // may have added the column since it was looked for. The column exists
      // either way. Anything else is a real error.
      if (!/duplicate column name/i.test(String(err))) throw err;
    }
    listColumns.add(column);
  }
  await db.execAsync(`
    CREATE TABLE IF NOT EXISTS placed_kits (
      place         TEXT NOT NULL,
      id            TEXT NOT NULL,
      name          TEXT NOT NULL,
      nameUpdatedAt INTEGER,
      items         TEXT NOT NULL,
      createdAt     INTEGER NOT NULL,
      updatedAt     INTEGER NOT NULL,
      deletedAt     INTEGER,
      extra         TEXT,
      PRIMARY KEY (place, id)
    );
  `);
  upToDate = true;
}

// ---------- Item history (local autocomplete; never synced, never external) --

export interface HistoryRow {
  name: string;
  count: number;
  lastUsed: number;
}

export async function loadHistory(): Promise<HistoryRow[]> {
  const db = await getDb();
  return db.getAllAsync<HistoryRow>(
    'SELECT name, count, lastUsed FROM item_history ORDER BY count DESC, lastUsed DESC'
  );
}

export async function recordHistory(name: string): Promise<void> {
  const db = await getDb();
  await db.runAsync(
    `INSERT INTO item_history (name, count, lastUsed) VALUES (?, 1, ?)
     ON CONFLICT(name) DO UPDATE SET count = count + 1, lastUsed = excluded.lastUsed`,
    [name, Date.now()]
  );
}

/** Permanently forget a single autocomplete entry (case-insensitive) — the
 *  swipe-to-delete on a Recent row. Re-typing the word re-adds it from scratch. */
export async function deleteHistory(name: string): Promise<void> {
  const db = await getDb();
  await db.runAsync(
    'DELETE FROM item_history WHERE name = ? COLLATE NOCASE',
    [name]
  );
}

/** Re-insert a forgotten row verbatim (Undo) — restores its exact count and
 *  lastUsed so its ranking is unchanged, not reset to a fresh single use. */
export async function putHistory(row: HistoryRow): Promise<void> {
  const db = await getDb();
  await db.runAsync(
    `INSERT OR REPLACE INTO item_history (name, count, lastUsed) VALUES (?, ?, ?)`,
    [row.name, row.count, row.lastUsed]
  );
}

interface ListRow {
  id: string;
  name: string;
  nameUpdatedAt: number | null;
  items: string;
  categoryOrder: string;
  shareIdentity: string | null;
  createdAt: number;
  updatedAt: number;
  extra: string | null;
}

/** The placeholder name `joinShared` minted before the name carried its own
 *  clock. A legacy row matching it is an un-renamed joined list, so its name
 *  must lose the merge (clock 0) — otherwise its later createdAt would let the
 *  placeholder overwrite the creator's real name, the very bug this fixes. */
const LEGACY_JOIN_PLACEHOLDER = 'Shared list';

/** A saved JSON column, or null if it can't be read. The store decides what to
 *  do with a row like that. */
function readJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** The fields of a list or kit that have no column of their own: they belong to
 *  a later version of the app, and are kept for it. Null when there are none. */
function extraOf(record: object, columns: readonly string[]): string | null {
  const rest = Object.entries(record).filter(([k, v]) => v !== undefined && !columns.includes(k));
  return rest.length > 0 ? JSON.stringify(Object.fromEntries(rest)) : null;
}

function readExtra(text: string | null | undefined, columns: readonly string[]): object {
  const extra = text ? readJson(text) : null;
  if (extra === null || typeof extra !== 'object' || Array.isArray(extra)) return {};
  return Object.fromEntries(Object.entries(extra).filter(([k]) => !columns.includes(k)));
}

const LIST_COLUMNS = [
  'id', 'name', 'nameUpdatedAt', 'items', 'categoryOrder', 'shareIdentity', 'createdAt', 'updatedAt',
] as const;

/** The row as a record, exactly as saved. It is NOT checked here: the store
 *  does that, with the same rules it uses for synced data (sync/validate.ts). */
function rowToList(row: ListRow): { [K in keyof GroceryList]: unknown } {
  // Pre-migration rows have no name clock. A real list's name was set at
  // creation (→ createdAt); an un-renamed joined placeholder never had a
  // user-chosen name (→ 0, so any real name beats it).
  const nameUpdatedAt =
    row.nameUpdatedAt ??
    (row.shareIdentity != null && row.name === LEGACY_JOIN_PLACEHOLDER
      ? 0
      : row.createdAt);
  return {
    ...readExtra(row.extra, LIST_COLUMNS),
    id: row.id,
    name: row.name,
    nameUpdatedAt,
    items: readJson(row.items),
    categoryOrder: readJson(row.categoryOrder),
    shareIdentity: row.shareIdentity ? readJson(row.shareIdentity) : undefined,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** Every saved list, unchecked (see rowToList), latest first. A list that was
 *  joined and hasn't arrived yet is dated 0, so it goes by when it was joined. */
export async function loadAllLists(): Promise<unknown[]> {
  const db = await getDb();
  const rows = await db.getAllAsync<ListRow>(
    'SELECT * FROM lists ORDER BY MAX(updatedAt, createdAt) DESC'
  );
  return rows.map((row) => {
    const { shareIdentity, isEarly } = readShare(row.shareIdentity);
    if (isEarly) sharedEarly.add(row.id);
    return rowToList({ ...row, shareIdentity });
  });
}

/**
 * Lists that were shared while the kits still had to be moved, and where they go
 * couldn't be saved either. The next launch works that out again, and would put
 * the kits on these lists too. So they are saved with a mark (`noKits`, in the
 * shareIdentity column, as a full phone may not have been able to add another
 * one) until the kits are in their places.
 */
const sharedEarly = new Set<string>();

function readShare(text: string | null): { shareIdentity: string | null; isEarly: boolean } {
  const share = text?.includes('noKits') ? readJson(text) : null;
  if (share === null || typeof share !== 'object' || !('noKits' in share)) return { shareIdentity: text, isEarly: false };
  const { noKits, ...rest } = share;
  return { shareIdentity: JSON.stringify(rest), isEarly: noKits === true };
}

/** The kits are in their places: these are lists like any other now. */
async function unmarkEarly(db: SQLite.SQLiteDatabase): Promise<void> {
  for (const id of [...sharedEarly]) {
    const [row] = await db.getAllAsync<ListRow>('SELECT * FROM lists WHERE id = ?', [id]);
    const { shareIdentity, isEarly } = readShare(row?.shareIdentity ?? null);
    if (isEarly) await db.runAsync('UPDATE lists SET shareIdentity = ? WHERE id = ?', [shareIdentity, id]);
    sharedEarly.delete(id);
  }
}

export async function saveList(list: GroceryList): Promise<void> {
  const db = await writable();
  if (list.shareIdentity && pending && !pending.remembered && !pending.shared.includes(list.id)) sharedEarly.add(list.id);
  const share = list.shareIdentity && { ...list.shareIdentity, ...(sharedEarly.has(list.id) ? { noKits: true } : {}) };
  const values: [string, string | number | null][] = [
    ['id', list.id],
    ['name', list.name],
    ['nameUpdatedAt', list.nameUpdatedAt],
    ['items', JSON.stringify(list.items)],
    ['categoryOrder', JSON.stringify(list.categoryOrder)],
    ['shareIdentity', share ? JSON.stringify(share) : null],
    ['createdAt', list.createdAt],
    ['updatedAt', list.updatedAt],
    ['extra', extraOf(list, LIST_COLUMNS)],
  ];
  const known = values.filter(([column]) => !ADDED_TO_LISTS.some(([added]) => added === column) || listColumns.has(column));
  await db.runAsync(
    `INSERT OR REPLACE INTO lists (${known.map(([column]) => column).join(', ')})
     VALUES (${known.map(() => '?').join(', ')})`,
    known.map(([, value]) => value)
  );
}

export async function deleteListFromDb(id: string): Promise<void> {
  const db = await writable();
  await db.runAsync('DELETE FROM lists WHERE id = ?', [id]);
}

// ---------- Kits (reusable item bundles) ----------
// Same blob-per-row shape as lists, one row per kit AND place: a shared list
// (by its local id), or '' for a kit that is only this person's. The same kit
// id in two places is two kits. Soft-deleted kits stay in the table with
// `deletedAt` set so a delete converges across devices (a place's kits are a
// record set, like list items); loadAllKits returns them and the store filters
// for the UI but keeps them for merge.

const KIT_COLUMNS = [
  'place', 'id', 'name', 'nameUpdatedAt', 'items', 'createdAt', 'updatedAt', 'deletedAt',
] as const;

function rowToKit(row: KitRow): { [K in keyof Kit]: unknown } {
  return {
    ...readExtra(row.extra, KIT_COLUMNS),
    ...(row.place ? { place: row.place } : {}),
    id: row.id,
    name: row.name,
    nameUpdatedAt: row.nameUpdatedAt ?? row.createdAt,
    items: readJson(row.items),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    deletedAt: row.deletedAt ?? undefined,
  };
}

function kitToRow(kit: Kit): KitRow {
  return {
    place: kit.place ?? '',
    id: kit.id,
    name: kit.name,
    nameUpdatedAt: kit.nameUpdatedAt,
    items: JSON.stringify(kit.items),
    createdAt: kit.createdAt,
    updatedAt: kit.updatedAt,
    deletedAt: kit.deletedAt ?? null,
    extra: extraOf(kit, KIT_COLUMNS),
  };
}

/** In one step for up to this many, which is more than any one action changes.
 *  SQLite takes a limited number of values at once. */
const ROWS_AT_ONCE = 100;

const putKitRows = (db: SQLite.SQLiteDatabase) => async (all: KitRow[]) => {
  for (let i = 0; i < all.length; i += ROWS_AT_ONCE) await putRows(db, all.slice(i, i + ROWS_AT_ONCE));
};
async function putRows(db: SQLite.SQLiteDatabase, rows: KitRow[]): Promise<void> {
  await db.runAsync(
    `INSERT OR REPLACE INTO placed_kits
       (place, id, name, nameUpdatedAt, items, createdAt, updatedAt, deletedAt, extra)
     VALUES ${rows.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?)').join(', ')}`,
    rows.flatMap((row) => [
      row.place, row.id, row.name, row.nameUpdatedAt, row.items, row.createdAt, row.updatedAt, row.deletedAt, row.extra ?? null,
    ])
  );
}

/** Set while this launch's upgrade isn't finished: the shared lists it was
 *  worked out for, and whether those are saved. */
let pending: { shared: string[]; remembered: boolean } | null = null;
/** Changes that have to wait for that, latest version of each. */
const unsavedKits = new Map<string, Kit>();
let finishing: Promise<void> | null = null;

async function readKitRows(db: SQLite.SQLiteDatabase): Promise<KitRow[]> {
  // Not there yet on a phone that had no space for it.
  if (!upToDate && !(await hasTable(db, 'placed_kits'))) return [];
  return db.getAllAsync<KitRow>('SELECT * FROM placed_kits ORDER BY updatedAt DESC');
}

/** Take over what is in the old kits table. Returns every kit there is, also
 *  when saving fails: `pending` is left set then, and says so. */
async function upgradeKits(db: SQLite.SQLiteDatabase, shared: string[]): Promise<KitRow[]> {
  const placed = await readKitRows(db);
  let plan;
  try {
    plan = await planTakeOver(db, shared, placed, rowToKit, kitToRow);
  } catch (err) {
    // On update day that is every kit there is. Later on it isn't.
    const { length } = await db.getAllAsync('SELECT k FROM sync_meta WHERE k = ?', [META_KITS_PLACED_AT]);
    if (length === 0) throw err;
    logError('kits', err, { during: 'look for older' });
    return placed;
  }
  pending = { shared, remembered: !plan.moving };
  try {
    if (plan.moving) {
      await rememberMove(db, plan.moving);
      pending.remembered = true;
    }
    if (!upToDate) await addWhatIsNew(db);
    if (plan.due) await takeOver(db, plan, putKitRows(db));
    pending = null;
    if (plan.drop) await dropOldKits(db).catch(() => {}); // again next launch
  } catch (err) {
    logError('kits', err, { during: 'place' });
  }
  return plan.rows;
}

/** Run one upgrade step at a time. Others wait for it, whatever comes of it. */
function oneAtATime(step: () => Promise<void>): Promise<void> {
  const run = step();
  finishing = run.catch(() => {}).finally(() => {
    finishing = null;
  });
  return run;
}

/**
 * The database, ready for a change to a list or a kit. If the upgrade couldn't
 * be finished at launch, that is tried again first, and then whatever had to
 * wait for it is saved. Saving and removing both start here: were one to wait
 * longer than the other, a list deleted right after an edit would be saved again
 * after it was removed.
 */
async function writable(): Promise<SQLite.SQLiteDatabase> {
  const db = await getDb();
  if (finishing) await finishing;
  else if (pending || unsavedKits.size > 0) {
    // When it fails, the next change or the next launch tries again.
    await oneAtATime(() => finishUpgrade(db)).catch(() => {});
  }
  return db;
}

async function finishUpgrade(db: SQLite.SQLiteDatabase): Promise<void> {
  if (pending) await upgradeKits(db, pending.shared);
  if (pending) return;
  for (const [key, kit] of [...unsavedKits]) {
    await putKitRows(db)([kitToRow(kit)]);
    if (unsavedKits.get(key) === kit) unsavedKits.delete(key);
  }
  await unmarkEarly(db);
}

/** Every saved kit, unchecked (see rowToKit). `sharedLists` are the local ids of
 *  the lists that are shared on this phone: kits an older version left go there. */
export async function loadAllKits(sharedLists: string[]): Promise<unknown[]> {
  const db = await getDb();
  let rows: KitRow[] = [];
  await oneAtATime(async () => {
    pending = null;
    rows = await upgradeKits(db, sharedLists.filter((id) => !sharedEarly.has(id)));
    if (!pending) await unmarkEarly(db).catch(() => {}); // again next launch
  });
  return rows.map(rowToKit);
}

export async function saveKit(kit: Kit): Promise<void> {
  await saveKits([kit]);
}

/** Save the few kits of one action in one step: all of them or none. */
export async function saveKits(kits: Kit[]): Promise<void> {
  if (kits.length === 0) return;
  const db = await writable();
  if (pending && (!pending.remembered || !upToDate)) {
    // Saved now, a kit that still has to be moved could miss some of its places.
    for (const kit of kits) unsavedKits.set(kitKey(kit), kit);
    throw new Error('no space for the kits yet');
  }
  await putKitRows(db)(kits.map(kitToRow));
}

/** Remove a kit's row for good. Only for a kit that has been saved elsewhere. */
export async function removeKitRow(place: string, id: string): Promise<void> {
  const db = await writable();
  unsavedKits.delete(kitKey({ place, id }));
  if (!upToDate) return;
  await db.runAsync('DELETE FROM placed_kits WHERE place = ? AND id = ?', [place, id]);
}

// ---------- Cross-device sync support ----------
// Tombstones let a list delete propagate: without "list X deleted at T" a
// pull would re-adopt X from a paired device. Written on delete (putTombstone)
// and cleared when a list is re-imported (removeTombstone).

export async function putTombstone(id: string, deletedAt: number): Promise<void> {
  const db = await getDb();
  await db.runAsync(
    'INSERT OR REPLACE INTO tombstones (id, deletedAt) VALUES (?, ?)',
    [id, deletedAt]
  );
}

export async function removeTombstone(id: string): Promise<void> {
  const db = await getDb();
  await db.runAsync('DELETE FROM tombstones WHERE id = ?', [id]);
}

export async function getSyncMeta(k: string): Promise<string | null> {
  const db = await getDb();
  const row = await db.getFirstAsync<{ v: string }>(
    'SELECT v FROM sync_meta WHERE k = ?',
    [k]
  );
  return row?.v ?? null;
}

export async function setSyncMeta(k: string, v: string): Promise<void> {
  const db = await getDb();
  await db.runAsync(
    'INSERT OR REPLACE INTO sync_meta (k, v) VALUES (?, ?)',
    [k, v]
  );
}

// ---------- App settings (account-level prefs) ----------

export async function getAppSetting(k: string): Promise<string | null> {
  const db = await getDb();
  const row = await db.getFirstAsync<{ v: string }>(
    'SELECT v FROM app_settings WHERE k = ?',
    [k]
  );
  return row?.v ?? null;
}

export async function setAppSetting(k: string, v: string): Promise<void> {
  const db = await getDb();
  await db.runAsync(
    'INSERT OR REPLACE INTO app_settings (k, v) VALUES (?, ?)',
    [k, v]
  );
}
