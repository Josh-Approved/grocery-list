/**
 * The last of a shared list that was deleted on this phone.
 *
 * What someone did just before deleting a list (without a connection, perhaps)
 * still has to reach the others: a kit taken off it, say, or one that has to go
 * on under a new id. So its last state is kept here until a relay has it, also
 * when the app closes in between. Nothing is read for that list any more, and it
 * is on no screen.
 *
 * This holds the list's key and a copy of what was on it, so it has an end:
 * KEEP_LEAVING_MS after the list was deleted it goes, sent or not. That is
 * shorter than deleted items are remembered (TOMBSTONE_HORIZON_MS in
 * data/list.ts), so a copy that arrives late brings none of them back.
 * PRIVACY.md says how long.
 */

import { getSyncMeta, setSyncMeta } from '../store/db';
import { canSyncWith } from './share';

export const KEEP_LEAVING_MS = 14 * 24 * 3600 * 1000;

const META_LEAVING = 'leavingLists';

export interface Leaving {
  secret: string;
  /** The id the list had here: it goes on signing as the same phone. */
  listId: string;
  /** What is still to be sent, null for what has gone out. */
  list: string | null;
  kits: string | null;
  /** When the list was deleted. */
  at: number;
}

const isTextOrNull = (v: unknown) => v === null || typeof v === 'string';

function isLeaving(v: unknown): v is Leaving {
  const l = v as Partial<Leaving> | null;
  return (
    l !== null &&
    typeof l === 'object' &&
    canSyncWith(l.secret) &&
    typeof l.listId === 'string' &&
    isTextOrNull(l.list) &&
    isTextOrNull(l.kits) &&
    Number.isFinite(l.at)
  );
}

/** Whether there is something left to send, and time to send it. */
export function isDue(leaving: Leaving, now: number): boolean {
  return (leaving.list !== null || leaving.kits !== null) && now - leaving.at < KEEP_LEAVING_MS;
}

export async function loadLeaving(): Promise<Leaving[]> {
  try {
    const saved: unknown = JSON.parse((await getSyncMeta(META_LEAVING)) || '[]');
    if (!Array.isArray(saved)) return [];
    // A date in the future comes from a clock that was wrong: count from today.
    const now = Date.now();
    return saved.filter(isLeaving).map((l) => ({ ...l, at: Math.min(l.at, now) }));
  } catch {
    return [];
  }
}

export function saveLeaving(all: Leaving[]): void {
  setSyncMeta(META_LEAVING, all.length > 0 ? JSON.stringify(all) : '').catch(() => {});
}
