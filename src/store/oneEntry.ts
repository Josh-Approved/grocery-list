/**
 * One entry on this phone for each shared list.
 *
 * Joining while the lists couldn't be read can save the same shared list a
 * second time. Only one of the two is kept up to date, so what is done to the
 * other, or to a kit on it, reaches nobody. At launch the two become one again,
 * the way copies from two phones do: nothing on either is lost.
 */

import type { Kit } from '../data/kit';
import type { GroceryList } from '../data/list';
import { mergeList } from '../sync/merge';
import { mergeKits } from '../sync/mergeKits';
import { sharedSecret } from './kitPlaces';

export interface OneEntry {
  lists: GroceryList[];
  /** The entries that others were merged into. */
  joined: GroceryList[];
  /** The id of each entry that went, and of the one it is part of now. */
  into: Map<string, string>;
}

export function oneEntryEach(lists: GroceryList[]): OneEntry {
  const bySecret = new Map<string, GroceryList[]>();
  for (const list of lists) {
    const secret = sharedSecret(list);
    if (secret) bySecret.set(secret, [...(bySecret.get(secret) ?? []), list]);
  }
  const into = new Map<string, string>();
  const joined = new Map<string, GroceryList>();
  for (const entries of bySecret.values()) {
    if (entries.length < 2) continue;
    // The first one there ever was, so that it is the same one every time.
    const [first, ...others] = [...entries].sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1));
    joined.set(first.id, others.reduce(mergeList, first));
    for (const other of others) into.set(other.id, first.id);
  }
  if (into.size === 0) return { lists, joined: [], into };
  return {
    lists: lists.filter((l) => !into.has(l.id)).map((l) => joined.get(l.id) ?? l),
    joined: [...joined.values()],
    into,
  };
}

/** The kits of entries that went, on the entry they are part of now. */
export function kitsOnOneEntry(
  kits: Kit[],
  into: ReadonlyMap<string, string>
): { kits: Kit[]; saved: Kit[]; gone: Kit[] } {
  const gone = kits.filter((k) => k.place !== undefined && into.has(k.place));
  if (gone.length === 0) return { kits, saved: [], gone };
  const saved = new Map<string, Kit[]>();
  for (const place of new Set(gone.map((k) => into.get(k.place!)!))) {
    const theirs = gone.filter((k) => into.get(k.place!) === place);
    const here = kits.filter((k) => k.place === place);
    saved.set(place, mergeKits(here, theirs).map((k) => ({ ...k, place })));
  }
  const out = kits.filter((k) => !gone.includes(k) && !(k.place !== undefined && saved.has(k.place)));
  const moved = [...saved.values()].flat();
  return { kits: [...moved, ...out], saved: moved, gone };
}
