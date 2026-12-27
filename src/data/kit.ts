/**
 * Kit data model + pure helpers.
 *
 * A "kit" is a reusable bundle of items you buy together for one thing you make
 * — a chicken-salad kit is rotisserie chicken + celery + mayo, NOT the salt and
 * pepper you always have. Deliberately not called a recipe: it carries no
 * method, only the short shopping shortlist. Selecting a kit on a list drops its
 * items onto that list in one tap.
 *
 * UI-agnostic and pure. The shape is CRDT-ready, exactly like data/list.ts:
 * every kit AND every kit item carries `updatedAt` + a soft-delete `deletedAt`
 * tombstone, so a place's kits merge across devices as a record set (mergeKits
 * → mergeRecordSet) with tombstones — never file-level last-write-wins.
 *
 * A kit lives in ONE PLACE: one shared list, or just this person. Everyone on
 * that list has it, over the list's own sync channel (sync/index.ts), and a
 * kit that is just yours never leaves the phone. It can be used on any list.
 */

import { makeId } from '../lib/id';
import { now as clockNow } from '../sync/clock';
import { type Category, inferCategory } from './categories';
import { clampQty } from './list';

export const DEFAULT_KIT_NAME = 'New kit';

/** Most items a kit takes. One that has more already keeps them. */
export const MAX_KIT_ITEMS = 100;

/** Clamp an ingredient quantity to the same 1..MAX_QTY range as list items. */
export const clampKitItem = clampQty;

/** One ingredient in a kit. Mirrors the merge-relevant fields of GroceryItem
 *  (id / quantity / category / updatedAt / deletedAt) so it flows through the
 *  same per-record merge, and carries the remembered quantity + aisle onto the
 *  list when the kit is added. No `checked` — a kit is never shopped. */
export interface KitItem {
  id: string;
  name: string;
  /** Integer, 1..MAX_QTY. Remembered, and carried onto the list. */
  quantity: number;
  /** "500 g". Goes on the list with the item. */
  note?: string;
  /** When the note was written, and which words that date is for: note.ts. */
  noteAt?: number;
  noteOf?: string;
  category: Category;
  updatedAt: number;
  /** Soft-delete tombstone (ms). Set instead of removing so a delete survives
   *  a cross-device merge. UI treats `deletedAt != null` as gone. */
  deletedAt?: number;
}

export interface Kit {
  id: string;
  name: string;
  /** When the name was last set by a person — merges on its own clock, exactly
   *  like GroceryList.nameUpdatedAt, so an item edit never lets a stale name win. */
  nameUpdatedAt: number;
  items: KitItem[];
  createdAt: number;
  updatedAt: number;
  /** Kit-level soft-delete tombstone. The kit collection is a record set; a
   *  deleted kit stays present with this set so the delete converges instead of
   *  the kit being re-adopted from a paired device. */
  deletedAt?: number;
  /** Where the kit lives: the local id of a shared list, absent for a kit that
   *  is just this person's. This phone's own note: it is never sent, and never
   *  taken from a copy that arrives. A list that isn't shared here (any more)
   *  counts as just this person: see placeOf. */
  place?: string;
  /** On a deleted kit that lives on under a new id: that id. */
  nowId?: string;
}

/** Which kit, among all this phone has: one id can be in two places. */
export function kitKey(kit: Pick<Kit, 'id' | 'place'>): string {
  if (kit.place) return `${kit.place}/${kit.id}`;
  return kit.id.includes('/') ? `/${kit.id}` : kit.id;
}

// ---------------------------------------------------------------------------
// Construction
// ---------------------------------------------------------------------------

export function makeKit(name?: string): Kit {
  const now = clockNow();
  return {
    id: makeId('k'),
    name: (name ?? '').trim() || DEFAULT_KIT_NAME,
    nameUpdatedAt: now,
    items: [],
    createdAt: now,
    updatedAt: now,
  };
}

export function makeKitItem(
  name: string,
  locale: string = 'en',
  category?: Category,
  quantity: number = 1
): KitItem {
  const now = clockNow();
  return {
    id: makeId('ki'),
    name: name.trim(),
    quantity: clampQty(quantity),
    // A known category (e.g. from the seed catalog) wins; otherwise guess from
    // the name in the active language so it lands in the right aisle on the list.
    category: category ?? inferCategory(name, locale),
    updatedAt: now,
  };
}

// ---------------------------------------------------------------------------
// Selectors (pure)
// ---------------------------------------------------------------------------

/** Kits the user can see — tombstoned ones are gone. Caller sorts for the UI. */
export function visibleKits(kits: Kit[]): Kit[] {
  return kits.filter((k) => k.deletedAt == null);
}

/** Items in a kit the user can see — tombstoned ones are gone. */
export function visibleKitItems(kit: Kit): KitItem[] {
  return kit.items.filter((it) => it.deletedAt == null);
}

/** Count of live items in a kit. */
export function kitItemCount(kit: Kit): number {
  return visibleKitItems(kit).length;
}

/** Whether the kit takes no more items. */
export function isKitFull(kit: Kit): boolean {
  return kitItemCount(kit) >= MAX_KIT_ITEMS;
}

/** Case-insensitive lookup of an active (non-deleted) item by name — used to
 *  merge a re-added duplicate into the existing row instead of stacking two
 *  identical ingredients (mirrors data/list.ts findActiveByName). */
export function findActiveKitItemByName(
  kit: Kit,
  name: string
): KitItem | undefined {
  const n = name.trim().toLowerCase();
  return visibleKitItems(kit).find((it) => it.name.toLowerCase() === n);
}

/** The newest stamp anywhere in a kit (see latestStamp in data/list.ts). */
export function latestKitStamp(kit: Kit): number {
  let latest = Math.max(kit.updatedAt, kit.nameUpdatedAt ?? 0, kit.deletedAt ?? 0);
  for (const it of kit.items) latest = Math.max(latest, it.updatedAt, it.deletedAt ?? 0);
  return latest;
}
