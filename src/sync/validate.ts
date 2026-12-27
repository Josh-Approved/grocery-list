/**
 * What a usable list, item, kit and kit item is. The one definition, used both
 * for what arrives over sync and for what is read back from this phone's disk.
 *
 * Four rules hold it together:
 *
 *  1. Anything the app itself wrote, in any version, comes back as the SAME
 *     object. Two phones agree only because they merge the same data, so a
 *     check that quietly changed a healthy record would pull them apart. The
 *     sync simulations assert this on every message they pass.
 *  2. The answer depends on the record alone: not on the time, not on what this
 *     phone already has. Every phone that meets the same bad record makes the
 *     same repair. (How far ahead a list's dates may run does depend on the
 *     phone's clock, so that is a separate step: see healFutureStamps in
 *     data/list.ts. A kit's dates stay as sent: see editDate in store/kits.ts.)
 *  3. A record is repaired rather than dropped wherever something a person
 *     would recognise is left. The clock that a repaired field merges by goes
 *     to 0, so where the repair is made it never beats a healthy copy,
 *     whichever comes first.
 *  4. Fields this version doesn't know are carried along untouched: they belong
 *     to a later version, on someone else's phone.
 */

import {
  clampQty,
  DEFAULT_LIST_NAME,
  type GroceryItem,
  type GroceryList,
} from '../data/list';
import { DEFAULT_KIT_NAME, type Kit, type KitItem } from '../data/kit';
import { DEFAULT_CATEGORY_ORDER } from '../data/categories';
import { canSyncWith } from './share';

/** Most items, kits or kit items accepted in one received collection. No real
 *  message reaches it: the smallest item the app writes is 170 characters and
 *  the smallest kit item 98, so the largest message the transport lets through
 *  holds about 4,600 of one or 7,990 of the other. Never applied to what is
 *  already saved on the phone. */
export const MAX_RECORDS = 8_000;

/** How deeply a field we don't know may be nested. Beyond this it can't be
 *  compared or saved safely, so that one field is left out. */
const MAX_DEPTH = 50;

type Fields = { [key: string]: unknown };

const isRecord = (v: unknown): v is Fields =>
  v !== null && typeof v === 'object' && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';
/** Blank ones too: every version takes any text as an id, and two phones agree
 *  only if both keep the one that was sent. */
const isId = (v: unknown): v is string => typeof v === 'string';
const isStamp = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0;
/** For a date that may be missing: true only when there is one and it is bad. */
const isBadStamp = (v: unknown): boolean => v != null && !isStamp(v);

function isTooDeep(v: unknown, levels = MAX_DEPTH): boolean {
  if (v === null || typeof v !== 'object') return false;
  return levels === 0 || Object.values(v).some((x) => isTooDeep(x, levels - 1));
}

/** `raw` with the fixes applied (undefined removes a field) and without any
 *  field nested too deep, or `raw` itself when there is nothing to fix.
 *  `checked` names a field that has already been looked through. */
function withFixes<T>(raw: Fields, fixes: Fields, checked?: string): T {
  // Own fields only: every object also answers to names like `constructor`.
  const fixed = (key: string) => Object.prototype.hasOwnProperty.call(fixes, key);
  const remove = Object.keys(fixes).filter((key) => fixes[key] === undefined);
  for (const key of Object.keys(raw)) {
    if (key !== checked && !fixed(key) && isTooDeep(raw[key])) remove.push(key);
  }
  if (remove.length === 0 && Object.keys(fixes).length === 0) return raw as T;
  const out = { ...raw, ...fixes };
  for (const key of remove) delete out[key];
  return out as T;
}

/** The checked rows, or the same array when every one was fine. */
function usableRows<T>(raw: unknown[], usable: (row: unknown) => T | null): T[] {
  const rows: T[] = [];
  let same = true;
  for (const r of raw) {
    const row = usable(r);
    if (row === null || row !== r) same = false;
    if (row !== null) rows.push(row);
  }
  return same ? (raw as T[]) : rows;
}

// ---------------------------------------------------------------------------
// Items and kit items
// ---------------------------------------------------------------------------

/** What list items and kit items have in common. Null when nothing is left to
 *  keep: a live row without a name, or a deleted one that doesn't say which. */
function rowFixes(raw: Fields): Fields | null {
  const deleted = isStamp(raw.deletedAt);
  if (deleted ? !isId(raw.id) : typeof raw.name !== 'string') return null;

  const fixes: Fields = {};
  if (typeof raw.name !== 'string') fixes.name = '';
  // Made from the name, so that every phone gives the row the same id.
  if (!isId(raw.id)) fixes.id = `i-${raw.name}`;
  if (!isText(raw.category)) fixes.category = 'Other';
  if (!Number.isFinite(raw.quantity)) fixes.quantity = 1;
  if (isBadStamp(raw.deletedAt)) fixes.deletedAt = undefined;
  // A deletion keeps its date: whatever else is wrong with it, it still says
  // that someone removed this row.
  const damaged = !deleted && Object.keys(fixes).length > 0;
  if (damaged || !isStamp(raw.updatedAt)) fixes.updatedAt = 0;

  if (raw.note !== undefined && typeof raw.note !== 'string') {
    fixes.note = undefined;
    if (!deleted) fixes.updatedAt = 0;
  }
  // Without a usable date of its own a note counts from the item's.
  if (isBadStamp(raw.noteAt) || (raw.noteOf != null && typeof raw.noteOf !== 'string')) {
    if ('noteAt' in raw) fixes.noteAt = undefined;
    if ('noteOf' in raw) fixes.noteOf = undefined;
  }

  // An amount outside the app's range is still what someone meant, so it is
  // brought into range and keeps its date.
  const q = raw.quantity as number;
  if (!('quantity' in fixes) && clampQty(q) !== q) fixes.quantity = clampQty(q);
  return fixes;
}

export function usableItem(raw: unknown): GroceryItem | null {
  const fixes = isRecord(raw) ? rowFixes(raw) : null;
  if (!isRecord(raw) || !fixes) return null;
  if (!isStamp(raw.addedAt)) fixes.addedAt = 0;
  // The check mark merges by its own two dates, so those are what a bad one loses.
  const checkOk = typeof raw.checked === 'boolean';
  if (!checkOk) fixes.checked = false;
  for (const key of ['checkedAt', 'checkedUpdatedAt']) {
    if (key in raw && (!checkOk || isBadStamp(raw[key]))) fixes[key] = undefined;
  }
  return withFixes<GroceryItem>(raw, fixes);
}

export function usableKitItem(raw: unknown): KitItem | null {
  const fixes = isRecord(raw) ? rowFixes(raw) : null;
  return isRecord(raw) && fixes ? withFixes<KitItem>(raw, fixes) : null;
}

// ---------------------------------------------------------------------------
// Lists and kits
// ---------------------------------------------------------------------------

/** What lists and kits have in common. Null when the items can't be read at
 *  all: that is a record to leave alone, not one to treat as empty. */
function holderFixes<T>(
  raw: Fields,
  fallbackName: string,
  usable: (row: unknown) => T | null
): Fields | null {
  if (!isId(raw.id) || !Array.isArray(raw.items)) return null;
  const fixes: Fields = {};
  const items = usableRows(raw.items, usable);
  if (items !== raw.items) fixes.items = items;
  if (!isText(raw.name)) fixes.name = fallbackName;
  if ('name' in fixes || isBadStamp(raw.nameUpdatedAt)) fixes.nameUpdatedAt = 0;
  if (!isStamp(raw.updatedAt)) fixes.updatedAt = 0;
  // Merging keeps the EARLIER creation date, so a stand-in must not be early.
  if (!isStamp(raw.createdAt)) fixes.createdAt = isStamp(raw.updatedAt) ? raw.updatedAt : 0;
  return fixes;
}

/** The sharing identity if its key can work, whatever its length, otherwise
 *  nothing: the list then carries on as one that isn't shared, and can be
 *  shared again. */
function usableIdentity(raw: unknown): GroceryList['shareIdentity'] {
  if (!isRecord(raw) || !canSyncWith(raw.secret)) return undefined;
  return isStamp(raw.createdAt) && !isTooDeep(raw)
    ? (raw as unknown as GroceryList['shareIdentity'])
    : { secret: raw.secret, createdAt: 0 };
}

export function usableList(raw: unknown): GroceryList | null {
  const fixes = isRecord(raw) ? holderFixes(raw, DEFAULT_LIST_NAME, usableItem) : null;
  if (!isRecord(raw) || !fixes) return null;
  const order = raw.categoryOrder;
  if (!Array.isArray(order) || !order.every(isText)) {
    fixes.categoryOrder = Array.isArray(order) ? order.filter(isText) : [...DEFAULT_CATEGORY_ORDER];
    fixes.updatedAt = 0; // the aisle order merges by the list's own date
  }
  if (raw.shareIdentity !== undefined) {
    const identity = usableIdentity(raw.shareIdentity);
    if (identity !== raw.shareIdentity) fixes.shareIdentity = identity;
  }
  return withFixes<GroceryList>(raw, fixes, 'items');
}

export function usableKit(raw: unknown): Kit | null {
  const fixes = isRecord(raw) ? holderFixes(raw, DEFAULT_KIT_NAME, usableKitItem) : null;
  if (!isRecord(raw) || !fixes) return null;
  // A deleted kit goes out without its name (kitsToSend in store/kits.ts).
  if (isStamp(raw.deletedAt) && raw.name === '' && raw.nameUpdatedAt === 0) {
    delete fixes.name;
    delete fixes.nameUpdatedAt;
  }
  if (isBadStamp(raw.deletedAt)) {
    fixes.deletedAt = undefined;
    fixes.updatedAt = 0;
  }
  return withFixes<Kit>(raw, fixes, 'items');
}

// ---------------------------------------------------------------------------
// What arrives over sync: the same, with a bound on how much
// ---------------------------------------------------------------------------

const fits = (rows: unknown): boolean => !Array.isArray(rows) || rows.length <= MAX_RECORDS;

/** A received list, or null when it isn't one we can merge. */
export function receivedList(raw: unknown): GroceryList | null {
  return isRecord(raw) && fits(raw.items) ? usableList(raw) : null;
}

/** The usable kits in a received collection, or null when it isn't one. */
export function receivedKits(raw: unknown): Kit[] | null {
  if (!Array.isArray(raw) || !fits(raw)) return null;
  return usableRows(raw, (kit) => (isRecord(kit) && fits(kit.items) ? usableKit(kit) : null));
}
