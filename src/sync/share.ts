/**
 * Share identity + the link/QR a person taps once to pair.
 *
 * The link is the *whole* handshake. After it's used the pairing is durable:
 * both devices keep the secret and the derived channel forever — "pair once,
 * synced forever" (no expiring rooms, no re-share later).
 *
 * Per-app: `SHARE_SCHEME` lives in the sibling `shareConfig.ts`, which the
 * factory syncs *only if absent* so each consuming app keeps its own scheme
 * (`grocerylist`, `packinglist`, etc.) without re-syncs clobbering it. The
 * app must also declare the same string as `expo.scheme` in app.json so
 * tapping the link launches the right app.
 *
 * Web links (optional, per app): a `grocerylist://` link is plain, untappable
 * text in WhatsApp and most chat apps, which only linkify http(s). An app that
 * sets `SHARE_WEB_URL` in its shareConfig sends a normal web address instead,
 * which opens the app directly (iOS universal link / Android app link) or,
 * without the app, a joshapproved.com page with the store buttons. The secret
 * rides in the `#` fragment, which browsers never send to the server, so the
 * studio site never sees it. Written as `#?s=` so the link still parses on
 * builds that predate web links (their parser looks for `?s=` / `&s=`).
 */

import naclUtil from 'tweetnacl-util';
import { newSecret } from './crypto';
import * as shareConfig from './shareConfig';

const SHARE_SCHEME: string = shareConfig.SHARE_SCHEME;
/** Read defensively: an app whose shareConfig predates web links has none,
 *  and keeps sending scheme links. */
const SHARE_WEB_URL: string | null =
  (shareConfig as unknown as { SHARE_WEB_URL?: string | null }).SHARE_WEB_URL ?? null;

/** The persistent shared-list identity. Stored on every paired device once
 *  minted. The channel id and the symmetric key both derive from `secret`. */
export interface ShareIdentity {
  secret: string;
  createdAt: number;
}

export function makeShareIdentity(): ShareIdentity {
  return { secret: newSecret(), createdAt: Date.now() };
}

/** The test for a NEW key, asked at every way in: a tapped link, a scanned
 *  code, the store. Every version has made keys the same way: 32 random bytes,
 *  base64. The key must also be spelled the way we spell it, because the last
 *  character has spare bits: two spellings of one key would open the same
 *  channel and then never match each other as text. */
export function isValidShareSecret(s: unknown): s is string {
  if (typeof s !== 'string' || s.length !== 44) return false;
  try {
    const bytes = naclUtil.decodeBase64(s);
    return bytes.length === 32 && naclUtil.encodeBase64(bytes) === s;
  } catch {
    return false; // not base64
  }
}

/** The test for a key ALREADY IN USE, in saved data or in a message. Looser on
 *  purpose: any key that decodes can sync, and earlier versions paired phones
 *  on whatever decoded. Being strict here would stop a list that works. */
export function canSyncWith(s: unknown): s is string {
  if (typeof s !== 'string' || s === '') return false;
  try {
    naclUtil.decodeBase64(s);
    return true;
  } catch {
    return false;
  }
}

/** Link encoding the secret. Tapping it (or scanning the QR of the same
 *  string) is all the other person does. A web link when the app has one
 *  configured, otherwise the app-scheme deep link. */
export function buildShareLink(secret: string): string {
  const s = encodeURIComponent(secret);
  if (SHARE_WEB_URL) return `${SHARE_WEB_URL}#?s=${s}`;
  return `${SHARE_SCHEME}://join?s=${s}`;
}

/** Pull the secret back out of a tapped link / scanned QR. Tolerant of the
 *  scheme being present or not — accepts any URL with an `s=` param in the
 *  query or the fragment, so a partner can share a link through any channel
 *  and old scheme links keep working forever. A key is always 44 characters, so
 *  whatever a chat app or a sentence put after it (a full stop, a bracket) is
 *  left behind. Null when there is no whole key in it, for example because a
 *  chat app cut the link short. */
export function parseShareLink(url: string): string | null {
  if (!url) return null;
  const m = url.match(/[?&#]s=([^&\s]+)/);
  // Stryker disable next-line ConditionalExpression: equivalent mutant, with no `s=` match the next line reads `m[1]` off null, which throws inside the try — and the catch returns null, the same answer by the same function
  if (!m) return null;
  try {
    const secret = decodeURIComponent(m[1]).slice(0, 44);
    return isValidShareSecret(secret) ? secret : null;
  } catch {
    return null;
  }
}

/** Whether a link was meant as an invite, even one that arrived damaged. Lets
 *  the app answer a link that can't work instead of just opening. */
export function isShareLink(url: string): boolean {
  if (!url) return false;
  const invite = [`${SHARE_SCHEME}://join`, SHARE_WEB_URL?.replace(/\/$/, '')];
  return /[?&#]s=/.test(url) || invite.some((start) => !!start && url.startsWith(start));
}
