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
 * (this list's full state) and `kits` (the kit collection). The hello is the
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

import { listToSend, needsTime, useListsStore } from '../store/lists';
import { useKitsStore } from '../store/kits';
import { errorKind } from '../store/safety';
import type { GroceryList } from '../data/list';
import { authorSeed, channelId, newSecret, seal, open } from './crypto';
import { logEvent, logWarn } from '../feedback/log';
import { canSyncWith } from './share';
import { DropBoxTransport } from './transport';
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
 *  message is a bare GroceryList, which has `shareIdentity` and no `_sync`).
 *
 *  It also asks the time. The peer answers `{ _sync: 'time', ask, at }`, with
 *  `ask` repeated so that an old answer sent again counts for nothing. Versions
 *  up to 1.0.15 ignore the question, and the answer. */
const hello = (ask: string) => JSON.stringify({ _sync: 'hello', ask });
/** The longest question answered. Ours are 44 characters. */
const MAX_ASK_CHARS = 64;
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
   *  anyone who connects later — and fans it out live too. */
  publishStored(ciphertext: string, slot: string): void;
  close(): void;
}

type TransportFactory = (
  channel: string,
  onMessage: (ciphertext: string, at?: number) => void,
  onReconnect: () => void,
  onStatus: (openRelays: number) => void,
  onPublishResult?: (delivered: boolean, reason: string) => void,
  seed?: Uint8Array
) => EngineTransport;

let makeTransport: TransportFactory = (
  channel,
  onMessage,
  onReconnect,
  onStatus,
  onPublishResult,
  seed
) =>
  new DropBoxTransport(channel, onMessage, onReconnect, onStatus, onPublishResult, seed);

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
  timer: ReturnType<typeof setTimeout> | null;
  lastHelloAt: number;
  /** The question in our last hello, until it is answered. */
  asked: string;
}

const channels = new Map<string, Channel>();
let unsub: (() => void) | null = null;

// --- Kits ride the same channels as a separate control message ----------------
// Kits are a global collection (not owned by one list), so they can't live in a
// per-list payload. Instead the whole kit collection is broadcast on EVERY open
// channel as `{_sync:'kits', kits:[…]}`. A device that shares any list with you
// therefore converges on the same kits; a solo user (no channels) keeps kits
// purely local. Wire-compatible: a state message is a bare GroceryList (no
// `_sync`), and old app versions ignore anything carrying `_sync`.
let unsubKits: (() => void) | null = null;
let kitsTimer: ReturnType<typeof setTimeout> | null = null;
// Stryker disable next-line StringLiteral: equivalent mutant, the sentinel is only ever compared against a serialized kits payload, which can never equal it
let lastKitsPayload = '';

function kitsPayload(): string {
  return JSON.stringify({ _sync: 'kits', kits: useKitsStore.getState().kits });
}

/** The list's key, if it has one that can work. */
function sharedSecret(l: GroceryList): string | undefined {
  const secret = l.shareIdentity?.secret;
  return canSyncWith(secret) ? secret : undefined;
}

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
  let ch = channels.get(secret);
  if (ch) return ch;
  const transport = makeTransport(
    channelId(secret),
    (ct, at) => contained('reading a message', () => receive(secret, ct, at)),
    () => onReconnect(secret),
    (openRelays) => {
      logEvent('sync', openRelays > 0 ? 'connected' : 'offline', {
        ch: chTag(secret),
        relays: openRelays,
      });
      markConnected(secret, openRelays > 0);
    },
    (delivered) => {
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
    authorSeed(secret, deviceSalt)
  );
  // Stryker disable next-line StringLiteral: equivalent mutant, lastSent exists only to be compared against a serialized list payload, which can never equal the sentinel
  ch = { transport, lastSent: '', timer: null, lastHelloAt: 0, asked: '' };
  channels.set(secret, ch);
  transport.start();
  return ch;
}

/** Handle one decrypted peer message: a hello (→ re-publish our state) or a
 *  state copy (→ merge it). `at` is when the peer published it — for a slot
 *  replayed from the drop box that can be days ago, and that is what "last
 *  heard from the other phone" must say. */
function receive(secret: string, ct: string, at?: number): void {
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
      answerTime(secret, (obj as { ask?: unknown }).ask);
      forcePublish(secret);
      forcePublishKitsOn(secret);
      if (needsTime()) sendHello(secret);
      return;
    }
    if (sync === 'time') {
      const { ask, at: theirTime } = obj as { ask?: unknown; at?: unknown };
      const ch = channels.get(secret);
      if (!ch || !ch.asked || ask !== ch.asked) return;
      ch.asked = '';
      if (typeof theirTime === 'number' && Number.isFinite(theirTime))
        useListsStore.getState().heardTime(theirTime);
      return;
    }
    if (sync === 'kits') {
      const sent = (obj as { kits?: unknown }).kits;
      const kits = receivedKits(sent);
      if (kits !== sent) logUnusable(secret, 'kits');
      if (kits) {
        useKitsStore.getState().mergeRemoteKits(kits);
        markReceived(secret, heardAt);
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
  ch.asked = newSecret();
  ch.transport.publish(seal(secret, hello(ch.asked)));
}

/** Tell a peer that asked what time it is here. */
function answerTime(secret: string, ask: unknown): void {
  if (typeof ask !== 'string' || ask === '' || ask.length > MAX_ASK_CHARS) return;
  const answer = JSON.stringify({ _sync: 'time', ask, at: Date.now() });
  channels.get(secret)?.transport.publish(seal(secret, answer));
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
  const list = useListsStore
    .getState()
    .lists.find((l) => sharedSecret(l) === secret);
  // Stryker disable next-line ConditionalExpression: equivalent mutant, a channel whose secret no list carries cannot exist — channels are created only by publish() from reconcile() with the secret-carrying list, and the same reconcile deletes the channel synchronously when it stops carrying it
  if (!list) return;
  // Cancel any pending debounced publish: it captured an OLDER snapshot, and
  // letting it fire after this one would re-send stale state.
  // Stryker disable next-line ConditionalExpression: equivalent mutant, clearTimeout(null) is a no-op and the `= null` is idempotent, so the guard changes nothing
  if (ch.timer) {
    clearTimeout(ch.timer);
    ch.timer = null;
  }
  const payload = JSON.stringify(listToSend(list));
  ch.lastSent = payload;
  sendBoth(ch, seal(secret, payload), 'list');
  markSent(secret, Date.now());
}

/** Publish the full kit collection immediately on ONE channel — used to answer
 *  a peer's hello (its kit copy may be empty/stale even if ours is unchanged). */
function forcePublishKitsOn(secret: string): void {
  const ch = channels.get(secret);
  if (!ch) return;
  sendBoth(ch, seal(secret, kitsPayload()), 'kits');
  markSent(secret, Date.now());
}

/** Broadcast the current kit collection on every open channel, now. */
function publishKitsNow(): void {
  const payload = kitsPayload();
  lastKitsPayload = payload;
  for (const [secret, ch] of channels) {
    contained('sending kits', () => {
      sendBoth(ch, seal(secret, payload), 'kits');
      markSent(secret, Date.now());
    });
  }
}

/** Debounced kit broadcast — called when the local kit collection changes.
 *  Skips a no-op (same serialized collection as last sent). */
function scheduleKitsPublish(): void {
  if (kitsPayload() === lastKitsPayload) return;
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
    contained('sending kits', publishKitsNow);
  }, 700);
}

function publish(secret: string, list: GroceryList): void {
  const ch = ensureChannel(secret, list.id);
  const payload = JSON.stringify(listToSend(list));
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

function reconcile(lists: GroceryList[]): void {
  const live = new Set<string>();
  for (const l of lists) {
    const secret = sharedSecret(l);
    if (!secret) continue;
    live.add(secret);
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
      contained('closing a channel', () => ch.transport.close());
      dropStatus(secret);
    }
  }
}

/** Start once after the store has hydrated (App.tsx). Idempotent. */
export function startSyncEngine(): void {
  if (unsub) return;
  reconcile(useListsStore.getState().lists);
  unsub = useListsStore.subscribe((state) => reconcile(state.lists));
  // Kit edits broadcast on every open channel (debounced). The initial push to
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
  if (channels.size > 0) contained('sending kits', publishKitsNow);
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
  // Stryker disable next-line StringLiteral: equivalent mutant, the sentinel is only ever compared against a serialized kits payload, which can never equal it
  lastKitsPayload = '';
  for (const ch of channels.values()) {
    // Braced on purpose — see scheduleKitsPublish above.
    // Stryker disable next-line ConditionalExpression: equivalent mutant, clearTimeout(null) is a no-op, so the guard cannot change behaviour
    if (ch.timer) {
      clearTimeout(ch.timer);
    }
    contained('closing a channel', () => ch.transport.close());
  }
  channels.clear();
}
