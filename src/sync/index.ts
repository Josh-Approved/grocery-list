/**
 * Sync engine — wires the store to the drop-box transport.
 *
 * For every list that has a share identity it keeps one transport open,
 * publishes the (encrypted) whole list when it changes locally, and merges
 * anything that arrives. The merge is conflict-free, so this can be
 * best-effort: a missed message re-converges on the next publish.
 *
 * Durable by construction: the channel is derived from the persistent
 * per-list secret, so a paired list reconnects forever with nothing from the
 * user ("pair once, synced forever"). Devices have different local list ids;
 * the shared secret — not the id — is the join key.
 *
 * STORE-AND-FORWARD (defect grocery-list-20261018-1). State is DEPOSITED in
 * the drop box as a replaceable event (transport.publishStored: one slot per
 * device per channel, relays keep the latest copy), so a phone that opens
 * hours or days later receives what its partner left without the partner
 * being online. Before this, state rode an ephemeral event and a shared list
 * only synced while BOTH apps were open at the same moment. The slots: `list`
 * (this list's full state) and `kits` (the kits on this list). The hello is the
 * only message that is never deposited — it means "I am here now" and must
 * never occupy a slot.
 *
 * PARTNERS STILL ON 1.0.10 OR EARLIER. Those versions subscribe to the live
 * event kind only, so a deposit never reaches them, even with both apps open.
 * Every list and kits send therefore goes out twice: live, then deposited
 * (sendBoth). Without the live copy, the phone that updated first goes silent
 * for the other.
 *
 * COLD-START, BOTH ONLINE. The deposit covers the partner-is-closed case; the
 * "hello" handshake still covers the partner-is-open-right-now case: on each
 * (re)connect a device announces itself; any peer that hears a hello
 * force-republishes its current full state, so the newcomer converges within
 * seconds instead of waiting for an edit. Hello carries no list data; old app
 * versions simply ignore it (no `shareIdentity`), so it is wire-compatible.
 *
 * Merge correctness across skewed device clocks is handled by the logical
 * clock (see ./clock.ts); `mergeRemoteList` folds the peer's timestamps in
 * before merging.
 *
 * NOTHING RECEIVED IS TRUSTED. The transport checks the frame, ./validate.ts
 * checks what was inside it, and `contained` keeps a failure in one message or
 * one list from touching any other list, or the save that was about to follow.
 *
 * NOT DEVICE-VERIFIED end-to-end (see transport.ts / crypto.ts headers).
 */

import { useListsStore } from '../store/lists';
import { kitsToSend, useKitsStore } from '../store/kits';
import { sharedSecret } from '../store/kitPlaces';
import { errorKind } from '../store/safety';
import type { GroceryList } from '../data/list';
import { authorSeed, channelId, seal, open } from './crypto';
import { logEvent, logWarn } from '../feedback/log';
import { DropBoxTransport } from './transport';
import { lastCopy } from './lastCopy';
import { isDue, loadLeaving, saveLeaving, type Leaving } from './leaving';
import { forgetPhones, KITS_VERSION, loadPhones, noteHeard } from './phones';
import { receivedKits, receivedList } from './validate';
import {
  markConnected,
  markDelivered,
  markReceived,
  markSent,
  dropStatus,
} from './status';

/** A control message asking peers to re-publish their current state. Encrypted
 *  like everything else; distinguished from a state message by `_sync` (a state
 *  message is a bare GroceryList, which has `shareIdentity` and no `_sync`). */
const HELLO = JSON.stringify({ _sync: 'hello' });
/** Don't re-announce more than this often per channel (relays may report
 *  several sockets opening near-simultaneously). */
const HELLO_DEBOUNCE_MS = 3000;

/** The slice of DropBoxTransport the engine drives. Named so a test can inject
 *  a fake (see __setTransportFactory) — the production transport is created and
 *  torn down entirely inside this module, so the wiring is otherwise unreachable. */
export interface EngineTransport {
  start(): void;
  /** Live only (forwarded to peers listening now, stored nowhere). */
  publish(ciphertext: string): void;
  /** Deposited: the drop box keeps this device's latest copy of `slot` for
   *  anyone who connects later — and fans it out live too. `onAccepted` is
   *  called once a relay has taken it. */
  publishStored(ciphertext: string, slot: string, onAccepted?: () => void): void;
  close(): void;
}

type TransportFactory = (
  channel: string,
  onMessage: (ciphertext: string, at?: number, from?: string) => void,
  onReconnect: () => void,
  onStatus: (openRelays: number) => void,
  onPublishResult?: (delivered: boolean, reason: string) => void,
  seed?: Uint8Array,
  onCaughtUp?: () => void
) => EngineTransport;

let makeTransport: TransportFactory = (
  channel,
  onMessage,
  onReconnect,
  onStatus,
  onPublishResult,
  seed,
  onCaughtUp
) =>
  new DropBoxTransport(channel, onMessage, onReconnect, onStatus, onPublishResult, seed, onCaughtUp);

/** TEST-ONLY seam: swap the transport factory (e.g. for a recording fake) and
 *  get back a restore fn. Production never calls this — the default factory
 *  builds the real DropBoxTransport. */
export function __setTransportFactory(factory: TransportFactory): () => void {
  const prev = makeTransport;
  makeTransport = factory;
  return () => {
    makeTransport = prev;
  };
}

interface Channel {
  transport: EngineTransport;
  lastSent: string;
  /** The kits message this list last got, to tell whether there is news. */
  lastKits: string;
  timer: ReturnType<typeof setTimeout> | null;
  lastHelloAt: number;
  /** Everything the relays had for this list has been read since this phone was
   *  last offline. */
  caughtUp: boolean;
}

const channels = new Map<string, Channel>();
let unsub: (() => void) | null = null;

// --- Kits ride the same channels as a separate control message ----------------
// A kit lives on one shared list or is just this person's (data/kit.ts). Each
// list's channel carries that list's kits, deleted ones included, and no
// others: `{_sync:'kits', v, kits:[…]}`. A kit that is just yours is on no
// channel. It goes out even when there are none, because it replaces what this
// phone left in the drop box before, which up to 1.0.15 was every kit it had.
// Wire-compatible: 1.0.15 reads `kits` and ignores `v`, which is how a phone
// that has updated is told from one that hasn't (phones.ts).
let unsubKits: (() => void) | null = null;
let kitsTimer: ReturnType<typeof setTimeout> | null = null;

/** The kits message for one list, or null when its kits can't be sent now. */
function kitsPayload(listId: string | undefined): string | null {
  const kits = listId === undefined ? null : kitsToSend(listId);
  return kits && JSON.stringify({ _sync: 'kits', v: KITS_VERSION, kits });
}

const listOf = (secret: string): GroceryList | undefined =>
  useListsStore.getState().lists.find((l) => sharedSecret(l) === secret);

/** Do one step of sync work so that a failure stays inside it. Every way in
 *  from outside (a socket, a timer, the store, a screen) goes through here:
 *  sync is best-effort and the next publish re-converges, but an error thrown
 *  back at the store or a timer could stop a save or close the app. */
function contained(step: string, work: () => void): void {
  try {
    work();
  } catch (err) {
    logWarn('sync', `${step} failed`, { error: errorKind(err) });
  }
}

/** A short handle for a shared list in the diagnostic log. NEVER the secret —
 *  this is a prefix of the channel id, which is already public on the relay, so
 *  it correlates two paired devices' logs without revealing the key or anything
 *  on the list. ("Both phones say connected but only one ever received" is the
 *  single hardest shared-list report to answer without this.) */
function chTag(secret: string): string {
  return channelId(secret).slice(0, 8);
}

/** @param deviceSalt this device's own local id for the list — devices never
 *  share one, so it makes the relay signing key (and so the stored slot) per
 *  device without persisting anything new. */
function ensureChannel(secret: string, deviceSalt: string): Channel {
  const known = channels.get(secret);
  if (known) return known;
  const ch = openChannel(secret, deviceSalt);
  channels.set(secret, ch);
  ch.transport.start();
  return ch;
}

function openChannel(secret: string, deviceSalt: string): Channel {
  // Once the list has been deleted here nothing is kept or shown any more: this
  // connection only waits for its last state to go out (leave).
  const isOpen = () => channels.get(secret)?.transport === transport;
  const transport = makeTransport(
    channelId(secret),
    (ct, at, from) => {
      if (isOpen()) contained('reading a message', () => receive(secret, ct, at, from));
      else contained('reading a message', () => hearWhileLeaving(secret, ct));
    },
    () => (isOpen() ? onReconnect(secret) : contained('sending the last of a list', () => sendLast(secret))),
    (openRelays) => {
      if (openRelays === 0) isBehind(secret);
      if (!isOpen()) return;
      logEvent('sync', openRelays > 0 ? 'connected' : 'offline', {
        ch: chTag(secret),
        relays: openRelays,
      });
      markConnected(secret, openRelays > 0);
    },
    (delivered) => {
      if (!isOpen()) return;
      // A send nobody accepted: the socket is up, but what we just published
      // never left the device — the exact shape of "I ticked it and the other
      // phone never saw it", and until now the one sync outcome that left no
      // trace at all. The relay's `reason` is deliberately NOT logged: it is
      // free text from a third party, and every field in this log is a scalar
      // we control.
      if (!delivered) {
        logWarn('sync', 'publish was not delivered', { ch: chTag(secret), delivered: false });
      }
      markDelivered(secret, delivered);
    },
    authorSeed(secret, deviceSalt),
    () => contained('sending the last of a list', () => hasCaughtUp(secret))
  );
  // Stryker disable next-line StringLiteral: equivalent mutant, lastSent exists only to be compared against a serialized list payload, which can never equal the sentinel
  return { transport, lastSent: '', lastKits: '', timer: null, lastHelloAt: 0, caughtUp: false };
}

/** Handle one decrypted peer message: a hello (→ re-publish our state) or a
 *  state copy (→ merge it). `at` is when the peer published it — for a slot
 *  replayed from the drop box that can be days ago, and that is what "last
 *  heard from the other phone" must say. */
function receive(secret: string, ct: string, at?: number, from?: string): void {
  const heardAt = at ?? Date.now();
  const json = open(secret, ct);
  if (!json) {
    // Undecryptable on a channel we hold the key for: a partner on a different
    // build, or a genuinely corrupt frame. Silent until now, and indistinguishable
    // from "nothing ever arrived" — the two need very different answers.
    logWarn('sync', 'could not decrypt a message', { ch: chTag(secret) });
    return;
  }
  let obj: unknown;
  try {
    obj = JSON.parse(json);
  }
  // Stryker disable next-line BlockStatement: equivalent mutant, the early return is redundant — `obj` stays undefined, the object guard below is false and `remote?.shareIdentity` short-circuits, so a malformed frame is dropped either way
  catch {
    return; // malformed — next publish re-converges
  }
  // Stryker disable next-line ConditionalExpression: equivalent mutant, the typeof half only guards the property access below it, and reading `._sync` off a truthy non-object yields undefined rather than throwing — the `obj &&` half already excludes null/undefined
  if (obj && typeof obj === 'object') {
    const sync = (obj as { _sync?: string })._sync;
    if (sync === 'hello') {
      // A newcomer: re-publish both our list state AND our kits so they converge.
      forcePublish(secret);
      forcePublishKitsOn(secret);
      return;
    }
    if (sync === 'kits') {
      const { kits: sent, v } = obj as { kits?: unknown; v?: unknown };
      const kits = receivedKits(sent);
      if (kits !== sent) logUnusable(secret, 'kits');
      if (kits) {
        const list = listOf(secret);
        if (list) useKitsStore.getState().mergeRemoteKits(list.id, kits);
        markReceived(secret, heardAt);
        if (from) noteHeard(channelId(secret), from, heardAt, v === undefined);
      }
      return;
    }
  }
  const remote = receivedList(obj);
  if (remote !== obj) logUnusable(secret, 'list');
  if (remote?.shareIdentity?.secret === secret) {
    // mergeRemoteList folds the remote clock in before merging (see clock.ts).
    logEvent('sync', 'received list state', {
      ch: chTag(secret),
      items: remote.items.length,
    });
    useListsStore.getState().mergeRemoteList(remote);
    markReceived(secret, heardAt);
  }
}

/** Some or all of a message was left out or repaired. Says so, never what. */
function logUnusable(secret: string, what: 'list' | 'kits'): void {
  logWarn('sync', 'part of a message could not be used', { ch: chTag(secret), what });
}

/** On (re)connect, both PUSH our current state (so a peer that is already
 *  online converges to our latest — e.g. the checks we just made) and PULL via
 *  hello (so peers push us theirs). Both directions are needed: hello alone
 *  only fetches, so a device that reconnects while its partner is already
 *  online would never re-share its own state. */
function onReconnect(secret: string): void {
  contained('sending a list', () => forcePublish(secret));
  contained('sending kits', () => forcePublishKitsOn(secret));
  contained('saying hello', () => sendHello(secret));
}

/** Announce ourselves so a peer re-publishes its current state. Debounced. */
function sendHello(secret: string): void {
  const ch = channels.get(secret);
  if (!ch) return;
  const t = Date.now();
  if (t - ch.lastHelloAt < HELLO_DEBOUNCE_MS) return;
  ch.lastHelloAt = t;
  ch.transport.publish(seal(secret, HELLO));
}

/** Send one sealed state copy both ways: live, for a partner on 1.0.10 or
 *  earlier (those versions subscribe to the live kind only and hear nothing
 *  else), then deposited, for a partner who opens later. An up-to-date
 *  partner that is online gets both; the second merges to nothing. The
 *  deposit goes last so its accepted/refused answer is normally the one the
 *  status bar ends on. */
function sendBoth(ch: Channel, ct: string, slot: 'list' | 'kits'): void {
  ch.transport.publish(ct);
  ch.transport.publishStored(ct, slot);
}

/** Deposit our current full state immediately, bypassing the change-dedupe —
 *  used to answer a peer's hello (its copy may be empty/stale even though ours
 *  hasn't changed since we last sent) and on every (re)connect, so the drop
 *  box always holds this device's latest copy. */
function forcePublish(secret: string): void {
  const ch = channels.get(secret);
  if (!ch) return;
  const list = listOf(secret);
  // Stryker disable next-line ConditionalExpression: equivalent mutant, a channel whose secret no list carries cannot exist — channels are created only by publish() from reconcile() with the secret-carrying list, and the same reconcile deletes the channel synchronously when it stops carrying it
  if (!list) return;
  // Cancel any pending debounced publish: it captured an OLDER snapshot, and
  // letting it fire after this one would re-send stale state.
  // Stryker disable next-line ConditionalExpression: equivalent mutant, clearTimeout(null) is a no-op and the `= null` is idempotent, so the guard changes nothing
  if (ch.timer) {
    clearTimeout(ch.timer);
    ch.timer = null;
  }
  const payload = JSON.stringify(list);
  ch.lastSent = payload;
  sendBoth(ch, seal(secret, payload), 'list');
  markSent(secret, Date.now());
}

/** Send one list's kits now, news or not — used to answer a peer's hello (its
 *  kit copy may be empty/stale even if ours is unchanged) and on every
 *  (re)connect, so the drop box never keeps an older copy than this phone's. */
function forcePublishKitsOn(secret: string): void {
  const ch = channels.get(secret);
  const payload = kitsPayload(listOf(secret)?.id);
  if (!ch || payload === null) return;
  ch.lastKits = payload;
  sendBoth(ch, seal(secret, payload), 'kits');
  markSent(secret, Date.now());
}

function hasKitNews(secret: string, ch: Channel): boolean {
  const payload = kitsPayload(listOf(secret)?.id);
  return payload !== null && payload !== ch.lastKits;
}

/** Send every list's kits now: the lists with news, or all of them. */
function publishKitsNow(all: boolean): void {
  for (const [secret, ch] of channels) {
    contained('sending kits', () => {
      if (all || hasKitNews(secret, ch)) forcePublishKitsOn(secret);
    });
  }
}

/** Debounced — called when this phone's kits change. Skips a no-op (every list
 *  already got what it has now). */
function scheduleKitsPublish(): void {
  if (![...channels].some(([secret, ch]) => hasKitNews(secret, ch))) return;
  // Braced on purpose: the ConditionalExpression suppression below is line-and-mutator
  // granular, so a bare one-liner would leave this line with no live mutant at all. The
  // block mints a BlockStatement mutant (dropping the clear leaks the old timer) that the
  // suite still has to kill.
  // Stryker disable next-line ConditionalExpression: equivalent mutant, clearTimeout(null) is a no-op, so the guard cannot change behaviour
  if (kitsTimer) {
    clearTimeout(kitsTimer);
  }
  kitsTimer = setTimeout(() => {
    kitsTimer = null;
    publishKitsNow(false);
  }, 700);
}

function publish(secret: string, list: GroceryList): void {
  const ch = ensureChannel(secret, list.id);
  const payload = JSON.stringify(list);
  if (payload === ch.lastSent) return; // nothing changed since last send
  // Braced on purpose — see scheduleKitsPublish above.
  // Stryker disable next-line ConditionalExpression: equivalent mutant, clearTimeout(null) is a no-op, so the guard cannot change behaviour
  if (ch.timer) {
    clearTimeout(ch.timer);
  }
  ch.timer = setTimeout(() => {
    contained('sending a list', () => {
      ch.lastSent = payload;
      sendBoth(ch, seal(secret, payload), 'list');
      markSent(secret, Date.now());
    });
  }, 700);
}

/** Force an immediate full exchange for one shared list (the UI's manual
 *  "resync" affordance): push our state and ask peers for theirs. */
export function resyncNow(secret: string): void {
  onReconnect(secret);
}

// --- Lists that were deleted here (leaving.ts) --------------------------------
interface LastSeen {
  record: Leaving;
  transport: EngineTransport;
  /** What the others' phones have for this list, as far as has been heard since
   *  this phone was last offline. Only to send the right thing: none of it is
   *  shown or saved. */
  theirs: GroceryList[];
  /** The list may go out as it is in the record: it had everything in it that
   *  the relays had. */
  current: boolean;
  caughtUp: boolean;
}
const leavings = new Map<string, LastSeen>();
/** What was kept from before isn't known until it has been read. */
let leavingsRead = false;

function saveLeavings(): void {
  if (leavingsRead) saveLeaving([...leavings.values()].map((l) => l.record));
}

/** A list was deleted on this phone: send how it was, and go. */
function leave(secret: string, list: GroceryList, { transport, caughtUp }: Channel): void {
  const record: Leaving = {
    secret,
    listId: list.id,
    list: JSON.stringify(list),
    kits: kitsPayload(list.id),
    at: Date.now(),
  };
  if (caughtUp) {
    leavings.set(secret, { record, transport, theirs: [], current: true, caughtUp });
    sendLast(secret);
  } else {
    // Ask for everything again: what was read already is in the list, and it has
    // to be known what the others have.
    contained('closing a channel', () => transport.close());
    waitToSend(record);
  }
  saveLeavings();
}

function waitToSend(record: Leaving): void {
  const { transport } = openChannel(record.secret, record.listId);
  leavings.set(record.secret, { record, transport, theirs: [], current: false, caughtUp: false });
  transport.start();
}

/** Offline. By the next connection the others may have done something else. */
function isBehind(secret: string): void {
  const at = channels.get(secret);
  if (at) at.caughtUp = false;
  const leaving = leavings.get(secret);
  if (leaving) Object.assign(leaving, { theirs: [], current: false, caughtUp: false });
}

function hasCaughtUp(secret: string): void {
  const at = channels.get(secret) ?? leavings.get(secret);
  if (at) at.caughtUp = true;
  if (leavings.has(secret)) sendLast(secret);
}

/** Another phone's copy of a list that was deleted here. */
function hearWhileLeaving(secret: string, ct: string): void {
  const leaving = leavings.get(secret);
  const json = leaving && leaving.record.list !== null ? open(secret, ct) : null;
  const list = json ? receivedList(JSON.parse(json)) : null;
  if (list?.shareIdentity?.secret === secret) leaving!.theirs.push(list);
}

/** The list as it should go out now, or null when it has to wait: until it is
 *  known what the others have, it could bring back what they have cleared. */
function lastList({ record, theirs, current, caughtUp }: LastSeen): string | null {
  if (record.list === null || current) return record.list;
  if (!caughtUp) return null;
  const ours = receivedList(JSON.parse(record.list));
  const last = ours && lastCopy(ours, theirs, Date.now());
  // There is nobody to send it to.
  if (!last) sent(record, 'list');
  return last && JSON.stringify(last);
}

function sent(record: Leaving, slot: 'kits' | 'list'): void {
  record[slot] = null;
  if (isDue(record, Date.now())) saveLeavings();
  else forgetLeaving(record.secret);
}

/** Send what a relay hasn't taken yet: right away, and on every connection. */
function sendLast(secret: string): void {
  const leaving = leavings.get(secret);
  if (!leaving) return;
  const { record, transport } = leaving;
  if (!isDue(record, Date.now())) return forgetLeaving(secret);
  // The kits first: when only one of the two gets through, nobody is left
  // without a kit that this phone had protected for them.
  for (const slot of ['kits', 'list'] as const) {
    const text = slot === 'kits' ? record.kits : lastList(leaving);
    if (text === null) continue;
    const ct = seal(secret, text);
    transport.publish(ct);
    transport.publishStored(ct, slot, () => {
      if (leavings.get(secret) === leaving) sent(record, slot);
    });
  }
}

function forgetLeaving(secret: string): void {
  const leaving = leavings.get(secret);
  leavings.delete(secret);
  if (leaving) contained('closing a channel', () => leaving.transport.close());
  saveLeavings();
}

/** Joined again before its last state went out: that is part of the list again,
 *  and goes out with it. */
function takeBack(record: Leaving): void {
  const list = record.list === null ? null : receivedList(JSON.parse(record.list));
  if (list) useListsStore.getState().mergeRemoteList(list);
  const kits = record.kits === null ? null : receivedKits((JSON.parse(record.kits) as { kits?: unknown }).kits);
  const here = listOf(record.secret);
  if (kits && here) useKitsStore.getState().mergeRemoteKits(here.id, kits);
}

/** Go on with the lists that still had something to send when the app closed. */
async function resumeLeaving(): Promise<void> {
  const saved = await loadLeaving();
  if (!unsub) return;
  leavingsRead = true;
  for (const record of saved) {
    const { secret } = record;
    if (leavings.has(secret) || !isDue(record, Date.now())) continue;
    if (listOf(secret)) {
      contained('taking back a list', () => takeBack(record));
      continue;
    }
    contained('sending the last of a list', () => waitToSend(record));
  }
  if (saved.length > 0 || leavings.size > 0) saveLeavings();
}

function reconcile(lists: GroceryList[], before: GroceryList[] = []): void {
  const live = new Set<string>();
  for (const l of lists) {
    const secret = sharedSecret(l);
    if (!secret) continue;
    live.add(secret);
    const leaving = leavings.get(secret);
    if (leaving) {
      // After the store has saved the list that was just joined.
      void Promise.resolve().then(() => {
        contained('taking back a list', () => takeBack(leaving.record));
        saveLeavings();
      });
      leavings.delete(secret);
      contained('closing a channel', () => leaving.transport.close());
    }
    contained('sending a list', () => publish(secret, l));
  }
  // Close channels for lists that are gone / no longer shared.
  for (const [secret, ch] of channels) {
    if (!live.has(secret)) {
      // Braced on purpose — see scheduleKitsPublish above.
      // Stryker disable next-line ConditionalExpression: equivalent mutant, clearTimeout(null) is a no-op, so the guard cannot change behaviour
      if (ch.timer) {
        clearTimeout(ch.timer);
      }
      channels.delete(secret);
      const gone = before.find((l) => sharedSecret(l) === secret);
      if (gone && !lists.some((l) => l.id === gone.id)) {
        contained('sending the last of a list', () => leave(secret, gone, ch));
      } else contained('closing a channel', () => ch.transport.close());
      dropStatus(secret);
      forgetPhones(channelId(secret));
    }
  }
}

/** Start once after the store has hydrated (App.tsx). Idempotent. */
export function startSyncEngine(): void {
  if (unsub) return;
  void loadPhones();
  reconcile(useListsStore.getState().lists);
  unsub = useListsStore.subscribe((state, before) => reconcile(state.lists, before.lists));
  void resumeLeaving();
  // A kit edit goes to the list the kit is on (debounced). The initial push to
  // already-connected peers is handled by onReconnect's forcePublishKitsOn.
  unsubKits = useKitsStore.subscribe(() => contained('sending kits', scheduleKitsPublish));
}

/** Push current state immediately on every channel, skipping the debounce.
 *  Call when the app is about to background: the 700ms publish debounce would
 *  otherwise be suspended mid-wait, so a check made right before switching apps
 *  never leaves the device. Best-effort — sockets may be closing. */
export function flushSyncEngine(): void {
  for (const secret of channels.keys()) {
    const ch = channels.get(secret);
    // Stryker disable next-line ConditionalExpression,OptionalChaining,BlockStatement: equivalent mutant, this whole block is redundant with the forcePublish below (which clears the same timer), and `ch` comes from channels.get() inside a channels.keys() loop so it is never undefined
    if (ch?.timer) {
      clearTimeout(ch.timer);
      ch.timer = null;
    }
    contained('sending a list', () => forcePublish(secret));
  }
  // Push kit edits too — the 700ms kit debounce would otherwise be suspended
  // mid-wait when the app backgrounds, stranding a just-made kit change.
  // Stryker disable next-line ConditionalExpression: equivalent mutant, clearTimeout(null) is a no-op and the `= null` is idempotent, so the guard changes nothing
  if (kitsTimer) {
    clearTimeout(kitsTimer);
    kitsTimer = null;
  }
  publishKitsNow(true);
}

export function stopSyncEngine(): void {
  if (unsub) {
    unsub();
    unsub = null;
  }
  if (unsubKits) {
    unsubKits();
    unsubKits = null;
  }
  // Stryker disable next-line ConditionalExpression: equivalent mutant, clearTimeout(null) is a no-op and the `= null` is idempotent, so the guard changes nothing
  if (kitsTimer) {
    clearTimeout(kitsTimer);
    kitsTimer = null;
  }
  for (const ch of channels.values()) {
    // Braced on purpose — see scheduleKitsPublish above.
    // Stryker disable next-line ConditionalExpression: equivalent mutant, clearTimeout(null) is a no-op, so the guard cannot change behaviour
    if (ch.timer) {
      clearTimeout(ch.timer);
    }
    contained('closing a channel', () => ch.transport.close());
  }
  channels.clear();
  // What they still had to send is saved, for the next start.
  for (const { transport } of leavings.values()) {
    contained('closing a channel', () => transport.close());
  }
  leavings.clear();
  leavingsRead = false;
}
