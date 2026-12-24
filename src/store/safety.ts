/**
 * Keeping one problem from becoming everyone's: a saved record that can't be
 * read must not hide the others, and a listener that throws must not stop the
 * store from saving.
 */

import type { StoreApi } from 'zustand';
import { logWarn } from '../feedback/log';

/** What went wrong, without the error's own wording: that can quote the data. */
export function errorKind(err: unknown): string {
  return err instanceof Error ? err.name : typeof err;
}

export interface SavedRecords<T> {
  records: T[];
  /** The ones that needed a repair, which should be saved back. */
  changed: T[];
}

/**
 * Check saved records one at a time. `check` returns the record itself when it
 * is fine, a repaired copy, or null when it can't be read. An unreadable one is
 * left out of the app and left alone on disk, so that nothing is lost for good.
 */
export function readSaved<T>(
  what: string,
  saved: unknown[],
  check: (raw: unknown) => T | null
): SavedRecords<T> {
  const records: T[] = [];
  const changed: T[] = [];
  let unreadable = 0;
  for (const raw of saved) {
    let record: T | null = null;
    try {
      record = check(raw);
    } catch {
      // Counted as unreadable below.
    }
    if (record === null) {
      unreadable += 1;
      continue;
    }
    records.push(record);
    if (record !== raw) changed.push(record);
  }
  if (unreadable > 0) {
    logWarn(what, 'saved records could not be read, left on disk', { count: unreadable });
  }
  return { records, changed };
}

/**
 * Make each listener's failure its own. Zustand calls listeners inside `set`,
 * one after another, so one that throws would stop the rest from hearing about
 * the change and the action that made it from reaching its save.
 */
export function containListeners<T>(what: string, store: Pick<StoreApi<T>, 'subscribe'>): void {
  const subscribe = store.subscribe;
  store.subscribe = (listener) =>
    subscribe((state, previous) => {
      try {
        listener(state, previous);
      } catch (err) {
        logWarn(what, 'a store listener failed', { error: errorKind(err) });
      }
    });
}
