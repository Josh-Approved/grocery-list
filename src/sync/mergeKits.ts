/**
 * App-specific merge for one place's kits.
 *
 * A place is one shared list, or just this person (data/kit.ts). Phones that
 * share a list converge on that list's kits: the store passes only those in,
 * so nothing that arrives here can reach a kit that lives elsewhere. Unlike
 * lists (which have independent local ids joined by a shared secret), a kit
 * travels by id: the receiving phone adopts the originator's kit id.
 *
 * Two levels of merge, both conflict-free / commutative / idempotent:
 *   - the COLLECTION merges by kit id (this file), and
 *   - within a matched kit, the ITEM set merges via the generic
 *     `mergeRecordSet` and the name merges on its own clock — exactly the shape
 *     `sync/merge.ts` uses for a single list.
 *
 * Tombstones at BOTH levels (kit.deletedAt + item.deletedAt) so a delete
 * survives a cross-device merge instead of being re-adopted — canon § Backup &
 * restore #5 (never file-level last-write-wins).
 */

import type { Kit } from '../data/kit';
import { mergeNote } from '../data/note';
import { extraFields, mergeExtra } from './mergeExtra';
import { mergeRecordSet } from './mergeRecordSet';

/** Fields with a rule of their own. `place` is this phone's own note of where
 *  the kit lives, and is never taken from someone else's copy. */
const KNOWN = ['id', 'name', 'nameUpdatedAt', 'items', 'deletedAt', 'createdAt', 'updatedAt', 'place'];

/** The clock the *name* merges by (legacy fall back to createdAt). */
function nameClock(k: Kit): number {
  return k.nameUpdatedAt ?? k.createdAt;
}

/** Effective clock of a kit for the exists-vs-deleted decision: a tombstoned
 *  kit's clock is max(updatedAt, deletedAt), so a delete out-clocks the edit
 *  that preceded it (mirrors mergeRecordSet's record clock). */
function kitClock(k: Kit): number {
  return k.deletedAt != null ? Math.max(k.updatedAt, k.deletedAt) : k.updatedAt;
}

/** Merge two copies of the SAME kit (same id). */
export function mergeKit(local: Kit, remote: Kit): Kit {
  const lc = kitClock(local);
  const rc = kitClock(remote);
  // Existence/tombstone resolves by effective clock; a tie lets a delete win
  // (safe — converges identically on both devices).
  let head: Kit;
  if (lc > rc) head = local;
  else if (rc > lc) head = remote;
  else head = remote.deletedAt != null ? remote : local;

  const nameHead = laterName(local, remote);
  return {
    ...mergeExtra({ record: local, clock: lc }, { record: remote, clock: rc }, KNOWN),
    ...(local.place ? { place: local.place } : {}),
    id: local.id,
    name: nameHead.name,
    nameUpdatedAt: nameClock(nameHead),
    // Always merge the item sets — two live devices may have edited different
    // ingredients of the same kit while disconnected.
    items: mergeRecordSet(local.items, remote.items, mergeNote),
    deletedAt: head.deletedAt,
    createdAt: Math.min(local.createdAt, remote.createdAt),
    updatedAt: Math.max(local.updatedAt, remote.updatedAt),
  };
}

/** The name resolves on its OWN clock. Tie → the lexicographically greater
 *  name (mirrors sync/merge.ts mergeList), so two devices renaming the same
 *  kit in the same millisecond still converge instead of each keeping its own. */
function laterName(a: Kit, b: Kit): Kit {
  const nc = nameClock(a) - nameClock(b);
  // Stryker disable next-line EqualityOperator: equivalent mutant, `nc > 0` is guard-shadowed by the `nc !== 0` test, and `a.name >= b.name` → `>` differs only when the tied names are identical, where both picks yield the same name
  return nc !== 0 ? (nc > 0 ? a : b) : a.name >= b.name ? a : b;
}

/** A kit copy someone else sent, without any place it may name. */
function adopted(remote: Kit): Kit {
  const known = Object.fromEntries(
    Object.entries(remote).filter(([k]) => KNOWN.includes(k) && k !== 'place')
  );
  return { ...extraFields(remote, KNOWN), ...known } as Kit;
}

/**
 * A kit that was given a new id (`nowId`, see reissue in store/kits.ts) leaves
 * its old entry behind as deleted. Someone may have changed the kit under the
 * old id before hearing of that, so whatever is there is carried over: items
 * and name, each by its own date. Whether the new one is there or deleted is
 * its own business.
 */
function followNewIds(byId: Map<string, Kit>): void {
  // More than one pass only for a kit that was given a new id twice.
  for (let pass = 0, changed = true; changed && pass < 5; pass++) {
    changed = false;
    for (const old of byId.values()) {
      const now = typeof old.nowId === 'string' ? byId.get(old.nowId) : undefined;
      if (!now || now === old) continue;
      const nameHead = laterName(now, old);
      const next: Kit = {
        ...now,
        name: nameHead.name,
        nameUpdatedAt: nameClock(nameHead),
        items: mergeRecordSet(now.items, old.items, mergeNote),
      };
      if (JSON.stringify(next) === JSON.stringify(now)) continue;
      byId.set(now.id, next);
      changed = true;
    }
  }
}

/** Merge two copies of one place's kits by id. Returns a new array; the caller
 *  sorts for its UI. Conflict-free, commutative, idempotent. */
export function mergeKits(local: Kit[], remote: Kit[]): Kit[] {
  const byId = new Map<string, Kit>();
  for (const k of local) byId.set(k.id, k);
  for (const r of remote) {
    const cur = byId.get(r.id);
    byId.set(r.id, cur ? mergeKit(cur, r) : adopted(r));
  }
  followNewIds(byId);
  return Array.from(byId.values());
}
