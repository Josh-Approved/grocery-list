/**
 * Which phones on a shared list still have an older version of the app.
 *
 * Versions up to 1.0.15 send all their kits to every list they share, so they
 * can carry a kit from one list to another. The screens about sharing say so
 * while such a phone is about, and stop when it has updated. A kits message
 * from this version on carries a mark; one without it comes from an older phone.
 *
 * A phone is known here only by the key it signs one list's copies with. That
 * key is different for every list and says nothing about whose phone it is.
 * Nothing in here is ever sent.
 */

import { create } from 'zustand';
import { getSyncMeta, setSyncMeta } from '../store/db';

/** The mark on a kits message: this phone keeps each kit to one place. */
export const KITS_VERSION = 2;

const META_PHONES = 'phones';
const DAY = 24 * 3600 * 1000;
/** A phone nobody has heard from for this long no longer counts. */
const FORGET_AFTER_MS = 90 * DAY;
/** Phones remembered per list: far more than a list has, and still a bound. */
const MAX_PHONES = 50;

interface Heard {
  /** When its last kits message was sent. */
  at: number;
  old: boolean;
}
type Phones = { [channel: string]: { [phone: string]: Heard } };

export const usePhonesStore = create<{ phones: Phones }>()(() => ({ phones: {} }));

function save(): void {
  setSyncMeta(META_PHONES, JSON.stringify(usePhonesStore.getState().phones)).catch(() => {});
}

/** One kits message was heard. A deposit left long ago can arrive after a newer
 *  one, so the latest by its own date counts. */
export function noteHeard(channel: string, phone: string, at: number, old: boolean): void {
  const { phones } = usePhonesStore.getState();
  const here = phones[channel] ?? {};
  const before = Object.prototype.hasOwnProperty.call(here, phone) ? here[phone] : undefined;
  if (before && (at < before.at || (at === before.at && old === before.old))) return;
  const kept = Object.entries({ ...here, [phone]: { at, old } })
    .sort(([, a], [, b]) => b.at - a.at)
    .slice(0, MAX_PHONES);
  usePhonesStore.setState({ phones: { ...phones, [channel]: Object.fromEntries(kept) } });
  // The date alone moves with every message; a day's difference is enough.
  if (!before || before.old !== old || at - before.at > DAY) save();
}

export function forgetPhones(channel: string): void {
  const { [channel]: gone, ...rest } = usePhonesStore.getState().phones;
  if (!gone) return;
  usePhonesStore.setState({ phones: rest });
  save();
}

/** Read what was known when the app last closed. */
export async function loadPhones(): Promise<void> {
  try {
    const saved: unknown = JSON.parse((await getSyncMeta(META_PHONES)) ?? '{}');
    if (saved === null || typeof saved !== 'object') return;
    for (const [channel, phones] of Object.entries(saved)) {
      for (const [phone, h] of Object.entries((phones ?? {}) as { [k: string]: Partial<Heard> | null })) {
        if (typeof h?.at === 'number' && typeof h.old === 'boolean') noteHeard(channel, phone, h.at, h.old);
      }
    }
  } catch {
    // Not known, then. The next message from that phone tells us again.
  }
}

export function hasOlderPhone(phones: Phones, channel: string | undefined, now: number): boolean {
  if (!channel) return false;
  return Object.values(phones[channel] ?? {}).some((h) => h.old && now - h.at < FORGET_AFTER_MS);
}
