/**
 * Adding a kit to a list, in one tap, and knowing that it was done.
 *
 * This phone remembers which rows each kit added to each list, to be able to
 * ask before the same kit is added a second time by mistake. That is only ever
 * about this phone's own taps, and is never sent.
 */

import { create } from 'zustand';
import { visibleItems, type GroceryList } from '../data/list';
import { visibleKitItems, visibleKits } from '../data/kit';
import { getSyncMeta, setSyncMeta } from './db';
import { followKit } from './kitPlaces';
import { useKitsStore } from './kits';
import { useListsStore } from './lists';

const META = 'kitAdds';

/** list id → kit key → the ids of the rows it put there or raised. */
type Adds = { [listId: string]: { [kit: string]: string[] } };

export const useKitAddsStore = create<{ adds: Adds }>()(() => ({ adds: {} }));

const own = <T>(o: { [k: string]: T } | undefined, k: string): T | undefined =>
  o && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined;

/** Read what was known when the app last closed. */
export async function loadKitAdds(): Promise<void> {
  try {
    const saved: unknown = JSON.parse((await getSyncMeta(META)) ?? '{}');
    if (saved === null || typeof saved !== 'object') return;
    // What was added while this was being read counts too.
    useKitAddsStore.setState(({ adds }) => ({ adds: { ...(saved as Adds), ...adds } }));
  } catch {
    // Not known, then: a second tap adds without asking, as it always did.
  }
}

/** Whether this kit was added to the list and at least one of the rows it added
 *  isn't crossed off yet. */
export function isKitWaiting(adds: Adds, list: GroceryList, kitKey: string): boolean {
  const ids = own(own(adds, list.id), kitKey);
  if (!Array.isArray(ids)) return false;
  return visibleItems(list).some((it) => !it.checked && ids.includes(it.id));
}

function remember(listId: string, kitKey: string, ids: string[] | null): void {
  const lists = useListsStore.getState().lists;
  const { adds } = useKitAddsStore.getState();
  const next: Adds = {};
  // Only what is still waiting is worth keeping.
  for (const list of lists) {
    const kept = Object.entries(own(adds, list.id) ?? {}).filter(
      ([key]) => (list.id !== listId || key !== kitKey) && isKitWaiting(adds, list, key)
    );
    if (list.id === listId && ids) kept.push([kitKey, ids]);
    if (kept.length > 0) next[list.id] = Object.fromEntries(kept);
  }
  useKitAddsStore.setState({ adds: next });
  setSyncMeta(META, JSON.stringify(next)).catch(() => {});
}

export interface KitAdded {
  /** The kit has no items, so there was nothing to add. */
  empty: boolean;
  /** Rows on the list that this changed: new, brought back or raised. */
  count: number;
  /** The names of those that were already wanted there. */
  raised: string[];
  /** Puts the list back as it was, numbers and notes included. */
  undo: () => void;
}

/** Put a kit's items on a list. Asks nothing: see isKitWaiting. */
export function addKitToList(listId: string, key: string): KitAdded {
  const { kits } = useKitsStore.getState();
  const kitKey = followKit(kits, key);
  const kit = useKitsStore.getState().getKit(kitKey);
  const items = kit && kit.deletedAt == null ? visibleKitItems(kit) : [];
  if (!kit || items.length === 0) return { empty: true, count: 0, raised: [], undo: () => {} };

  const { addKitItems, undoKitItems } = useListsStore.getState();
  const done = addKitItems(listId, items, {
    name: kit.name,
    allNames: [...new Set(visibleKits(kits).map((k) => k.name))],
  });
  const ids = [...done.added, ...[...done.revived, ...done.raised].map((r) => r.after)].map((it) => it.id);
  const before = own(own(useKitAddsStore.getState().adds, listId), kitKey);
  if (ids.length > 0) remember(listId, kitKey, [...new Set([...(before ?? []), ...ids])]);
  return {
    empty: false,
    count: ids.length,
    raised: done.raised.map((r) => r.after.name),
    undo: () => {
      undoKitItems(listId, done);
      remember(listId, kitKey, before ?? null);
    },
  };
}
