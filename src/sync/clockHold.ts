/**
 * What to do when this phone's own saved dates run ahead of its clock.
 *
 * The merge goes by dates, so dates that are too new matter. But a phone that
 * opens and finds its own dates more than a day ahead can't tell which of two
 * things happened:
 *
 *  - its clock WAS ahead when they were written, and has been put right. The
 *    dates are wrong, and a partner's edits would lose to them;
 *  - its clock is BEHIND now. The dates are right, and lowering them would let
 *    a partner's older copy win.
 *
 * From the inside the two look the same, so nothing saved is changed at start.
 * The dates stand (a HOLD) until something from outside settles it: the time on
 * the partner's phone, which it gives when asked (sync/index.ts). The question
 * holds a one-time word that the answer repeats, and both are sealed with the
 * list's key, so neither a stranger nor an old answer can settle it.
 *
 *  - About our time: our clock is right. The dates are lowered, once, to one day
 *    past the time they were first noticed.
 *  - Some other time: our clock may be the wrong one. They stand.
 *
 * Meanwhile copies go out with the lowered dates, so a phone whose clock had
 * been ahead doesn't keep beating its partner. Lowered dates can't harm the
 * other case: they only ever lose to what the partner has.
 */

import { MAX_SKEW_MS } from './clock';

export interface ClockHold {
  /** What the saved dates come down to: a day past when this was noticed. */
  cap: number;
  /** The newest date there was then. Later edits are dated above it, and stay
   *  in order above `cap` when lowered. */
  mark: number;
}

/** A partner's phone is taken to agree with ours within this. Half the day that
 *  a hold needs, so an ordinary difference between two phones can't decide it. */
const AGREES_WITHIN_MS = MAX_SKEW_MS / 2;

/** No real clock reads later than this (the year 2100). A saved date past it is
 *  damage, not a clock, and is lowered to it at once. */
export const LAST_REAL_DATE = Date.UTC(2100, 0, 1);

/** Whether dates up to `newest` are too new for a clock reading `phys`. */
const tooNew = (newest: number, phys: number): boolean => newest > phys + MAX_SKEW_MS;

/** The hold to start with, given the newest saved date and the one kept from
 *  last time. An earlier hold is carried on: its `cap` must not creep forward
 *  at every start, or it would overtake what the partner did in between. */
export function holdAtStart(newest: number, phys: number, kept: ClockHold | null): ClockHold | null {
  if (!tooNew(newest, phys)) return null;
  return kept ?? { cap: phys + MAX_SKEW_MS, mark: newest };
}

/** What the time on the partner's phone says about a hold. */
export function settleHold(newest: number, phys: number, theirTime: number): 'lower' | 'stand' {
  // The clock may have been put right since the hold began.
  if (!tooNew(newest, phys)) return 'stand';
  return Math.abs(theirTime - phys) <= AGREES_WITHIN_MS ? 'lower' : 'stand';
}

/** `date` as it is once lowered. Never changes which of two dates is newer,
 *  except that all those between `cap` and `mark` become the same. */
export function lowered(date: number, hold: ClockHold): number {
  if (date <= hold.cap) return date;
  return date <= hold.mark ? hold.cap : hold.cap + (date - hold.mark);
}

/** A hold as saved, or null when there is none that can be read. */
export function readHold(saved: string | null): ClockHold | null {
  try {
    const { cap, mark } = JSON.parse(saved ?? '') as ClockHold;
    return Number.isFinite(cap) && Number.isFinite(mark) && cap < mark ? { cap, mark } : null;
  } catch {
    return null;
  }
}
