/**
 * Kits store — Zustand state with disk-backed persistence.
 *
 * Mirrors the lists store: React state updates synchronously; the SQLite save
 * runs fire-and-forget. Deletes are soft (kit.deletedAt / item.deletedAt) so the
 * kit collection converges across devices instead of resurrecting a delete.
 *
 * A kit lives in one place (data/kit.ts, kitPlaces.ts), and the same kit id in
 * two places is two kits. So every action here takes a kit's KEY (kitKey), not
 * its id. Kits sync over the shared-list channels (sync/index.ts):
 * `mergeRemoteKits` takes what arrived on one list, and can only touch the kits
 * on that list.
 */

import { create } from 'zustand';
import {
  type Kit,
  type KitItem,
  clampKitItem,
  findActiveKitItemByName,
  isKitFull,
  kitKey,
  latestKitStamp,
  makeKit,
  makeKitItem,
  visibleKitItems,
  visibleKits,
} from '../data/kit';
import { normalizeItemName } from '../data/list';
import { cutNote, datedNote, withNote } from '../data/note';
import type { Category } from '../data/categories';
import { makeId } from '../lib/id';
import { importedName } from '../lib/importName';
import { newIdFor } from '../sync/crypto';
import { mergeKits } from '../sync/mergeKits';
import { usableKit, usableList } from '../sync/validate';
import {
  now as clockNow,
  observe as observeClock,
} from '../sync/clock';
import {
  getSyncMeta,
  loadAllKits,
  loadAllLists,
  META_KITS_HOME,
  removeKitRow,
  saveKit,
  saveKits,
} from './db';
import { JUST_YOU, followKit, placeOf, sameKitKey, settleKits, sharedListsOf, sharedSecret } from './kitPlaces';
import { useListsStore } from './lists';
import { kitsOnOneEntry, oneEntryEach } from './oneEntry';
import { containListeners, readSaved } from './safety';
import { logEvent } from '../feedback/log';
import { QA_MODE } from '../qa/qaMode';
import { qaKits } from '../qa/fixtures';

/** One move away from the shared list `from`. */
interface Held {
  from: string;
}

interface KitsState {
  kits: Kit[];
  hydrated: boolean;
  /** The one shared list this phone's kits went to on update day, or ''. New
   *  kits start there, for as long as it is the only shared list. */
  home: string;
  /** The saved kits couldn't be read. `kits` doesn't hold them then, so nothing
   *  is sent or merged until a launch that can: a list's older copy would take
   *  the place of changes that are only on this phone. */
  unread: boolean;
  /** Lists that a kit was moved away from, until the kit in its new place has
   *  been saved. Their kits aren't sent meanwhile (kitsToSend): the others must
   *  not delete theirs while this phone could still lose the only one left. */
  held: Held[];

  hydrate: () => Promise<void>;

  /** Returns the new kit's key. It is just this person's, unless `home` says
   *  otherwise. */
  createKit: (name?: string) => string;
  /** Here and in every action below, the key of a kit that went on under a new id
   *  finds the kit there is now. */
  getKit: (key: string) => Kit | undefined;
  renameKit: (key: string, name: string) => void;
  /** Returns the copy's key. A copy never goes to more people than the kit. */
  duplicateKit: (key: string) => string | null;
  /** Soft-delete (tombstone) a kit so the delete converges across devices.
   *  Everyone on its list loses it; copies on other lists stay. */
  deleteKit: (key: string) => void;
  /** Bring a deleted kit back where it was, for everyone there. The Undo for a
   *  deletion, whoever did it. False when it can't: it is not here, or it only
   *  went on under a new id (followKit finds that one). */
  restoreKit: (key: string) => boolean;
  /** Move a kit to a shared list (by its local id) or to JUST_YOU: a new kit
   *  there, and the old one is taken off. Returns the key of the kit there. */
  moveKit: (key: string, place: string) => string | null;
  /** Additive import (canon Layer 3). A kit that is already here, same name and
   *  same items, is counted and not added again. Any other arrives as a new
   *  kit that is just this person's, marked "(imported)" if its name is taken.
   *  Existing kits are never touched, and a deleted kit doesn't stop its copy
   *  from coming back. */
  importKits: (incoming: Kit[]) => { added: number; alreadyHere: number };

  /** Add an ingredient to a kit. If an active item with the same name exists,
   *  bump its quantity instead of stacking a duplicate row (mirrors lists).
   *  False when the kit is full and took nothing (MAX_KIT_ITEMS). */
  addKitItem: (
    key: string,
    name: string,
    locale?: string,
    category?: Category,
    quantity?: number
  ) => boolean;
  setKitItemQuantity: (key: string, itemId: string, qty: number) => void;
  setKitItemName: (key: string, itemId: string, name: string) => void;
  /** The note that goes on the list with the item, '' for none. */
  setKitItemNote: (key: string, itemId: string, note: string) => void;
  recategorizeKitItem: (
    key: string,
    itemId: string,
    category: Category
  ) => void;
  /** Soft-delete (tombstone) an ingredient. */
  deleteKitItem: (key: string, itemId: string) => void;
  /** Undo primitive: write the given item snapshots back verbatim (clears a
   *  tombstone). Used by ingredient-delete undo. */
  restoreKitItems: (key: string, items: KitItem[]) => void;

  /** Merge the kits that arrived on one shared list into the ones this phone
   *  has on that list, and no others. Conflict-free per mergeKits. */
  mergeRemoteKits: (listId: string, remote: Kit[]) => void;

  /** Durably write all current kits, AWAITED (background-flush, like lists). */
  flushPending: () => Promise<void>;
}

/** The date for an edit to something last dated `last`: now, or just after it.
 *  A phone whose clock is wrong can date a kit further ahead than our clock
 *  will follow, and an edit dated before what it changes would be undone by the
 *  next copy that arrives. Nothing received is ever re-dated: that is what
 *  keeps every phone, whatever its version, showing the same kit. */
function editDate(last: number): number {
  return Math.max(clockNow(), last + 1);
}

/** Whether two copies hold the same, whatever order their fields are in. */
function sameRecord(a: Kit, b: Kit | undefined): boolean {
  const text = (k: Kit) => JSON.stringify(Object.entries(k).filter(([, v]) => v !== undefined).sort(([x], [y]) => (x < y ? -1 : 1)));
  return b !== undefined && text(a) === text(b);
}

const lists = () => useListsStore.getState().lists;

/**
 * What to send of the kits on one shared list, deleted ones included, or null for
 * nothing now (see `unread` and `held`).
 *
 * A deleted kit goes out as its id and its dates only. The others need no more to
 * delete theirs, and someone who joins later has no business with what was in it.
 * This phone keeps the rest, for Undo. If somebody changed the kit after it was
 * deleted, their copy brings it all back.
 */
export function kitsToSend(listId: string): object[] | null {
  const { kits, unread, held } = useKitsStore.getState();
  if (unread || held.some((h) => h.from === listId)) return null;
  return kits
    .filter((k) => k.place === listId)
    .map(({ place: _place, ...kit }) =>
      kit.deletedAt == null
        ? kit
        : {
            id: kit.id,
            name: '',
            nameUpdatedAt: 0,
            items: [],
            createdAt: kit.createdAt,
            updatedAt: kit.updatedAt,
            deletedAt: kit.deletedAt,
            nowId: kit.nowId,
          }
    );
}

export const useKitsStore = create<KitsState>()((set, get, api) => {
  containListeners('kits', api);

  /** A move wasn't saved: with the next save that works, all of them go again. */
  let retry = false;

  function release(done: Held[]): void {
    if (done.length > 0) set((s) => ({ held: s.held.filter((h) => !done.includes(h)) }));
  }

  function persist(kit: Kit): void {
    persistTogether([kit]);
  }

  /** Saved in one step, so that a move is never half done. */
  function persistTogether(kits: Kit[], move?: Held): void {
    (kits.length === 1 ? saveKit(kits[0]) : saveKits(kits))
      .then(() => {
        if (move) release([move]);
        if (retry) return get().flushPending();
      })
      .catch((err) => {
        if (move) retry = true;
        console.warn('grocery-list: failed to persist kits', err);
      });
  }

  /** Before a kit changes: kits of a list deleted since the last launch come
   *  home, all but the one at hand, which keeps its key until then. No lists at
   *  all may also mean they couldn't be read, so that waits too. */
  function settle(key: string): void {
    if (!useListsStore.getState().hydrated || lists().length === 0) return;
    const { kits, saved, gone } = settleKits(get().kits, lists(), (k) => kitKey(k) === key);
    if (gone.length === 0) return;
    set({ kits });
    // Saved where they are now before their old rows go: stopped in between,
    // the next launch finds both and does this again.
    (saved.length > 0 ? saveKits(saved) : Promise.resolve())
      .then(() => Promise.all(gone.map((k) => removeKitRow(k.place!, k.id))))
      .catch((err) => console.warn('grocery-list: failed to settle kits', err));
  }

  /** Swap in changed kits (by key) and add the new ones first. */
  function put(changed: Kit[]): void {
    if (changed.length === 0) return;
    const byKey = new Map(changed.map((k) => [kitKey(k), k]));
    set((s) => {
      const kept = s.kits.map((k) => {
        const next = byKey.get(kitKey(k));
        byKey.delete(kitKey(k));
        return next ?? k;
      });
      return { kits: [...byKey.values(), ...kept] };
    });
  }

  /**
   * Take a kit off its place: it is deleted there, for everyone on that list.
   *
   * A phone on 1.0.15 or earlier has one pile of kits, so if it is on two of
   * this person's lists it would delete the other list's copy too. That copy
   * therefore goes on under a new id first. The id is worked out from the list
   * and the old one, so two phones doing this at once arrive at the same kit.
   *
   * All the deletions get one date. That old phone puts them together, and leaves
   * out the new ids: were one of them later, it would replace the others on
   * every list, and nobody would know any more which kit the old one went on as.
   */
  function takeOff(kit: Kit): Kit[] {
    const twins: { twin: Kit; secret: string }[] = [];
    const place = placeOf(kit, lists());
    if (place !== JUST_YOU) {
      for (const list of sharedListsOf(lists())) {
        if (list.id === place) continue;
        const twin = get().kits.find(
          (k) => k.place === list.id && k.id === kit.id && k.deletedAt == null
        );
        if (twin) twins.push({ twin, secret: sharedSecret(list)! });
      }
    }
    const date = Math.max(...[kit, ...twins.map(({ twin }) => twin)].map((k) => editDate(k.updatedAt)));
    return [
      ...twins.flatMap(({ twin, secret }) => reissue(twin, secret, date)),
      { ...kit, deletedAt: date, updatedAt: date },
    ];
  }

  function reissue(kit: Kit, secret: string, date: number): Kit[] {
    const taken = new Set(get().kits.filter((k) => k.place === kit.place).map((k) => k.id));
    let id = newIdFor(secret, kit.id);
    while (taken.has(id)) id = newIdFor(secret, id);
    const { nowId: _nowId, ...rest } = kit;
    return [
      { ...rest, id },
      { ...kit, nowId: id, deletedAt: date, updatedAt: date },
    ];
  }

  /** Map one kit by key through `fn`, bump its updatedAt, persist. In a kit that
   *  is deleted the change is kept, in case it comes back, but the kit's date stays:
   *  a later one would put the deletion past the Undo of whoever deleted it. */
  function mutate(asked: string, fn: (k: Kit) => Kit): void {
    // The screen may still have the id it opened with.
    const key = followKit(get().kits, asked);
    settle(key);
    let updated: Kit | undefined;
    set((s) => ({
      kits: s.kits.map((k) => {
        if (kitKey(k) !== key) return k;
        const next = fn(k);
        updated = next.deletedAt != null ? next : { ...next, updatedAt: editDate(next.updatedAt) };
        return updated;
      }),
    }));
    if (updated) persist(updated);
  }

  /** Map one item within a kit, stamping item + kit updatedAt. */
  function mutateItem(
    key: string,
    itemId: string,
    fn: (it: KitItem) => KitItem
  ): void {
    mutate(key, (k) => ({
      ...k,
      items: k.items.map((it) =>
        it.id === itemId ? { ...fn(it.note ? datedNote(it) : it), updatedAt: editDate(it.updatedAt) } : it
      ),
    }));
  }

  function startPlace(): string {
    const shared = sharedListsOf(lists());
    const { home } = get();
    return shared.length === 1 && shared[0].id === home ? home : JUST_YOU;
  }

  return {
    kits: [],
    hydrated: false,
    home: JUST_YOU,
    unread: false,
    held: [],

    hydrate: async () => {
      try {
        // Read here rather than from the lists store, which may still be busy:
        // which lists are shared decides where the kits go.
        const rawLists = await loadAllLists();
        const { records: readable } = readSaved('kits', rawLists, usableList);
        const { lists: savedLists, into } = oneEntryEach(readable);
        const shared = sharedListsOf(savedLists).map((l) => l.id);
        const saved = await loadAllKits(shared);
        const home = (await getSyncMeta(META_KITS_HOME).catch(() => null)) ?? JUST_YOU;
        const { records, changed: repaired } = readSaved('kits', saved, usableKit);
        const joined = kitsOnOneEntry(records, into);
        const settled = settleKits(
          joined.kits,
          savedLists,
          // The list is still there, it just can't be read.
          (k) => rawLists.length > readable.length && !savedLists.some((l) => l.id === k.place)
        );
        const { kits } = settled;
        const gone = [...joined.gone, ...settled.gone];
        if (QA_MODE && kits.length === 0) {
          set({ kits: qaKits(), hydrated: true });
          return;
        }
        set({ kits, home, unread: false, hydrated: true });
        for (const k of repaired) if (!gone.includes(k)) persist(k);
        const moved = [...joined.saved, ...settled.saved];
        if (moved.length > 0) await saveKits(moved);
        await Promise.all(gone.map((k) => removeKitRow(k.place!, k.id)));
      } catch (err) {
        console.warn('grocery-list: failed to load kits from disk', err);
        set({ unread: true, hydrated: true });
      }
    },

    createKit: (name) => {
      const place = startPlace();
      const kit: Kit = { ...makeKit(name), ...(place ? { place } : {}) };
      put([kit]);
      persist(kit);
      return kitKey(kit);
    },

    getKit: (key) => {
      const { kits } = get();
      const now = followKit(kits, key);
      return kits.find((k) => kitKey(k) === now);
    },

    renameKit: (key, name) => {
      const trimmed = name.trim();
      if (!trimmed) return;
      mutate(key, (k) => ({
        ...k,
        name: trimmed,
        nameUpdatedAt: editDate(k.nameUpdatedAt ?? k.createdAt),
      }));
    },

    duplicateKit: (key) => {
      const original = get().getKit(key);
      if (!original) return null;
      const now = clockNow();
      const { place: _place, nowId: _nowId, ...rest } = original;
      const start = startPlace();
      const dup: Kit = {
        ...rest,
        ...(start && placeOf(original, lists()) === start ? { place: start } : {}),
        id: makeId('k'),
        name: `${original.name} (copy)`,
        nameUpdatedAt: now,
        items: original.items
          .filter((it) => it.deletedAt == null)
          .map((it) => ({ ...it, id: makeId('ki'), updatedAt: now })),
        createdAt: now,
        updatedAt: now,
        deletedAt: undefined,
      };
      put([dup]);
      persist(dup);
      return kitKey(dup);
    },

    deleteKit: (key) => {
      settle(followKit(get().kits, key));
      const kit = get().getKit(key);
      if (!kit || kit.deletedAt != null) return;
      const changed = takeOff(kit);
      put(changed);
      persistTogether(changed);
    },

    restoreKit: (key) => {
      const kit = get().getKit(key);
      if (!kit || kit.deletedAt == null || kit.nowId !== undefined) return false;
      // Later than the deletion, or that would win again at the next merge.
      mutate(key, (k) => ({
        ...k,
        deletedAt: undefined,
        updatedAt: Math.max(k.updatedAt, k.deletedAt ?? 0),
      }));
      return true;
    },

    moveKit: (key, target) => {
      settle(followKit(get().kits, key));
      const kit = get().getKit(key);
      if (!kit || kit.deletedAt != null) return null;
      const place = placeOf({ place: target }, lists());
      if (place !== target) return null; // that list has just gone
      if (placeOf(kit, lists()) === place) return kitKey(kit);
      // The same kit is there already, from update day or an older phone: one
      // is enough.
      const twin = visibleKits(get().kits).find(
        (k) => placeOf(k, lists()) === place && sameKitKey(k) === sameKitKey(kit)
      );
      const now = clockNow();
      const { place: _place, nowId: _nowId, ...rest } = kit;
      const off = takeOff(kit);
      // The one that is there, or what it goes on as, counts as put there now:
      // somebody else may have just deleted it.
      const goesOnAs = off.find((k) => twin !== undefined && kitKey(k) === kitKey(twin))?.nowId;
      const there = off.find((k) => goesOnAs !== undefined && k.place === twin?.place && k.id === goesOnAs) ?? twin;
      const moved: Kit = there ? { ...there, updatedAt: editDate(there.updatedAt) } : {
        ...rest,
        ...(place ? { place } : {}),
        id: makeId('k'),
        items: visibleKitItems(kit),
        createdAt: now,
        updatedAt: now,
      };
      const changed = [moved, ...off.filter((k) => k !== there)];
      const from = placeOf(kit, lists());
      const move = from === JUST_YOU ? undefined : { from };
      if (move) set((s) => ({ held: [...s.held, move] }));
      put(changed);
      persistTogether(changed, move);
      return kitKey(moved);
    },

    importKits: (incoming) => {
      if (incoming.length === 0) return { added: 0, alreadyHere: 0 };
      const live = visibleKits(get().kits);
      const here = new Set(live.map(sameKitKey));
      // A file holds a kit once for every list it was on. The first one counts.
      const inFile = new Map<string, Kit>();
      for (const kit of incoming) {
        const same = sameKitKey(kit);
        if (!inFile.has(same)) inFile.set(same, kit);
      }
      const taken = new Set(live.map((k) => normalizeItemName(k.name)));
      const now = clockNow();
      const added: Kit[] = [];
      for (const [key, kit] of inFile) {
        if (here.has(key)) continue;
        const name = taken.has(normalizeItemName(kit.name))
          ? importedName(kit.name, taken)
          : kit.name;
        taken.add(normalizeItemName(name));
        added.push({
          ...kit,
          place: undefined,
          // Ids are made here and never taken from the caller: saving replaces
          // by id, so a reused one would overwrite a kit.
          id: makeId('k'),
          name,
          nameUpdatedAt: now,
          items: kit.items.map((it) => ({ ...it, id: makeId('ki'), updatedAt: now })),
          createdAt: now,
          updatedAt: now,
        });
      }
      const alreadyHere = inFile.size - added.length;
      logEvent('kits', 'imported', { added: added.length, alreadyHere });
      put(added);
      for (const kit of added) persist(kit);
      return { added: added.length, alreadyHere };
    },

    addKitItem: (key, name, locale = 'en', category, quantity) => {
      const trimmed = name.trim();
      const kit = get().getKit(key);
      if (!trimmed || !kit) return true;
      const existing = findActiveKitItemByName(kit, trimmed);
      if (existing) {
        mutateItem(key, existing.id, (it) => ({
          ...it,
          quantity: clampKitItem(it.quantity + 1),
        }));
        return true;
      }
      if (isKitFull(kit)) return false;
      mutate(key, (k) => ({
        ...k,
        items: [...k.items, makeKitItem(trimmed, locale, category, quantity)],
      }));
      return true;
    },

    setKitItemQuantity: (key, itemId, qty) => {
      mutateItem(key, itemId, (it) => ({
        ...it,
        quantity: clampKitItem(qty),
      }));
    },

    setKitItemName: (key, itemId, name) => {
      const trimmed = name.trim();
      if (!trimmed) return;
      mutateItem(key, itemId, (it) => ({ ...it, name: trimmed }));
    },

    setKitItemNote: (key, itemId, note) => {
      const words = cutNote(note.trim());
      const now = get().getKit(key)?.items.find((it) => it.id === itemId);
      if (!now || words === (now.note ?? '')) return;
      mutateItem(key, itemId, (it) => withNote(it, words, editDate(it.updatedAt)));
    },

    recategorizeKitItem: (key, itemId, category) => {
      mutateItem(key, itemId, (it) => ({ ...it, category }));
    },

    deleteKitItem: (key, itemId) => {
      mutateItem(key, itemId, (it) => ({ ...it, deletedAt: clockNow() }));
    },

    restoreKitItems: (key, items) => {
      if (items.length === 0) return;
      const ids = new Set(items.map((it) => it.id));
      // One that is there again already has been changed by somebody else since,
      // and that stays.
      mutate(key, (k) => ({
        ...k,
        items: k.items.map((it) =>
          ids.has(it.id) && it.deletedAt != null
            ? {
                ...(it.note ? datedNote(it) : it),
                deletedAt: undefined,
                updatedAt: editDate(Math.max(it.updatedAt, it.deletedAt)),
              }
            : it
        ),
      }));
    },

    mergeRemoteKits: (listId, remote) => {
      if (get().unread || remote.length === 0 || placeOf({ place: listId }, lists()) !== listId || !listId) return;
      // Advance our clock past every timestamp in the incoming copy, so our next
      // local edit out-clocks the peer's — last-action-in-causal-order wins.
      let newest = 0;
      for (const kit of remote) newest = Math.max(newest, latestKitStamp(kit));
      observeClock(newest);
      const mine = get().kits.filter((k) => k.place === listId);
      const before = new Map(mine.map((k) => [k.id, k]));
      const merged = mergeKits(mine, remote).map((k) => ({ ...k, place: listId }));
      // A copy with nothing new must not cost a save and a redraw.
      const changed = merged.filter((k) => !sameRecord(k, before.get(k.id)));
      put(changed);
      // What went to a new id (followNewIds) is saved there before it leaves the
      // old entry.
      changed.sort((a, b) => Number(a.nowId !== undefined) - Number(b.nowId !== undefined));
      if (changed.length > 0) persistTogether(changed);
    },

    flushPending: async () => {
      const { kits, held } = get();
      const saves = await Promise.allSettled(kits.map((k) => saveKit(k)));
      if (saves.some((s) => s.status === 'rejected')) return;
      retry = false;
      release(held);
    },
  };
});
