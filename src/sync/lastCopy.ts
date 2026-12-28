/**
 * The last copy of a shared list that was deleted on this phone, when it could
 * only go out later.
 *
 * It is what the others have by then, with what this person did added to it.
 * Phones forget deleted items after a while (TOMBSTONE_HORIZON_MS), and a relay
 * may hand this copy out until after that. So it may not hold anything that
 * somebody could have cleared in the meantime. When that can't be told, the item
 * is left out.
 */

import { MAX_TOMBSTONES, TOMBSTONE_HORIZON_MS, type GroceryList } from '../data/list';
import { MAX_SKEW_MS } from './clock';
import { mergeList } from './merge';

/**
 * `ours` is the list as it was here, `theirs` the copies that the relays had from
 * the other phones. Null for nothing to send: with no copy from anyone, nobody
 * can say what is still wanted, and the one this phone left before stays.
 */
export function lastCopy(ours: GroceryList, theirs: GroceryList[], now: number): GroceryList | null {
  if (theirs.length === 0) return null;
  const current = theirs.reduce(mergeList);
  const there = new Map(current.items.map((it) => [it.id, it]));
  const dead = current.items.flatMap((it) => (it.deletedAt != null ? [it.deletedAt] : []));
  // What was added after this can't have been cleared and forgotten since.
  const sure = Math.max(
    now - TOMBSTONE_HORIZON_MS + MAX_SKEW_MS,
    dead.length >= MAX_TOMBSTONES ? Math.min(...dead) : 0
  );
  const items = ours.items.filter((it) => {
    const known = there.get(it.id);
    if (known) return known.deletedAt == null;
    return it.deletedAt != null || it.addedAt > sure;
  });
  return mergeList({ ...ours, items }, current);
}
