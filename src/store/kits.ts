/**
 * Kits store — Zustand state with disk-backed persistence.
 *
 * Mirrors the lists store: React state updates synchronously; the SQLite save
 * runs fire-and-forget. Deletes are soft (kit.deletedAt / item.deletedAt) so the
 * kit collection converges across devices instead of resurrecting a delete.
 *
 * Kits sync over the shared-list channels (see sync/index.ts): `mergeRemoteKits`
 * is the entry point the sync engine calls when a peer broadcasts its kits.
 */

import { create } from 'zustand';
import {
  type Kit,
  type KitItem,
  clampKitItem,
  findActiveKitItemByName,
  latestKitStamp,
  makeKit,
  makeKitItem,
  visibleKitItems,
  visibleKits,
} from '../data/kit';
import { normalizeItemName } from '../data/list';
import type { Category } from '../data/categories';
import { makeId } from '../lib/id';
import { importedName, originalName } from '../lib/importName';
import { mergeKits } from '../sync/mergeKits';
import { usableKit } from '../sync/validate';
import {
  now as clockNow,
  observe as observeClock,
} from '../sync/clock';
import { loadAllKits, saveKit } from './db';
import { containListeners, readSaved } from './safety';
import { logEvent } from '../feedback/log';
import { QA_MODE } from '../qa/qaMode';
import { qaKits } from '../qa/fixtures';

interface KitsState {
  kits: Kit[];
  hydrated: boolean;

  hydrate: () => Promise<void>;

  createKit: (name?: string) => string;
  getKit: (id: string) => Kit | undefined;
  renameKit: (id: string, name: string) => void;
  duplicateKit: (id: string) => string | null;
  /** Soft-delete (tombstone) a kit so the delete converges across devices. */
  deleteKit: (id: string) => void;
  /** Additive import (canon Layer 3). A kit that is already here, same name and
   *  same items, is counted and not added again. Any other arrives as a new
   *  kit, marked "(imported)" if its name is taken. Existing kits are never
   *  touched, and a deleted kit doesn't stop its copy from coming back. */
  importKits: (incoming: Kit[]) => { added: number; alreadyHere: number };

  /** Add an ingredient to a kit. If an active item with the same name exists,
   *  bump its quantity instead of stacking a duplicate row (mirrors lists). */
  addKitItem: (
    kitId: string,
    name: string,
    locale?: string,
    category?: Category,
    quantity?: number
  ) => void;
  setKitItemQuantity: (kitId: string, itemId: string, qty: number) => void;
  setKitItemName: (kitId: string, itemId: string, name: string) => void;
  recategorizeKitItem: (
    kitId: string,
    itemId: string,
    category: Category
  ) => void;
  /** Soft-delete (tombstone) an ingredient. */
  deleteKitItem: (kitId: string, itemId: string) => void;
  /** Undo primitive: write the given item snapshots back verbatim (clears a
   *  tombstone). Used by ingredient-delete undo. */
  restoreKitItems: (kitId: string, items: KitItem[]) => void;

  /** Merge an incoming remote kit collection (a peer's broadcast). Conflict-
   *  free per mergeKits. */
  mergeRemoteKits: (remote: Kit[]) => void;

  /** Durably write all current kits, AWAITED (background-flush, like lists). */
  flushPending: () => Promise<void>;
}

function persist(kit: Kit): void {
  saveKit(kit).catch((err) =>
    console.warn('grocery-list: failed to persist kit', err)
  );
}

/** The date for an edit to something last dated `last`: now, or just after it.
 *  A phone whose clock is wrong can date a kit further ahead than our clock
 *  will follow, and an edit dated before what it changes would be undone by the
 *  next copy that arrives. Nothing received is ever re-dated: that is what
 *  keeps every phone, whatever its version, showing the same kit. */
function editDate(last: number): number {
  return Math.max(clockNow(), last + 1);
}

/** Equal for two kits a person would call the same: the same name, leaving out
 *  any "(imported)", and the same items, in any order. */
function sameKitKey(kit: Kit): string {
  const items = visibleKitItems(kit).map((it) =>
    JSON.stringify([
      normalizeItemName(it.name),
      clampKitItem(it.quantity),
      it.category.trim(),
    ])
  );
  return JSON.stringify([
    normalizeItemName(originalName(kit.name)),
    ...items.sort(),
  ]);
}

export const useKitsStore = create<KitsState>()((set, get, api) => {
  containListeners('kits', api);

  /** Map one kit by id through `fn`, bump its updatedAt, persist. */
  function mutate(id: string, fn: (k: Kit) => Kit): void {
    let updated: Kit | undefined;
    set((s) => ({
      kits: s.kits.map((k) => {
        if (k.id !== id) return k;
        updated = { ...fn(k), updatedAt: editDate(k.updatedAt) };
        return updated;
      }),
    }));
    if (updated) persist(updated);
  }

  /** Map one item within a kit, stamping item + kit updatedAt. */
  function mutateItem(
    kitId: string,
    itemId: string,
    fn: (it: KitItem) => KitItem
  ): void {
    mutate(kitId, (k) => ({
      ...k,
      items: k.items.map((it) =>
        it.id === itemId ? { ...fn(it), updatedAt: editDate(it.updatedAt) } : it
      ),
    }));
  }

  return {
    kits: [],
    hydrated: false,

    hydrate: async () => {
      try {
        const saved = await loadAllKits();
        const { records: kits, changed } = readSaved('kits', saved, usableKit);
        if (QA_MODE && kits.length === 0) {
          set({ kits: qaKits(), hydrated: true });
          return;
        }
        set({ kits, hydrated: true });
        for (const k of changed) persist(k);
      } catch (err) {
        console.warn('grocery-list: failed to load kits from disk', err);
        set({ hydrated: true });
      }
    },

    createKit: (name) => {
      const kit = makeKit(name);
      set((s) => ({ kits: [kit, ...s.kits] }));
      persist(kit);
      return kit.id;
    },

    getKit: (id) => get().kits.find((k) => k.id === id),

    renameKit: (id, name) => {
      const trimmed = name.trim();
      if (!trimmed) return;
      mutate(id, (k) => ({
        ...k,
        name: trimmed,
        nameUpdatedAt: editDate(k.nameUpdatedAt ?? k.createdAt),
      }));
    },

    duplicateKit: (id) => {
      const original = get().kits.find((k) => k.id === id);
      if (!original) return null;
      const now = clockNow();
      const dup: Kit = {
        ...original,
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
      set((s) => ({ kits: [dup, ...s.kits] }));
      persist(dup);
      return dup.id;
    },

    deleteKit: (id) => {
      mutate(id, (k) => ({ ...k, deletedAt: clockNow() }));
    },

    importKits: (incoming) => {
      if (incoming.length === 0) return { added: 0, alreadyHere: 0 };
      const live = visibleKits(get().kits);
      const here = new Set(live.map(sameKitKey));
      const taken = new Set(live.map((k) => normalizeItemName(k.name)));
      const now = clockNow();
      const added: Kit[] = [];
      for (const kit of incoming) {
        if (here.has(sameKitKey(kit))) continue;
        const name = taken.has(normalizeItemName(kit.name))
          ? importedName(kit.name, taken)
          : kit.name;
        taken.add(normalizeItemName(name));
        added.push({
          ...kit,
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
      const alreadyHere = incoming.length - added.length;
      logEvent('kits', 'imported', { added: added.length, alreadyHere });
      for (const kit of added) persist(kit);
      if (added.length > 0) set((s) => ({ kits: [...added, ...s.kits] }));
      return { added: added.length, alreadyHere };
    },

    addKitItem: (kitId, name, locale = 'en', category, quantity) => {
      const trimmed = name.trim();
      if (!trimmed) return;
      const kit = get().kits.find((k) => k.id === kitId);
      if (!kit) return;
      const existing = findActiveKitItemByName(kit, trimmed);
      if (existing) {
        mutateItem(kitId, existing.id, (it) => ({
          ...it,
          quantity: clampKitItem(it.quantity + 1),
        }));
        return;
      }
      mutate(kitId, (k) => ({
        ...k,
        items: [...k.items, makeKitItem(trimmed, locale, category, quantity)],
      }));
    },

    setKitItemQuantity: (kitId, itemId, qty) => {
      mutateItem(kitId, itemId, (it) => ({
        ...it,
        quantity: clampKitItem(qty),
      }));
    },

    setKitItemName: (kitId, itemId, name) => {
      const trimmed = name.trim();
      if (!trimmed) return;
      mutateItem(kitId, itemId, (it) => ({ ...it, name: trimmed }));
    },

    recategorizeKitItem: (kitId, itemId, category) => {
      mutateItem(kitId, itemId, (it) => ({ ...it, category }));
    },

    deleteKitItem: (kitId, itemId) => {
      mutateItem(kitId, itemId, (it) => ({ ...it, deletedAt: clockNow() }));
    },

    restoreKitItems: (kitId, items) => {
      if (items.length === 0) return;
      const byId = new Map(items.map((it) => [it.id, it]));
      mutate(kitId, (k) => ({
        ...k,
        items: k.items.map((it) =>
          byId.has(it.id)
            ? {
                ...byId.get(it.id)!,
                deletedAt: undefined,
                updatedAt: editDate(Math.max(it.updatedAt, it.deletedAt ?? 0)),
              }
            : it
        ),
      }));
    },

    mergeRemoteKits: (remote) => {
      if (remote.length === 0) return;
      // Advance our clock past every timestamp in the incoming copy, so our next
      // local edit out-clocks the peer's — last-action-in-causal-order wins.
      let newest = 0;
      for (const kit of remote) newest = Math.max(newest, latestKitStamp(kit));
      observeClock(newest);
      const merged = mergeKits(get().kits, remote);
      set({ kits: merged });
      for (const k of merged) persist(k);
    },

    flushPending: async () => {
      const kits = get().kits;
      await Promise.all(kits.map((k) => saveKit(k).catch(() => {})));
    },
  };
});
