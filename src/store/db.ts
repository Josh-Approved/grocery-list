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
import type { Kit } from '../data/kit';
import { logError } from '../feedback/log';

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
  // Migration: columns added after first release, missing on old installs.
  // `nameUpdatedAt` is the name's own merge clock (existing rows stay NULL →
  // rowToList falls back to createdAt); `extra` holds fields this version
  // doesn't know, so that they survive a restart.
  const cols = await _db.getAllAsync<{ name: string }>(
    'PRAGMA table_info(lists)'
  );
  for (const [column, type] of [['nameUpdatedAt', 'INTEGER'], ['extra', 'TEXT']]) {
    if (cols.some((c) => c.name === column)) continue;
    try {
      await _db.execAsync(`ALTER TABLE lists ADD COLUMN ${column} ${type}`);
    } catch (err) {
      // Another connection (a second app instance, a restored background task)
      // may have added the column between the PRAGMA above and here. Losing
      // that race is fine — the column exists either way, and throwing would
      // fail hydration and show an upgrading user an empty list. Anything else
      // is a real error and still propagates.
      if (!/duplicate column name/i.test(String(err))) throw err;
    }
  }
  return _db;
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
  return rows.map(rowToList);
}

export async function saveList(list: GroceryList): Promise<void> {
  const db = await writable();
  await db.runAsync(
    `INSERT OR REPLACE INTO lists
       (id, name, nameUpdatedAt, items, categoryOrder, shareIdentity, createdAt, updatedAt, extra)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      list.id,
      list.name,
      list.nameUpdatedAt,
      JSON.stringify(list.items),
      JSON.stringify(list.categoryOrder),
      list.shareIdentity ? JSON.stringify(list.shareIdentity) : null,
      list.createdAt,
      list.updatedAt,
      extraOf(list, LIST_COLUMNS),
    ]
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

interface OldKitRow {
  id: string;
  name: string;
  nameUpdatedAt: number | null;
  items: string;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
}
interface KitRow extends OldKitRow {
  place: string;
  extra?: string | null;
}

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

/** sync_meta keys written by the step below. */
export const META_KITS_PLACED_AT = 'kitsPlacedAt';
/** The one shared list this phone's kits went to, where new kits start too. */
export const META_KITS_HOME = 'kitsHome';
/** 'one' or 'several' shared lists: the "what changed" note is still to show. */
export const META_WHATS_NEW = 'whatsNew';

/** How long the kits stay in the table older versions used, after the move. */
export const KEEP_OLD_KITS_MS = 90 * 24 * 3600 * 1000;

/** Set while the move hasn't been saved: the shared lists it was worked out for.
 *  Another try uses these, not the lists of that moment, or kits could go to a
 *  list that was shared in between. */
let unplaced: string[] | null = null;

const sqlText = (text: string) => `'${text.replace(/'/g, "''")}'`;

/**
 * Up to 1.0.15 kits had no place: every kit went to every shared list. This
 * gives each one its place, once. With no shared list a kit stays this person's
 * own; otherwise every shared list gets its copy under the same id, deleted ones
 * included, so that phones making this same move by themselves end up with the
 * same kits. Rows are copied as they are, unreadable ones too.
 *
 * It is one transaction, so it happens whole or not at all. The old table is
 * only read, and is kept for a while afterwards.
 */
async function placeOldKits(
  db: SQLite.SQLiteDatabase,
  sharedLists: string[],
  hasOldKits: boolean
): Promise<void> {
  const places = sharedLists.length > 0 ? sharedLists : [''];
  const meta: [string, string][] = [[META_KITS_PLACED_AT, String(Date.now())]];
  if (sharedLists.length > 0) meta.push([META_WHATS_NEW, sharedLists.length === 1 ? 'one' : 'several']);
  if (hasOldKits && sharedLists.length === 1) {
    const live = await db.getAllAsync('SELECT id FROM kits WHERE deletedAt IS NULL LIMIT 1');
    if (live.length > 0) meta.push([META_KITS_HOME, sharedLists[0]]);
  }
  const columns = 'id, name, nameUpdatedAt, items, createdAt, updatedAt, deletedAt';
  // OR IGNORE: on a second try, what was changed since the first one stays.
  const copies = hasOldKits
    ? places.map(
        (place) =>
          `INSERT OR IGNORE INTO placed_kits (place, ${columns}) SELECT ${sqlText(place)}, ${columns} FROM kits;`
      )
    : [];
  try {
    await db.execAsync(
      [
        'BEGIN IMMEDIATE;',
        ...copies,
        ...meta.map(([k, v]) => `INSERT OR REPLACE INTO sync_meta (k, v) VALUES (${sqlText(k)}, ${sqlText(v)});`),
        'COMMIT;',
      ].join('\n')
    );
  } catch (err) {
    await db.execAsync('ROLLBACK;').catch(() => {}); // nothing was begun
    throw err;
  }
}

async function hasTable(db: SQLite.SQLiteDatabase, name: string): Promise<boolean> {
  const rows = await db.getAllAsync(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
    [name]
  );
  return rows.length > 0;
}

let placing: Promise<void> | null = null;

/**
 * The database, ready for a change to a list or a kit. If the kits couldn't be
 * given their places at launch, that is tried again first. Saving and removing
 * both start here: were one to wait longer than the other, a list deleted right
 * after an edit would be saved again after it was removed.
 */
async function writable(): Promise<SQLite.SQLiteDatabase> {
  const db = await getDb();
  if (unplaced) {
    placing ??= placeOldKits(db, unplaced, true)
      .then(() => {
        unplaced = null;
      })
      .catch(() => {}) // the next change, or the next launch, tries again
      .finally(() => {
        placing = null;
      });
    await placing;
  }
  return db;
}

/** Every saved kit, unchecked (see rowToList). The first call after an update
 *  from 1.0.15 or earlier gives the kits their places; `sharedLists` are the
 *  local ids of the lists that are shared on this phone. */
export async function loadAllKits(sharedLists: string[]): Promise<unknown[]> {
  const db = await getDb();
  const read = () => db.getAllAsync<KitRow>('SELECT * FROM placed_kits ORDER BY updatedAt DESC');
  unplaced = null;
  const placedAt = await db.getFirstAsync<{ v: string }>('SELECT v FROM sync_meta WHERE k = ?', [
    META_KITS_PLACED_AT,
  ]);
  if (placedAt) {
    if (Date.now() - Number(placedAt.v) > KEEP_OLD_KITS_MS) {
      await db.execAsync('DROP TABLE IF EXISTS kits').catch(() => {}); // again next launch
    }
    return (await read()).map(rowToKit);
  }

  const hasOldKits = await hasTable(db, 'kits');
  try {
    await placeOldKits(db, sharedLists, hasOldKits);
    return (await read()).map(rowToKit);
  } catch (err) {
    logError('kits', err, { during: 'place' });
    // Nothing was saved. Show the kits in the places they are going to.
    unplaced = [...sharedLists];
    const rows = await read();
    const here = new Set(rows.map((r) => JSON.stringify([r.place, r.id])));
    const old = hasOldKits ? await db.getAllAsync<OldKitRow>('SELECT * FROM kits ORDER BY updatedAt DESC') : [];
    for (const place of sharedLists.length > 0 ? sharedLists : ['']) {
      for (const row of old) {
        if (!here.has(JSON.stringify([place, row.id]))) rows.push({ ...row, place });
      }
    }
    return rows.map(rowToKit);
  }
}

export async function saveKit(kit: Kit): Promise<void> {
  await saveKits([kit]);
}

/** Save the few kits of one action in one step: all of them or none. */
export async function saveKits(kits: Kit[]): Promise<void> {
  if (kits.length === 0) return;
  const db = await writable();
  await db.runAsync(
    `INSERT OR REPLACE INTO placed_kits
       (place, id, name, nameUpdatedAt, items, createdAt, updatedAt, deletedAt, extra)
     VALUES ${kits.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?)').join(', ')}`,
    kits.flatMap((kit) => [
      kit.place ?? '',
      kit.id,
      kit.name,
      kit.nameUpdatedAt,
      JSON.stringify(kit.items),
      kit.createdAt,
      kit.updatedAt,
      kit.deletedAt ?? null,
      extraOf(kit, KIT_COLUMNS),
    ])
  );
}

/** Remove a kit's row for good. Only for a kit that has been saved elsewhere. */
export async function removeKitRow(place: string, id: string): Promise<void> {
  const db = await writable();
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
