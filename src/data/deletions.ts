/**
 * Every item deleted from a list on this phone, by id, with the date.
 *
 * A deleted item stays in the list as a marker so that the delete reaches the
 * other phones, but the markers go with every message, so they are dropped after
 * a while (pruneTombstones). From then on nothing in the list says the item was
 * deleted, and any old copy that turns up would bring it back. This record is
 * what remembers. It stays on this phone and is never sent, so it can be kept.
 */

import type { GroceryItem, GroceryList } from './list';

export type Deletions = { [itemId: string]: number };

/** Most kept for one list, newest first: far more than anyone deletes by hand. */
export const MAX_DELETIONS = 5_000;

/** `known`, plus the markers in `before` that are gone from `after`. The same
 *  object when there are none. */
export function rememberDropped(
  known: Deletions,
  before: GroceryList,
  after: GroceryList
): Deletions {
  if (before === after) return known;
  const left = new Set(after.items.map((it) => it.id));
  const dropped = before.items.filter((it) => it.deletedAt != null && !left.has(it.id));
  if (dropped.length === 0) return known;
  const all = new Map(Object.entries(known));
  for (const it of dropped) all.set(it.id, Math.max(all.get(it.id) ?? 0, it.deletedAt ?? 0));
  return Object.fromEntries([...all].sort((a, b) => b[1] - a[1]).slice(0, MAX_DELETIONS));
}

/** `local` with the markers put back for whatever `remote` still holds live and
 *  this phone remembers deleting. The merge then settles it as always: the
 *  delete wins unless the item was changed after it, and it is sent on, so a
 *  phone that had only the old copy drops the item too. */
export function withRemembered(
  local: GroceryList,
  remote: GroceryList,
  known: Deletions
): GroceryList {
  const here = new Set(local.items.map((it) => it.id));
  const back: GroceryItem[] = [];
  for (const it of remote.items) {
    const at = Object.prototype.hasOwnProperty.call(known, it.id) ? known[it.id] : undefined;
    if (at === undefined || it.deletedAt != null || here.has(it.id)) continue;
    here.add(it.id);
    back.push({
      id: it.id,
      name: '',
      quantity: 1,
      category: it.category,
      checked: false,
      addedAt: Math.min(it.addedAt, at),
      updatedAt: at,
      deletedAt: at,
    });
  }
  return back.length > 0 ? { ...local, items: [...local.items, ...back] } : local;
}

/** The record as saved, by list, leaving out whatever can't be used. */
export function readDeletions(saved: string | null): Map<string, Deletions> {
  const out = new Map<string, Deletions>();
  try {
    for (const [list, items] of Object.entries(JSON.parse(saved ?? '{}') as object)) {
      const good = Object.entries(items as object).filter(
        ([, at]) => typeof at === 'number' && Number.isFinite(at) && at >= 0
      );
      if (good.length > 0) out.set(list, Object.fromEntries(good) as Deletions);
    }
  } catch {
    /* nothing that can be read */
  }
  return out;
}

export function writeDeletions(all: Map<string, Deletions>): string {
  return JSON.stringify(Object.fromEntries(all));
}
