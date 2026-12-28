/**
 * Kits in the table that versions up to 1.0.15 use (`kits`), and how they get
 * into this version's (`placed_kits`).
 *
 * Up to 1.0.15 kits had no place: every kit went to every shared list. The first
 * launch after an update gives each one its place. With no shared list a kit
 * stays this person's own; otherwise every shared list gets its copy under the
 * same id, deleted ones included, so that phones making this same move by
 * themselves end up with the same kits.
 *
 * Someone can go back to an older version and update again. So every launch looks
 * whether that table holds anything new, and takes that over too. The table is
 * only ever read, and is removed once it has held nothing new for a long time.
 *
 * Every write here is one statement, and doing any of them again changes
 * nothing. So it can stop anywhere, and the next try finishes it.
 */

import type * as SQLite from 'expo-sqlite';
import { latestKitStamp, visibleKitItems, type Kit } from '../data/kit';
import { noteMark } from '../data/note';
import { mergeKit } from '../sync/mergeKits';
import { usableKit } from '../sync/validate';

export interface OldKitRow {
  id: string;
  name: string;
  nameUpdatedAt: number | null;
  items: string;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
}
export interface KitRow extends OldKitRow {
  place: string;
  extra?: string | null;
}

/** sync_meta keys. When the kits first got their places: */
export const META_KITS_PLACED_AT = 'kitsPlacedAt';
/** The one shared list this phone's kits went to, where new kits start too. */
export const META_KITS_HOME = 'kitsHome';
/** 'one' or 'several' shared lists: the "what changed" note is still to show. */
export const META_WHATS_NEW = 'whatsNew';
/** Set while a move isn't finished: which kits go where. Another try uses this,
 *  not the lists of that moment, or kits could go to a list that was shared in
 *  between. */
const META_MOVING = 'kitsMoving';
/** What the old table held when it was last taken over: a mark for each kit. */
const META_TAKEN = 'kitsTaken';
/** How long the old table has held nothing new. */
const META_KEPT = 'kitsOldKept';

const DAY = 24 * 3600 * 1000;
/** How long the kits stay in the old table after they were taken over. */
export const KEEP_OLD_KITS_MS = 90 * DAY;
/** The most that counts between two launches: a phone clock that was wrong and
 *  jumps ahead must not use up the 90 days at once. */
const MOST_AT_ONCE_MS = 30 * DAY;

/** Which kits are moving, and to which lists. `ids` is null for all of them. */
export interface Moving {
  to: string[];
  ids: string[] | null;
}

export interface TakeOver {
  /** Every kit as it will be when this is done, for the screens. */
  rows: KitRow[];
  /** Whether anything still has to be written. */
  due: boolean;
  first: boolean;
  /** Null when no kit needs a place. */
  moving: Moving | null;
  /** Kits to copy to their places as they are. */
  fresh: string[];
  /** Kits that were here already and changed in the old table since. */
  changed: KitRow[];
  meta: [string, string][];
  /** The old table has been kept long enough and holds nothing new. */
  drop: boolean;
}

const COLUMNS = 'id, name, nameUpdatedAt, items, createdAt, updatedAt, deletedAt';
const keyOf = (row: { place: string; id: string }) => JSON.stringify([row.place, row.id]);
const markOf = (row: OldKitRow) =>
  noteMark(JSON.stringify([row.name, row.nameUpdatedAt, row.items, row.createdAt, row.updatedAt, row.deletedAt]));

export async function hasTable(db: SQLite.SQLiteDatabase, name: string): Promise<boolean> {
  const rows = await db.getAllAsync("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?", [name]);
  return rows.length > 0;
}

function readMeta<T>(text: string | undefined, usable: (v: unknown) => v is T): T | null {
  if (!text) return null;
  try {
    const value: unknown = JSON.parse(text);
    return usable(value) ? value : null;
  } catch {
    return null;
  }
}
const isObject = (v: unknown): v is { [k: string]: unknown } => v !== null && typeof v === 'object' && !Array.isArray(v);
const isTexts = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');
const isMoving = (v: unknown): v is Moving => isObject(v) && isTexts(v.to) && (v.ids === null || isTexts(v.ids));
const isTaken = (v: unknown): v is [string, string][] =>
  Array.isArray(v) && v.every((x) => isTexts(x) && x.length === 2);
const isKept = (v: unknown): v is { at: number; ms: number } =>
  isObject(v) && Number.isFinite(v.at) && Number.isFinite(v.ms);

const asLive = ({ deletedAt: _deletedAt, nowId: _nowId, place: _place, ...kit }: Kit): Kit => kit;
/** What a person sees of a kit. */
const looksOf = (kit: Kit) =>
  JSON.stringify([
    kit.name,
    visibleKitItems(kit).map((it) => JSON.stringify([it.id, it.name, it.quantity, it.note ?? '', it.category])).sort(),
  ]);

/**
 * A kit that is here already and was changed in the old table since. Its copies
 * get the change, wherever it is.
 *
 * Where it has been deleted here, it stays deleted. If it was changed there after
 * that, or has something in it that was never here (from somebody who hadn't heard
 * of the deletion), it comes back as just this person's: it may have been taken off
 * a list on purpose. `next` are the kits it went on as. Null when it can't be read,
 * and then the old table is kept.
 *
 * Where it has been deleted there, that may have been done by anyone, on any list
 * that phone was on: older versions have one pile of kits and don't say. So it only
 * counts for the list it is known to come from: the one whose copy was deleted at
 * that very moment, or the only shared list there is. If a list was deleted here
 * meanwhile (`listLeft`), it may have been that one. A kit that is just this
 * person's always stays, also when that is because its list was deleted. A copy on another list stays too, dated after the
 * deletion, as the older version has already told the people on that list. That
 * can bring a kit back that this person deleted themselves, but not lose one.
 */
function changedCopies(
  row: OldKitRow,
  copies: KitRow[],
  next: KitRow[],
  shared: string[],
  listLeft: boolean,
  read: (row: KitRow) => unknown,
  write: (kit: Kit) => KitRow
): KitRow[] | null {
  const theirs = usableKit(read({ ...row, place: '' }));
  const ours = copies.map((copy) => usableKit(read(copy)));
  if (!theirs || ours.some((kit) => kit === null)) return null;
  const isLive = (kit: Kit) => kit.deletedAt == null;
  const places = new Set([...shared, ...copies.flatMap(({ place }) => (place ? [place] : []))]);
  const isAccountedFor = (ours as Kit[]).some((kit) => kit.deletedAt === theirs.deletedAt);
  const deletedOn = isAccountedFor || listLeft || places.size > 1 ? null : shared[0];
  const out: Kit[] = [];
  for (const kit of ours as Kit[]) {
    if (!isLive(kit) && isLive(theirs) && kit.place) out.push(kit);
    else if (isLive(kit) && !isLive(theirs) && (!kit.place || kit.place !== deletedOn)) {
      // What else was changed there still counts.
      const kept = mergeKit(kit, { ...theirs, deletedAt: undefined });
      const deleted = Math.max(theirs.updatedAt, theirs.deletedAt!);
      out.push({ ...kept, updatedAt: kit.place ? Math.max(kit.updatedAt, deleted + 1) : kit.updatedAt });
    }
    else out.push(mergeKit(kit, theirs));
  }
  const last = Math.max(...(ours as Kit[]).map((kit) => Math.max(kit.updatedAt, kit.deletedAt ?? 0)));
  if (isLive(theirs) && !out.some(isLive)) {
    // Together with what is known here, so that an item removed here stays removed.
    const all = (ours as Kit[]).reduce((a, b) => mergeKit(a, asLive(b)), asLive(theirs));
    const known = [...(ours as Kit[]), ...next.flatMap((kit) => usableKit(read(kit)) ?? [])];
    const isKnown = known.some((kit) => looksOf(mergeKit(asLive(kit), asLive(theirs))) === looksOf(kit));
    if (latestKitStamp(theirs) > last || !isKnown) out.push(all);
  }
  return out.map(write);
}

/**
 * What is in the old table and not yet in the new one. Only reads. `shared` are
 * the local ids of the lists that are shared on this phone now; `placed` the rows
 * of the new table, which may not be there yet.
 */
export async function planTakeOver(
  db: SQLite.SQLiteDatabase,
  shared: string[],
  placed: KitRow[],
  read: (row: KitRow) => unknown,
  write: (kit: Kit) => KitRow
): Promise<TakeOver> {
  const saved = new Map(
    (
      await db.getAllAsync<{ k: string; v: string }>('SELECT k, v FROM sync_meta WHERE k IN (?, ?, ?, ?)', [
        META_KITS_PLACED_AT,
        META_MOVING,
        META_TAKEN,
        META_KEPT,
      ])
    ).map(({ k, v }) => [k, v])
  );
  const placedAt = saved.get(META_KITS_PLACED_AT);
  const first = placedAt === undefined;
  const old = (await hasTable(db, 'kits'))
    ? await db.getAllAsync<OldKitRow>('SELECT * FROM kits ORDER BY updatedAt DESC')
    : null;

  const unfinished = readMeta(saved.get(META_MOVING), isMoving);
  const known = readMeta(saved.get(META_TAKEN), isTaken);
  const taken = new Map(known ?? []);
  const copies = new Map<string, KitRow[]>();
  for (const row of placed) copies.set(row.id, [...(copies.get(row.id) ?? []), row]);

  const news = (old ?? []).filter((row) => {
    if (first) return true;
    // Moved by a version that kept no marks.
    if (!known && !copies.has(row.id) && Math.max(row.updatedAt, row.deletedAt ?? 0) <= Number(placedAt)) return false;
    return taken.get(row.id) !== markOf(row);
  });
  const waiting = new Set(unfinished?.ids ?? []);
  const isFresh = (row: OldKitRow) => first || waiting.has(row.id) || !copies.has(row.id);
  const fresh = news.filter(isFresh);
  const to = unfinished?.to ?? shared;
  const moving: Moving | null = fresh.length > 0 ? { to, ids: first ? null : fresh.map((row) => row.id) } : null;

  const kept = readMeta(saved.get(META_KEPT), isKept);
  const listLeft =
    (await db.getAllAsync('SELECT id FROM tombstones WHERE deletedAt >= ? LIMIT 1', [kept?.at ?? 0])).length > 0;
  const unread = new Set<string>();
  const changed: KitRow[] = [];
  for (const row of news) {
    if (isFresh(row)) continue;
    const ours = copies.get(row.id)!;
    const newIds = ours.flatMap((copy) => usableKit(read(copy))?.nowId ?? []);
    const goneOnAs = newIds.flatMap((id) => copies.get(id) ?? []);
    const next = changedCopies(row, ours, goneOnAs, shared, listLeft, read, write);
    if (next) changed.push(...next);
    else unread.add(row.id);
  }

  const rows = new Map(placed.map((row) => [keyOf(row), row]));
  for (const row of changed) rows.set(keyOf(row), row);
  for (const place of to.length > 0 ? to : ['']) {
    for (const row of fresh) {
      const copy = { ...row, place };
      if (!rows.has(keyOf(copy))) rows.set(keyOf(copy), copy);
    }
  }

  const now = Date.now();
  const isNew = first || news.length > unread.size;
  const ms = (kept?.ms ?? 0) + Math.max(0, Math.min(now - (kept?.at ?? now), MOST_AT_ONCE_MS));
  const drop = old !== null && !isNew && unread.size === 0 && ms >= KEEP_OLD_KITS_MS;

  const meta: [string, string][] = [];
  if (first) {
    meta.push([META_KITS_PLACED_AT, String(now)]);
    if (to.length > 0) meta.push([META_WHATS_NEW, to.length === 1 ? 'one' : 'several']);
    if (to.length === 1 && fresh.some((row) => row.deletedAt == null)) meta.push([META_KITS_HOME, to[0]]);
  }
  if (old && isNew) {
    const marks = old.filter((row) => !unread.has(row.id)).map((row) => [row.id, markOf(row)]);
    meta.push([META_TAKEN, JSON.stringify(marks)], [META_KEPT, JSON.stringify({ at: now, ms: 0 })]);
  } else if (old && (!kept || now < kept.at || now - kept.at >= DAY)) {
    meta.push([META_KEPT, JSON.stringify({ at: now, ms })]);
  }
  // Last, and in the same statement as the rest: from here on it is finished.
  if (saved.get(META_MOVING) || moving) meta.push([META_MOVING, '']);

  return {
    rows: news.length === 0 ? placed : [...rows.values()].sort((a, b) => b.updatedAt - a.updatedAt),
    due: isNew || meta.length > 0,
    first,
    moving,
    fresh: fresh.map((row) => row.id),
    changed,
    meta,
    drop,
  };
}

/** Remember where the kits are going before any of them moves. */
export async function rememberMove(db: SQLite.SQLiteDatabase, moving: Moving): Promise<void> {
  await db.runAsync('INSERT OR REPLACE INTO sync_meta (k, v) VALUES (?, ?)', [META_MOVING, JSON.stringify(moving)]);
}

/** SQLite takes a limited number of values in one statement. */
const AT_ONCE = 500;
function* chunks<T>(all: T[], size = AT_ONCE): Generator<T[]> {
  for (let i = 0; i < all.length; i += size) yield all.slice(i, i + size);
}
const marks = (n: number, one = '?') => Array.from({ length: n }, () => one).join(', ');

/** Carry out a plan. `save` writes rows of the new table in one statement. */
export async function takeOver(
  db: SQLite.SQLiteDatabase,
  plan: TakeOver,
  save: (rows: KitRow[]) => Promise<void>
): Promise<void> {
  if (plan.moving) {
    const places = plan.moving.to.length > 0 ? plan.moving.to : [''];
    for (const ids of chunks(plan.fresh)) {
      // As they are, unreadable ones too. OR IGNORE: on a second try, what was
      // changed since the first one stays.
      await db.runAsync(
        `INSERT OR IGNORE INTO placed_kits (place, ${COLUMNS})
         SELECT p.place, ${COLUMNS} FROM kits, (${places.map(() => 'SELECT ? AS place').join(' UNION ALL ')}) AS p
         WHERE id IN (${marks(ids.length)})`,
        [...places, ...ids]
      );
    }
  }
  for (const rows of chunks(plan.changed)) await save(rows);
  if (plan.meta.length > 0) {
    await db.runAsync(
      `INSERT OR REPLACE INTO sync_meta (k, v) VALUES ${marks(plan.meta.length, '(?, ?)')}`,
      plan.meta.flat()
    );
  }
}

/** Remove the old table. The marks are emptied after it, not before: whatever an
 *  older version puts in a new one later then counts as new. */
export async function dropOldKits(db: SQLite.SQLiteDatabase): Promise<void> {
  await db.execAsync('DROP TABLE IF EXISTS kits');
  await db.runAsync('INSERT OR REPLACE INTO sync_meta (k, v) VALUES (?, ?)', [META_TAKEN, '[]']);
}
