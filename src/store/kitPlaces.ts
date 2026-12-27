/**
 * Where a kit lives: one shared list, or just this person.
 *
 * Pure helpers over the two stores' data. Only a list that is on this phone and
 * shared counts as a place. A kit that names any other list is just this
 * person's, and is never sent to anyone.
 */

import type { GroceryList } from '../data/list';
import { normalizeItemName } from '../data/list';
import { type Kit, clampKitItem, kitKey, visibleKitItems, visibleKits } from '../data/kit';
import { makeId } from '../lib/id';
import { originalName } from '../lib/importName';
import { canSyncWith } from '../sync/share';

/** The place of a kit that nobody else has. */
export const JUST_YOU = '';

/** The list's key, if it has one that can work. */
export function sharedSecret(list: Pick<GroceryList, 'shareIdentity'>): string | undefined {
  const secret = list.shareIdentity?.secret;
  return canSyncWith(secret) ? secret : undefined;
}

export function sharedListsOf(lists: GroceryList[]): GroceryList[] {
  return lists.filter((l) => sharedSecret(l) !== undefined);
}

/** The id of the shared list the kit is on, or JUST_YOU. */
export function placeOf(kit: Pick<Kit, 'place'>, lists: GroceryList[]): string {
  const list = kit.place ? lists.find((l) => l.id === kit.place) : undefined;
  return list && sharedSecret(list) ? list.id : JUST_YOU;
}

/** Equal for two kits a person would call the same: the same name, leaving out
 *  any "(imported)", and the same items and notes, in any order. */
export function sameKitKey(kit: Kit): string {
  const items = visibleKitItems(kit).map((it) =>
    JSON.stringify([
      normalizeItemName(it.name),
      clampKitItem(it.quantity),
      it.category.trim(),
      it.note ?? '',
    ])
  );
  return JSON.stringify([
    normalizeItemName(originalName(kit.name)),
    ...items.sort(),
  ]);
}

/** The key a kit goes by now: a kit that was given a new id leaves its old
 *  entry behind, deleted, with the new id on it. */
export function followKit(kits: Kit[], key: string): string {
  const seen = new Set<string>();
  let at = key;
  for (;;) {
    const kit = kits.find((k) => kitKey(k) === at);
    if (!kit || kit.deletedAt == null || typeof kit.nowId !== 'string' || seen.has(at)) return at;
    seen.add(at);
    const next = kitKey({ id: kit.nowId, place: kit.place });
    if (!kits.some((k) => kitKey(k) === next)) return at;
    at = next;
  }
}

/** The kits to offer on one list: that list's own first, then the others, but
 *  not another list's copy of a kit that is already here. */
export function kitsForList(kits: Kit[], lists: GroceryList[], listId: string): { here: Kit[]; others: Kit[] } {
  const live = visibleKits(kits);
  const here = live.filter((k) => placeOf(k, lists) === listId);
  const seen = new Set(here.map(sameKitKey));
  const others = live.filter((k) => {
    if (placeOf(k, lists) === listId) return false;
    const key = sameKitKey(k);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return { here, others };
}

/** Every kit by where it lives: just this person's first, then each shared list
 *  that has any, in the order of `lists`. A kit left over from a list that was
 *  deleted counts as just this person's, unless the same kit is still somewhere:
 *  settleKits removes that one soon. The caller sorts within a group. */
export function kitsByPlace(kits: Kit[], lists: GroceryList[]): { place: string; list?: GroceryList; kits: Kit[] }[] {
  const live = visibleKits(kits);
  const leftOver = (k: Kit) => !!k.place && placeOf(k, lists) === JUST_YOU;
  const shown = live.filter((k) => !leftOver(k));
  const seen = new Set(shown.map(sameKitKey));
  for (const k of live.filter(leftOver)) {
    if (seen.has(sameKitKey(k))) continue;
    seen.add(sameKitKey(k));
    shown.push(k);
  }
  return [
    { place: JUST_YOU, kits: shown.filter((k) => placeOf(k, lists) === JUST_YOU) },
    ...sharedListsOf(lists).map((list) => ({
      place: list.id,
      list,
      kits: shown.filter((k) => k.place === list.id),
    })),
  ].filter((group) => group.kits.length > 0);
}

/**
 * Bring home the kits of lists that have left this phone. They stay, as just
 * this person's, except a copy of a kit that is still here anyway. Without this
 * a kit would go on naming a list that no longer exists. `leave` names kits to
 * leave as they are for now.
 */
export function settleKits(
  kits: Kit[],
  lists: GroceryList[],
  leave: (kit: Kit) => boolean = () => false
): { kits: Kit[]; saved: Kit[]; gone: Kit[] } {
  const gone = kits.filter((k) => k.place && placeOf(k, lists) === JUST_YOU && !leave(k));
  if (gone.length === 0) return { kits, saved: [], gone };
  const leaving = new Set(gone);
  const out = kits.filter((k) => !leaving.has(k));
  const same = new Set(visibleKits(out).map(sameKitKey));
  const ids = new Set(out.filter((k) => !k.place).map((k) => k.id));
  const saved: Kit[] = [];
  for (const kit of visibleKits(gone)) {
    if (same.has(sameKitKey(kit))) continue;
    same.add(sameKitKey(kit));
    const { place: _place, ...rest } = kit;
    const mine: Kit = { ...rest, id: ids.has(kit.id) ? makeId('k') : kit.id };
    ids.add(mine.id);
    saved.push(mine);
  }
  return { kits: [...out, ...saved], saved, gone };
}
