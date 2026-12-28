/**
 * TEST-ONLY: what people last did to each part of a kit, to hold against what
 * their phones show in the end (householdSim.ts).
 *
 * Two people can change the same thing without having heard from each other. Then
 * either one may win. But nobody may end up with something that was already on
 * the screen of whoever changed it: that change is lost. So every change is noted
 * with the one that it replaced, and what shows in the end must not have been
 * replaced, on that list, by anything.
 *
 * The parts are the ones that each have a date in the app: a kit's name, an
 * item (its name and amount, or that it is deleted), and an item's note.
 */

import type { Kit, KitItem } from '../data/kit';
import { noteDate } from '../data/note';

interface Shown {
  value: string;
  at: number;
}
interface Change extends Shown {
  by: string;
  old: boolean;
  /** Where the kit was when this was done, and its id. Empty for a kit that was
   *  only put somewhere as it was. */
  on: Set<string>;
  id: string | null;
  /** Lists it hasn't been sent to. */
  unsent: Set<string>;
  /** Every place where this can be seen because of something a person did, and
   *  every kit there (place and id). */
  seen: Set<string>;
  in: Set<string>;
  replacedBy: Change[];
  /** Made on this version by somebody who is on 1.0.15 now. */
  behind: boolean;
}

const GONE = 'deleted';

/** The parts of a kit as they show. */
function partsOf(kit: Kit): Map<string, Shown> {
  const parts = new Map<string, Shown>([['name', { value: kit.name, at: kit.nameUpdatedAt ?? kit.createdAt }]]);
  for (const it of kit.items) {
    const value = it.deletedAt == null ? `${it.name} x${it.quantity ?? 1}` : GONE;
    parts.set(`${it.id} item`, { value, at: Math.max(it.updatedAt, it.deletedAt ?? 0) });
    if (it.deletedAt == null) parts.set(`${it.id} note`, { value: it.note ?? '', at: noteDate(it) });
  }
  return parts;
}

const lineOf = (it: KitItem) => JSON.stringify([it.name, it.quantity ?? 1, it.note ?? '']);
/** Same name, same items, amounts and notes. */
export function sameContents(a: Kit, b: Kit): boolean {
  const text = (k: Kit) => JSON.stringify([k.name, k.items.filter((it) => it.deletedAt == null).map(lineOf).sort()]);
  return text(a) === text(b);
}

export interface Checked {
  checked: number;
  wrong: string[];
  /** Notes that were cleared on an old phone and are there again. That phone
   *  doesn't say when a note was cleared (ARCHITECTURE.md, known limits). */
  noteBack: number;
  /** Changes that stayed behind in a kit that went on under a new id: an old
   *  phone took the deletion along to another list, and leaves the new id out. */
  leftBehind: number;
  /** The kit is there under two ids, because someone changed it while it got a new
   *  one (the same). */
  twice: boolean;
}

export interface Ledger {
  /** This kit is now in `place` as it is. `by`: the old phone that will tell the
   *  others there. */
  put(mark: string, kit: Kit, place: string, by?: string): void;
  /** An old phone had this one deleted. If somebody else still has it, what was in
   *  it can show there. */
  mayShow(mark: string, kit: Kit, place: string): void;
  change(mark: string, before: Kit, after: Kit, on: string[], by: string, old: boolean): void;
  /** The kit goes on under a new id. (An old phone passes that id on.) */
  goesOnAs(place: string, id: string, newId: string): void;
  /** Somebody deleted this one. What was changed in it goes with it, also when it
   *  went on under a new id that they hadn't heard of. What they changed
   *  themselves may never reach someone who wasn't there to hear of it, as a
   *  deleted kit goes out without its contents. */
  takenAway(place: string, id: string, by: string): void;
  /** And undid it: everything counts again. */
  putBack(place: string, id: string, by: string): void;
  wentOut(by: string, list: string): void;
  /** They put 1.0.15 back. It doesn't know what they changed on this version, and
   *  doesn't send it: that goes out again after updating, unless they leave the list
   *  before. */
  staysBehind(by: string): void;
  /** An old phone left a list: what it hadn't sent there never arrives. */
  leftUnsent(by: string, list: string): void;
  /** They left the list after somebody had deleted this kit there. A deleted kit goes
   *  out without its contents, so what they changed in it and nobody else there has
   *  (`others`: their copies, deleted or not) is no longer anywhere on that list. */
  leftDeleted(by: string, list: string, id: string, others: Kit[]): void;
  /** An old phone updated. What it had put on that list from its one pile is
   *  replaced by what this version has there, so whoever hadn't read it never will.
   *  Without a copy there that goes for what they changed as well. */
  replaced(by: string, list: string, id: string, hasCopy: boolean): void;
  /** A kit is put here under an id that another one had here before. */
  startAgain(mark: string, place: string, id: string): void;
  /** `kits` are all with this mark in one place; `linked` the places that an old
   *  phone has joined with it. */
  check(mark: string, kits: Kit[], place: string, linked: Set<string>): Checked;
}

export function makeLedger(): Ledger {
  const marks = new Map<string, Map<string, Change[]>>();
  const all: Change[] = [];
  const earlierIds = new Map<string, string>();
  const byOld: { by: string; place: string; id: string; sent: boolean; forget: () => void }[] = [];

  const changesTo = (mark: string, part: string): Change[] => {
    if (!marks.has(mark)) marks.set(mark, new Map());
    const parts = marks.get(mark)!;
    if (!parts.has(part)) parts.set(part, []);
    return parts.get(part)!;
  };
  /** The change that is showing here. A merge can date an item a little on. */
  const showing = (changes: Change[], shown: Shown): Change | undefined => {
    const same = changes.filter((c) => c.value === shown.value).sort((a, b) => a.at - b.at);
    return same.filter((c) => c.at <= shown.at).at(-1) ?? same[0];
  };
  const add = (changes: Change[], shown: Shown, more: Partial<Change>): Change => {
    const change: Change = {
      ...shown, by: '', old: false, on: new Set(), id: null, unsent: new Set(), seen: new Set(), in: new Set(), replacedBy: [], behind: false, ...more,
    };
    changes.push(change);
    all.push(change);
    return change;
  };
  const forget = (c: Change, place: string): void => {
    c.on.delete(place);
    c.in.delete(`${place} ${c.id}`);
  };
  const deleted = new Set<string>();
  const forgotten = new Map<string, Change[]>();
  /** This id and the ones the kit had before. */
  const earlierThan = (id: string): Set<string> => {
    const ids = new Set<string>();
    for (let at: string | undefined = id; at !== undefined && !ids.has(at); at = earlierIds.get(at)) ids.add(at);
    return ids;
  };
  const deletedIn = (places: Set<string>, id: string) => [...places].some((place) => deleted.has(`${place} ${id}`));
  /** Where phones were told which kit a new id stands for. */
  const told = new Set<string>();
  /** The same as far as phones in this place know, without the ones that somebody
   *  deleted there, or on a list that an old phone has joined with it. */
  const idsOf = (place: string, linked: Set<string>, id: string): Set<string> => {
    const ids = new Set<string>();
    for (const at of earlierThan(id)) {
      if (at === id || !deletedIn(linked, at)) ids.add(at);
      if (!told.has(`${place} ${at}`)) break;
    }
    return ids;
  };

  return {
    put(mark, kit, place, by) {
      for (const [part, shown] of partsOf(kit)) {
        const changes = changesTo(mark, part);
        const known = changes.find((c) => c.value === shown.value && c.at === shown.at);
        const it = known ?? add(changes, shown, {});
        it.seen.add(place);
        const where = `${place} ${kit.id}`;
        if (by && !it.in.has(where)) byOld.push({ by, place, id: kit.id, sent: false, forget: () => it.in.delete(where) });
        it.in.add(where);
      }
    },
    mayShow(mark, kit, place) {
      for (const [part, shown] of partsOf(kit)) {
        const changes = changesTo(mark, part);
        (changes.find((c) => c.value === shown.value && c.at === shown.at) ?? add(changes, shown, {})).seen.add(place);
      }
    },
    change(mark, before, after, on, by, old) {
      const was = partsOf(before);
      for (const [part, shown] of partsOf(after)) {
        const then = was.get(part);
        if (then && then.value === shown.value && then.at === shown.at) continue;
        // On 1.0.15 a clock that is behind can date a change before what it
        // replaces. Then it need not last.
        const lasts = !then || !old || shown.at > then.at;
        const changes = changesTo(mark, part);
        const replaced = then && showing(changes, then);
        const next = add(changes, shown, {
          by, old, on: new Set(on), id: after.id, unsent: new Set(on), seen: new Set(on), in: new Set(on.map((place) => `${place} ${after.id}`)),
        });
        if (lasts) replaced?.replacedBy.push(next);
      }
    },
    goesOnAs(place, id, newId) {
      if (id === newId) return;
      earlierIds.set(newId, id);
      told.add(`${place} ${newId}`);
    },
    takenAway(place, id, by) {
      deleted.add(`${place} ${id}`);
      const theirs = all.filter((c) => c.by === by && c.id === id && c.on.has(place));
      theirs.forEach((c) => forget(c, place));
      forgotten.set(`${place} ${id} ${by}`, theirs);
    },
    putBack(place, id, by) {
      deleted.delete(`${place} ${id}`);
      for (const c of forgotten.get(`${place} ${id} ${by}`) ?? []) {
        c.on.add(place);
        c.in.add(`${place} ${id}`);
      }
    },
    staysBehind(by) {
      for (const c of all) if (c.by === by) c.behind = true;
    },
    wentOut(by, list) {
      for (const c of all) if (c.by === by) c.unsent.delete(list);
      for (const put of byOld) if (put.by === by && put.place === list) put.sent = true;
    },
    replaced(by, list, id, hasCopy) {
      for (const c of all) if (c.by === by) c.behind = false;
      for (const put of byOld) if (put.by === by && put.place === list && put.id === id) put.forget();
      if (hasCopy) return;
      for (const c of all) if (c.by === by && c.id === id && c.on.has(list)) forget(c, list);
    },
    leftUnsent(by, list) {
      for (const put of byOld) if (put.by === by && put.place === list && !put.sent) put.forget();
      for (const c of all) {
        if (c.by === by && (c.behind || c.unsent.has(list))) forget(c, list);
      }
    },
    leftDeleted(by, list, id, others) {
      const there = others.flatMap((k) => [...partsOf(k).values()]);
      for (const c of all) {
        if (c.by === by && c.id === id && c.on.has(list) && !there.some((s) => s.at === c.at && s.value === c.value)) forget(c, list);
      }
    },
    startAgain(mark, place, id) {
      for (const changes of marks.get(mark)?.values() ?? []) {
        for (const c of changes) {
          c.in.delete(`${place} ${id}`);
          if (c.id === id) c.on.delete(place);
        }
      }
    },
    check(mark, kits, place, linked) {
      const related = (a: Kit, b: Kit) => [...earlierThan(a.id)].some((id) => earlierThan(b.id).has(id));
      const twice = kits.some((k) => kits.some((other) => other !== k && related(k, other)));
      const out: Checked = { checked: 0, wrong: [], noteBack: 0, leftBehind: 0, twice };
      const shownIn = new Map(kits.map((k) => [k, partsOf(k)]));
      const here = (c: Change) => c.replacedBy.filter((n) => n.on.has(place));
      const laterIn = (kit: Kit, c: Change) => {
        const ids = idsOf(place, linked, kit.id);
        return here(c).filter((n) => n.id !== null && ids.has(n.id) && !wentAlong(n.id));
      };
      // The kit was given a new id, its changes went there, and somebody deleted
      // that one. This one may be back since, as an old phone still had it.
      const wentAlong = (id: string) => [...earlierIds.keys()].some((next) => next !== id && earlierThan(next).has(id) && deletedIn(linked, next));
      const isCurrent = (kit: Kit, part: string): boolean => {
        const shown = shownIn.get(kit)!.get(part);
        const ofItem = part.replace(/note$/, 'item');
        // The item was deleted, and its note with it.
        if (!shown && ofItem !== part) return shownIn.get(kit)!.has(ofItem) && isCurrent(kit, ofItem);
        const c = shown && showing(changesTo(mark, part), shown);
        return c !== undefined && laterIn(kit, c).length === 0;
      };
      for (const kit of kits) {
        const parts = shownIn.get(kit)!;
        for (const [part, shown] of parts) {
          out.checked++;
          const changes = changesTo(mark, part).filter((c) => [...c.seen].some((s) => linked.has(s)));
          const c = showing(changes, shown);
          if (!c) {
            out.wrong.push(`${part} is "${shown.value}", which nobody did`);
            continue;
          }
          const later = laterIn(kit, c);
          const isElsewhere = () => kits.some((k) => k !== kit && related(k, kit) && isCurrent(k, part));
          if (later.length === 0) {
            if (here(c).some((n) => n.id !== null && n.id !== kit.id && earlierThan(kit.id).has(n.id) && !deletedIn(linked, n.id)) && !isElsewhere()) out.leftBehind++;
            continue;
          }
          // One of two that were one kit before may lack what the other one has.
          if (isElsewhere()) continue;
          if (part.endsWith('note') && later.every((n) => n.old && n.value === '')) out.noteBack++;
          else out.wrong.push(`${part} is "${shown.value}", but was changed to "${later.at(-1)!.value}" since`);
        }
      }
      // An item that isn't there at all has to have been deleted by somebody.
      for (const [part, changes] of marks.get(mark) ?? []) {
        if (!part.endsWith('item')) continue;
        for (const kit of kits) {
          if (shownIn.get(kit)!.has(part)) continue;
          out.checked++;
          // It may show under the kit's other id, when that is there as well.
          if (kits.some((k) => related(k, kit) && shownIn.get(k)!.has(part))) continue;
          const ids = [...idsOf(place, linked, kit.id)];
          const kept = changes.find(
            (c) => c.value !== GONE && ids.some((id) => !wentAlong(id) && c.in.has(`${place} ${id}`) && !here(c).some((n) => n.id === id))
          );
          if (kept) out.wrong.push(`${part} "${kept.value}" is missing`);
        }
      }
      return out;
    },
  };
}
