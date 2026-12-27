/**
 * The one-time note after update day: a kit now lives in one place. Only for a
 * phone that had a shared list when its kits were moved, never a new install.
 */

import { META_WHATS_NEW, getSyncMeta, setSyncMeta } from './db';

/** Which words to show: the phone had one shared list, or several. */
export type WhatsNew = 'one' | 'several';

/** What to tell this person, or null for nothing (any more). */
export async function whatsNewToShow(): Promise<WhatsNew | null> {
  const due = await getSyncMeta(META_WHATS_NEW).catch(() => null);
  return due === 'one' || due === 'several' ? due : null;
}

/** They have read it: it never shows again. */
export async function whatsNewSeen(): Promise<void> {
  await setSyncMeta(META_WHATS_NEW, 'seen').catch(() => {});
}
