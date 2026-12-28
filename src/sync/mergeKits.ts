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
import { mergeKitNote } from '../data/note';
import { extraFields, mergeExtra } from './mergeExtra';
import { mergeRecordSet } from './mergeRecordSet';

/** Fields with a rule of their own. `place` is this phone's own note of where
 *  the kit lives, and is never taken from someone else's copy. */
const KNOWN = ['id', 'name', 'nameUpdatedAt', 'items', 'deletedAt', 'createdAt', 'updatedAt', 'place', 'nowId'];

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

/** The id a deleted kit lives on under. */
function newIdOf(k: Kit): string | undefined {
  return k.deletedAt != null && typeof k.nowId === 'string' ? k.nowId : undefined;
}

/** Once a kit has a new id it keeps it, whatever happens under the old one:
 *  somebody who changes that hasn't heard yet, and phones up to 1.0.15 leave the
 *  new id out. What they did goes to the new one (followNewIds). */
function eitherNewId(a: Kit, b: Kit): string | undefined {
  const [x, y] = [newIdOf(a), newIdOf(b)];
  return x !== undefined && y !== undefined ? (x >= y ? x : y) : (x ?? y);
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
  const nowId = eitherNewId(local, remote);
  return {
    ...mergeExtra({ record: local, clock: lc }, { record: remote, clock: rc }, KNOWN),
    ...(local.place ? { place: local.place } : {}),
    ...(nowId !== undefined ? { nowId } : {}),
    id: local.id,
    name: nameHead.name,
    nameUpdatedAt: nameClock(nameHead),
    // Always merge the item sets — two live devices may have edited different
    // ingredients of the same kit while disconnected.
    items: mergeRecordSet(local.items, remote.items, mergeKitNote),
    deletedAt: nowId === undefined ? head.deletedAt : Math.max(local.deletedAt ?? 0, remote.deletedAt ?? 0),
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
  const nowId = newIdOf(remote);
  const known = Object.fromEntries(
    Object.entries(remote).filter(([k]) => KNOWN.includes(k) && k !== 'place' && k !== 'nowId')
  );
  return { ...extraFields(remote, KNOWN), ...known, ...(nowId !== undefined ? { nowId } : {}) } as Kit;
}

/**
 * A kit that was given a new id (`nowId`, see reissue in store/kits.ts) leaves
 * its old entry behind as deleted. Someone may have changed the kit under the
 * old id before hearing of that, so whatever is there is carried over: items
 * and name, each by its own date. If the new one has been deleted, a later change
 * brings it back, as it would for any kit. If the new one isn't known here, the
 * changed kit stays where it is.
 *
 * A kit that was given a new id twice goes straight to the last one, and the
 * items leave the old entry when they arrive in the new one. So however these
 * are strung together, a small message can't become a big one.
 */
function followNewIds(byId: Map<string, Kit>): void {
  const lastOne = lastOnes(byId);
  const arriving = new Map<Kit, Kit[]>();
  for (const old of byId.values()) {
    const now = lastOne(old);
    if (!now || now === old) continue;
    const olds = arriving.get(now);
    if (olds) olds.push(old);
    else arriving.set(now, [old]);
  }
  for (const old of [...byId.values()]) {
    if (!wasChangedSince(old) || (lastOne(old) ?? old) !== old) continue;
    const { nowId: _unknown, ...kit } = old;
    byId.set(old.id, { ...kit, deletedAt: undefined });
  }
  for (const [now, olds] of arriving) {
    const nameHead = olds.reduce(laterName, now);
    const changed = Math.max(0, ...olds.filter(wasChangedSince).map((old) => old.updatedAt));
    byId.set(now.id, {
      ...now,
      ...(now.deletedAt != null && changed > kitClock(now) ? { deletedAt: undefined, updatedAt: changed } : {}),
      name: nameHead.name,
      nameUpdatedAt: nameClock(nameHead),
      items: mergeRecordSet(now.items, olds.flatMap((old) => old.items), mergeKitNote),
    });
    for (const old of olds) if (old.items.length > 0) byId.set(old.id, { ...old, items: [] });
  }
}

/** Somebody changed this kit under its old id after it got a new one: only then is
 *  it dated later than its deletion. */
const wasChangedSince = (old: Kit) => newIdOf(old) !== undefined && old.updatedAt > old.deletedAt!;

/** Finds the kit that new ids lead to: itself when it has none, null when they
 *  lead round in a ring. Remembers, so that a long string is walked only once. */
function lastOnes(byId: Map<string, Kit>): (kit: Kit) => Kit | null {
  const known = new Map<string, Kit | null>();
  return (kit) => {
    const passed: string[] = [];
    let at = kit;
    let last: Kit | null;
    for (;;) {
      const before = known.get(at.id);
      if (before !== undefined) {
        last = before;
        break;
      }
      const id = newIdOf(at);
      const next = id === undefined ? undefined : byId.get(id);
      if (!next) {
        last = at;
        break;
      }
      known.set(at.id, null); // met again before it is known: a ring
      passed.push(at.id);
      at = next;
    }
    for (const id of passed) known.set(id, last);
    return last;
  };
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
