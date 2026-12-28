/**
 * Households of old and new phones, for tests. NOT a test file.
 *
 * Every phone runs the real code: its own stores, sync engine and database
 * (SQLite in memory). An old phone runs what shipped in 1.0.15
 * (qa/compat/phone-1.0.15), this version is the other kind, and an old phone
 * can update in the middle, on the database it has, and go back again. Between
 * them is a drop box that keeps each phone's latest copy, sends live copies on,
 * delivers late and out of order, loses some live ones, and hears nothing from a
 * phone that is offline. What goes over the wire is sealed and opened as in real
 * life.
 *
 * Now and then an app is killed: what it saved is there, what it still had to
 * send isn't sent. People also undo, bring back an exported file, and leave lists.
 *
 * What is counted:
 *   lost       a kit that is gone from somewhere, though nobody took it away there
 *   changed    a kit that isn't as people last left it: see kitLedger.ts
 *   crossed    a kit that this version sent to a list it was never on
 *   justYou    a kit that is one person's own, sent to anyone at all, or what was
 *              in a kit that has been taken off the list
 *   cameBack   a kit that is there again after it was deleted or moved away, though
 *              nobody else had changed it. Only counted among new phones: an old
 *              one can bring a kit back from another of its lists.
 *   disagree   phones on one list that show different things when all is quiet
 * An old phone keeps one pile of kits for all its lists. It passes every kit on to
 * all of them (`passedOn`), and a deletion too. People on the other list then lose
 * the kit. A phone of this version can't prevent that, unless it is on both lists
 * and does the deleting: then it does count as lost. The rest is counted apart, as
 * `lostToOld`. So are notes that somebody cleared on an old phone and that are
 * there again (`noteBack`), and changes that stay behind in a kit that an old phone
 * deleted without saying what it goes on as (`leftBehind`). A kit that shows twice
 * after two people changed it at once (`twice`) has lost nothing: what one of the
 * two lacks has to be in the other. When somebody leaves a list, a kit that is on
 * another list of theirs too is one kit from then on, and goes when it is deleted
 * there (`followed`). All of these are in ARCHITECTURE.md.
 */

import type { GroceryList } from '../data/list';
import { kitKey, type Kit } from '../data/kit';
import { rng } from './simHarness';
import { makeFakeSqlite, type FakeSqlite } from '../store/fakeSqlite';
import { makeLedger, sameContents, type Ledger } from './kitLedger';

type Lists = typeof import('../store/lists').useListsStore;
type Kits = typeof import('../store/kits').useKitsStore;
type Engine = typeof import('./index');
type Clock = typeof import('./clock');
type Crypto = typeof import('./crypto');

interface App {
  old: boolean;
  lists: Lists;
  kits: Kits;
  engine: Engine;
  clock: Clock;
  adds?: typeof import('../store/kitAdds');
  /** Forget what the app keeps in memory only while it is open. */
  forget: () => void;
  /** The statements that made this version's tables, to repeat on a new disk. */
  setup: string[];
  /** The database this app is running on now. */
  disk: FakeSqlite | null;
}

interface Post {
  channel: string;
  from: string;
  slot: string;
  ct: string;
  at: number;
}

interface Subscription {
  phone: Phone;
  author: string;
  channel: string;
  onMessage: (ct: string, at?: number, from?: string) => void;
  onReconnect: () => void;
  onStatus: (n: number) => void;
  onCaughtUp?: () => void;
}

interface Phone {
  name: string;
  slot: number;
  app: App;
  disk: FakeSqlite;
  skew: number;
  online: boolean;
  subs: Map<string, Subscription>;
  inbox: (() => void)[];
  /** Every list it was on while it was old. */
  piled: Set<string>;
  /** What the Undo that is on screen would do. */
  undo: (() => void) | null;
  /** The kits in a file it exported once. */
  file: Kit[];
  /** It is back on 1.0.15: the live kits this version had here (`left`: its list was
   *  deleted, so it needn't be there twice), the ids of all of them, and the names and
   *  items that 1.0.15 had already or that were in the deleted ones, with their
   *  dates. `undone`: as below, and 1.0.15 doesn't send that. */
  kept: { live: { mark: string; spot: string; place?: string; left: boolean }[]; kits: Kit[]; ids: Set<string>; dates: Map<string, number>; undone: Set<string> } | null;
  /** `mark` + `secret` of kits it brought back by Undo. */
  undone: Set<string>;
}

export interface Options {
  seed: number;
  /** Which phones there are at the start, and whether old ones may update.
   *  `new`: every phone updates at once, before anything else happens.
   *  `back`: as `updating`, and people put 1.0.15 back and update again. */
  mix: 'new' | 'mixed' | 'updating' | 'back';
  steps?: number;
}

export interface Outcome {
  lost: string[];
  changed: string[];
  crossed: string[];
  justYou: string[];
  cameBack: string[];
  disagree: string[];
  passedOn: number;
  /** Places where people lost a kit because an old phone took a deletion there. */
  lostToOld: number;
  noteBack: number;
  /** Times a kit somebody kept went with the same kit on another list of theirs. */
  followed: number;
  /** Times a change to a kit stayed behind under its earlier id. */
  leftBehind: number;
  /** Times a kit shows twice on a list, as two kits (known limits). */
  twice: number;
  /** Names, items, amounts and notes compared with what people last did. */
  fieldsChecked: number;
  /** Kits that are just somebody's own, looked for at the end. */
  mineChecked: number;
  killed: number;
  undone: number;
  imported: number;
  /** Kits looked at when counting, so that 0 lost says something. */
  kitsChecked: number;
  deletionsChecked: number;
  /** Lists that at least two phones were on at the end, so were compared. */
  compared: number;
  updates: number;
  wentBack: number;
  messages: number;
  /** Still talking after everyone stopped touching their phones. */
  restless: boolean;
}

// ---------------------------------------------------------------------------
// One clock, one timer queue, one app per phone and version
// ---------------------------------------------------------------------------

const START = 1_750_000_000_000;
let now = START;
let active: Phone | null = null;
interface Timer {
  id: number;
  at: number;
  phone: Phone | null;
  fn: () => void;
}
let timers: Timer[] = [];
let nextTimer = 1;

/** The disk of whichever app asks. Set while its code runs. */
let opening: App | null = null;

export const fakeExpoSqlite = {
  openDatabaseAsync: async () => {
    const app = opening!;
    const on = () => app.disk!.db;
    return {
      execAsync: (sql: string) => {
        if (/CREATE TABLE|ALTER TABLE/.test(sql)) app.setup.push(sql);
        return on().execAsync(sql);
      },
      getAllAsync: (sql: string, params?: unknown[]) => on().getAllAsync(sql, params),
      getFirstAsync: (sql: string, params?: unknown[]) => on().getFirstAsync(sql, params),
      runAsync: (sql: string, params?: unknown[]) => on().runAsync(sql, params),
    };
  },
};

/** Replace the clock and the timers. Returns how to put them back. */
export function installSimTime(): () => void {
  const real = { now: Date.now, random: Math.random, set: globalThis.setTimeout, clear: globalThis.clearTimeout };
  Date.now = () => now + (active?.skew ?? 0);
  globalThis.setTimeout = ((fn: () => void, ms = 0) => {
    const id = nextTimer++;
    timers.push({ id, at: now + ms, phone: active, fn });
    return id;
  }) as unknown as typeof setTimeout;
  globalThis.clearTimeout = ((id: number) => {
    timers = timers.filter((t) => t.id !== id);
  }) as unknown as typeof clearTimeout;
  return () => {
    Date.now = real.now;
    Math.random = real.random;
    globalThis.setTimeout = real.set;
    globalThis.clearTimeout = real.clear;
  };
}

/** Let promises that wait on nothing but each other finish. */
const settled = () => new Promise<void>((r) => setImmediate(r));

function as<T>(phone: Phone, work: () => T): T {
  const before = active;
  active = phone;
  try {
    return work();
  } finally {
    active = before;
  }
}

function pass(ms: number): void {
  const until = now + ms;
  for (;;) {
    const due = timers.filter((t) => t.at <= until).sort((a, b) => a.at - b.at || a.id - b.id)[0];
    if (!due) break;
    timers = timers.filter((t) => t !== due);
    now = Math.max(now, due.at);
    if (due.phone) as(due.phone, due.fn);
    else due.fn();
  }
  now = until;
}

function fresh<T>(store: { getInitialState: () => T; setState: (state: T, replace: true) => void }): void {
  store.setState(store.getInitialState(), true);
}

const apps = new Map<string, App>();
let crypto: Crypto;

/** Each phone's code is loaded once per version and reused between households:
 *  loading it for each of thousands of them takes minutes. */
function appFor(slot: number, old: boolean): App {
  const key = `${slot}${old ? 'old' : 'new'}`;
  const known = apps.get(key);
  if (known) return known;
  let app!: App;
  jest.isolateModules(() => {
    const [status, phones, adds] = old
      ? []
      : [require('./status'), require('./phones'), require('../store/kitAdds')];
    app = old
      ? {
          old,
          lists: require('../../qa/compat/phone-1.0.15/store/lists').useListsStore,
          kits: require('../../qa/compat/phone-1.0.15/store/kits').useKitsStore,
          engine: require('../../qa/compat/phone-1.0.15/sync/index'),
          clock: require('../../qa/compat/phone-1.0.15/sync/clock'),
          forget: () => fresh(require('../../qa/compat/phone-1.0.15/sync/status').useSyncStatusStore),
          setup: [],
          disk: null,
        }
      : {
          old,
          lists: require('../store/lists').useListsStore,
          kits: require('../store/kits').useKitsStore,
          engine: require('./index'),
          clock: require('./clock'),
          adds: require('../store/kitAdds'),
          forget: () => {
            fresh(status.useSyncStatusStore);
            fresh(phones.usePhonesStore);
            fresh(adds.useKitAddsStore);
          },
          setup: [],
          disk: null,
        };
    require('tweetnacl').setPRNG((bytes: Uint8Array, n: number) => {
      for (let i = 0; i < n; i++) bytes[i] = Math.floor(Math.random() * 256);
    });
    crypto ??= require('./crypto');
  });
  apps.set(key, app);
  return app;
}

// ---------------------------------------------------------------------------
// A household
// ---------------------------------------------------------------------------

const live = <T extends { deletedAt?: number }>(rows: T[]): T[] => rows.filter((r) => r.deletedAt == null);
/** A kit's first item says which kit it is, whatever ids and names it gets. */
const markOf = (kit: Kit): string | undefined => kit.items.find((it) => it.name.startsWith('#'))?.name;

const kitText = (k: Kit): string =>
  JSON.stringify([
    k.id,
    k.name,
    live(k.items)
      .map((it) => [it.id, it.name, it.quantity, it.note ?? ''].join('|'))
      .sort(),
  ]);
const listText = (l: GroceryList): string =>
  JSON.stringify([
    l.name,
    live(l.items)
      .map((it) => [it.name.trim().toLowerCase(), it.quantity, it.checked, it.note ?? ''].join('|'))
      .sort(),
  ]);

export async function runHousehold({ seed, mix, steps = 45 }: Options): Promise<Outcome> {
  const rand = rng(seed);
  const pick = <T>(xs: T[]): T | undefined => xs[Math.floor(rand() * xs.length)];
  const chance = (p: number) => rand() < p;

  const out: Outcome = {
    lost: [], changed: [], crossed: [], justYou: [], cameBack: [], disagree: [], passedOn: 0, lostToOld: 0, noteBack: 0, followed: 0, leftBehind: 0, twice: 0, fieldsChecked: 0, mineChecked: 0, killed: 0, undone: 0, imported: 0, kitsChecked: 0, deletionsChecked: 0, compared: 0, updates: 0, wentBack: 0, messages: 0, restless: false,
  };
  // Ids and keys too, so that a household can be run again exactly.
  Math.random = rng(seed + 1_000_000);
  now = START + seed * 1000;
  timers = [];
  let marks = 0;
  let values = 0;
  let ledger: Ledger = makeLedger();

  const box = new Map<string, Post>();
  const secrets: string[] = [];
  const channelName = new Map<string, string>();
  /** mark → the lists it may be on. Lists are named by their secret. */
  const allowed = new Map<string, Set<string>>();
  /** `mark` + `secret` where someone took the kit away, and who. */
  const removed = new Set<string>();
  /** The same, also where someone put it back since: an old phone may have taken
   *  the deletion along to its other lists in between. */
  const everRemoved = new Set<string>();
  /** The same, only where a person did it. */
  const deletedByHand = new Set<string>();
  /** The same by the kit's id, as [secret, id, mark, who]. */
  let deletions: [string, string, string, Phone][] = [];
  /** Those of them that others have been sent. */
  const told = new Set<(typeof deletions)[number]>();
  /** `mark` + whose, for a kit that stayed when its list was deleted. When it is on
   *  another list of theirs by the time the app looks, it stays only there. */
  const leftWith = new Set<string>();
  /** The same, for all that the app hadn't put in order. Whether those are there is
   *  checked, and not what became of each. */
  const loose = new Set<string>();
  /** `mark` + `secret` of a copy that has to survive a deletion elsewhere. */
  const spared = new Set<string>();
  /** `mark` + `secret` where only an old phone put a kit that its owner, back on
   *  1.0.15, had on another list or as their own. Nobody wants it there. */
  const strayed = new Set<string>();
  const changedBy = new Map<string, Set<Phone>>();
  /** `mark` + `secret` of every kit that left a phone for a list. */
  const sent = new Set<string>();
  /** Lists that one old phone was on: it makes one pile of them. */
  let linked: Set<string>[] = [];

  const phones: Phone[] = [];
  const count = mix === 'new' ? 2 + Math.floor(rand() * 2) : 2 + Math.floor(rand() * 3);

  const listsOf = (p: Phone) => p.app.lists.getState().lists;
  const secretsOf = (p: Phone) =>
    listsOf(p).flatMap((l) => (l.shareIdentity ? [l.shareIdentity.secret] : []));
  const keyOf = (p: Phone, k: Kit) => (p.app.old ? k.id : kitKey(k));
  /** A place of its own for each person's just-you kits. */
  const alone = (p: Phone) => `${p.name} alone`;
  const secretOf = (p: Phone, k: Kit) =>
    listsOf(p).find((l) => k.place !== undefined && l.id === k.place)?.shareIdentity?.secret;
  const together = (secret: string): Set<string> => {
    const all = new Set([secret]);
    for (let grew = true; grew; ) {
      grew = false;
      for (const group of linked) {
        if ([...group].some((s) => all.has(s)) && [...group].some((s) => !all.has(s))) {
          group.forEach((s) => all.add(s));
          grew = true;
        }
      }
    }
    return all;
  };
  /** Where a kit is: one place, or on an old phone every list it is on. */
  const spotsOf = (p: Phone, k: Kit): string[] => {
    const where = p.app.old ? secretsOf(p) : [secretOf(p, k)].filter((s) => s !== undefined);
    return where.length > 0 ? where : [alone(p)];
  };
  const kitsOf = (p: Phone) => live(p.app.kits.getState().kits);
  /** A kit has just been put in these places, as it is. */
  const putAt = (kit: Kit, where: string[]) => {
    const mark = markOf(kit);
    if (!mark) return;
    for (const spot of where) {
      allow(mark, spot);
      removed.delete(`${mark} ${spot}`);
      strayed.delete(`${mark} ${spot}`);
      leftWith.delete(`${mark} ${spot}`);
      if (spot.endsWith(' alone')) ledger.startAgain(mark, spot, kit.id);
      ledger.put(mark, kit, spot);
    }
  };
  /** A kit whose list was deleted here is just theirs from now on. */
  const stays = (p: Phone, mark: string) => {
    allow(mark, alone(p));
    removed.delete(`${mark} ${alone(p)}`);
    leftWith.add(`${mark} ${alone(p)}`);
    loose.add(`${mark} ${alone(p)}`);
  };
  /** Somebody changes a kit: note what is different afterwards. */
  const change = (p: Phone, key: string, work: () => void) => {
    const before = p.app.kits.getState().getKit(key);
    const mark = before && markOf(before);
    work();
    const after = p.app.kits.getState().getKit(key);
    if (before && after && mark) ledger.change(mark, before, after, spotsOf(p, after), p.name, p.app.old);
  };
  const allow = (mark: string, secret: string) => {
    if (!allowed.has(mark)) allowed.set(mark, new Set());
    allowed.get(mark)!.add(secret);
  };
  /** An old phone's pile goes to every list it is on. */
  const oldPile = (p: Phone) => {
    if (!p.app.old) return;
    const mine = secretsOf(p);
    mine.forEach((s) => p.piled.add(s));
    if (!linked.includes(p.piled)) linked.push(p.piled);
    for (const k of p.app.kits.getState().kits) {
      const mark = markOf(k);
      if (!mark) continue;
      for (const s of mine) {
        if (k.deletedAt != null) {
          removed.add(`${mark} ${s}`);
          everRemoved.add(`${mark} ${s}`);
        }
        if (p.kept?.ids.has(k.id) && !allowed.get(mark)?.has(s)) strayed.add(`${mark} ${s}`);
        allow(mark, s);
        if (k.deletedAt == null) ledger.put(mark, k, s, p.name);
        else ledger.mayShow(mark, k, s);
      }
    }
  };

  // --- the drop box ---------------------------------------------------------

  function inspect(p: Phone, channel: string, ct: string): void {
    const secret = channelName.get(channel)!;
    const text = crypto.open(secret, ct);
    const message = text ? JSON.parse(text) : null;
    if (message?._sync !== 'kits') return;
    for (const kit of message.kits as Kit[]) {
      if (kit.deletedAt != null && !p.app.old) {
        if (kit.name || kit.items.length > 0) out.justYou.push(`${p.name} sent what was in ${kit.id}, which is deleted`);
        continue;
      }
      const mark = markOf(kit) ?? '?';
      if (kit.deletedAt == null) sent.add(`${mark} ${secret}`);
      if (p.app.old) continue;
      const say = `${p.name} sent ${mark} to list ${secrets.indexOf(secret)}`;
      if ('place' in kit) out.crossed.push(`${say} with its place`);
      const lists = allowed.get(mark);
      // What goes out last from a list that was deleted here isn't here any more.
      const left = !secretsOf(p).includes(secret);
      const isHere = left || p.app.kits.getState().kits.some((k) => k.id === kit.id && secretOf(p, k) === secret);
      if (!lists || !isHere) out.justYou.push(say);
      else if (!lists.has(secret)) {
        if ([...together(secret)].some((s) => lists.has(s))) out.passedOn++;
        else out.crossed.push(say);
      }
    }
  }

  function send(sub: Subscription, ct: string, slot: string | null): void {
    const { phone, channel, author } = sub;
    if (!phone.online || phone.subs.get(channel) !== sub) return;
    out.messages++;
    inspect(phone, channel, ct);
    if (slot === 'kits') {
      ledger.wentOut(phone.name, channelName.get(channel)!);
      deletions.filter(([s, , , by]) => s === channelName.get(channel) && by === phone).forEach((d) => told.add(d));
    }
    const post: Post = { channel, from: author, slot: slot ?? '', ct, at: now };
    if (slot) box.set(`${channel}|${author}|${slot}`, post);
    for (const other of phones) {
      if (other === phone || !other.online) continue;
      if (!slot && chance(0.15)) continue; // a live copy got lost
      deliver(other, post);
    }
  }

  function deliver(to: Phone, post: Post, then?: () => void): void {
    const sub = to.subs.get(post.channel);
    if (!sub) return;
    to.inbox.push(() => {
      if (to.subs.get(post.channel) === sub) sub.onMessage(post.ct, post.at, post.from);
      then?.();
    });
  }

  function connect(sub: Subscription): void {
    as(sub.phone, () => {
      sub.onStatus(1);
      sub.onReconnect();
    });
    const kept = [...box.values()].filter((post) => post.channel === sub.channel && post.from !== sub.author);
    let unread = kept.length;
    const caughtUp = () => sub.phone.subs.get(sub.channel) === sub && sub.onCaughtUp?.();
    const read = () => --unread === 0 && caughtUp();
    for (const post of kept) deliver(sub.phone, post, read);
    if (kept.length === 0) sub.phone.inbox.push(caughtUp);
  }

  function read(p: Phone): void {
    if (p.inbox.length === 0) return;
    const at = chance(0.25) ? Math.floor(rand() * p.inbox.length) : 0;
    const [message] = p.inbox.splice(at, 1);
    as(p, message);
  }

  // --- a phone's app --------------------------------------------------------

  async function open(p: Phone): Promise<void> {
    const { app } = p;
    app.disk = p.disk;
    for (const sql of app.setup) {
      try {
        p.disk.exec(sql);
      } catch {
        // The column is there from the last time.
      }
    }
    active = p;
    opening = app;
    app.clock._resetForTest();
    fresh(app.lists);
    fresh(app.kits);
    app.forget();
    await Promise.all([app.lists.getState().hydrate(), app.kits.getState().hydrate()]);
    await app.adds?.loadKitAdds();
    p.subs.clear();
    p.inbox = [];
    app.engine.__setTransportFactory((channel, onMessage, onReconnect, onStatus, _result, keySeed, onCaughtUp) => {
      const sub: Subscription = {
        phone: p, channel, author: Buffer.from(keySeed!).toString('hex'), onMessage, onReconnect, onStatus, onCaughtUp,
      };
      return {
        start: () => {
          p.subs.set(channel, sub);
          if (p.online) timers.push({ id: nextTimer++, at: now + 20, phone: null, fn: () => p.subs.get(channel) === sub && p.online && connect(sub) });
        },
        publish: (ct) => send(sub, ct, null),
        publishStored: (ct: string, slot: string, onAccepted?: () => void) => {
          send(sub, ct, slot);
          if (!onAccepted || !p.online) return;
          timers.push({ id: nextTimer++, at: now + 30, phone: p, fn: () => p.online && p.subs.get(channel) === sub && onAccepted() });
        },
        close: () => {
          if (p.subs.get(channel) === sub) p.subs.delete(channel);
        },
      };
    });
    app.engine.startSyncEngine();
    await settled();
    active = null;
    oldPile(p);
  }

  async function close(p: Phone, kill = false): Promise<void> {
    active = p;
    p.undo = null;
    if (kill) out.killed++;
    else {
      p.app.engine.flushSyncEngine();
      await Promise.all([p.app.lists.getState().flushPending(), p.app.kits.getState().flushPending()]);
    }
    p.app.engine.stopSyncEngine();
    await settled();
    active = null;
    timers = timers.filter((t) => t.phone !== p);
  }

  const placesOf = (p: Phone): Map<string, Set<string>> => {
    const found = new Map<string, Set<string>>();
    for (const k of live(p.app.kits.getState().kits)) {
      const mark = markOf(k);
      if (!mark) continue;
      const where = p.app.old ? secretsOf(p) : [secretOf(p, k) ?? ''];
      if (!found.has(mark)) found.set(mark, new Set());
      (where.length > 0 ? where : ['']).forEach((s) => found.get(mark)!.add(s));
    }
    return found;
  };

  /** Somebody deleted this kit on this very list. */
  const deletedOn = (mark: string, spot: string) => deletedByHand.has(`${mark} ${spot}`);

  /** The name and the items of a kit, and when each was last changed. */
  const datesOf = (kit: Kit): [string, number][] => [
    ['name', kit.nameUpdatedAt ?? kit.createdAt],
    ...kit.items.map((it): [string, number] => [`item ${it.id}`, Math.max(it.updatedAt, it.deletedAt ?? 0)]),
  ];
  /** Only what shows, and how it shows, in the same order. */
  const shownIn = (kit: Kit) => datesOf({ ...kit, items: kit.items.filter((it) => it.deletedAt == null) });
  const textsOf = (kit: Kit) => [
    `name ${kit.name}`,
    ...kit.items.filter((it) => it.deletedAt == null).map((it) => `item ${JSON.stringify([it.id, it.name, it.quantity ?? 1, it.note ?? ''])}`),
  ];

  /** Put 1.0.15 back, on the same data. */
  async function goBack(p: Phone): Promise<void> {
    await close(p);
    const { kits } = p.app.kits.getState();
    const spotted = (k: Kit) => ({ mark: markOf(k) ?? '', spot: spotsOf(p, k)[0], place: k.place, left: !!k.place && !secretOf(p, k) });
    const ids = new Set(kits.map((k) => k.id));
    p.kept = { live: live(kits).map(spotted), kits: live(kits), ids, dates: new Map(), undone: p.undone };
    p.undone = new Set();
    const { dates } = p.kept;
    const had = (k: Kit) => datesOf(k).forEach(([part, at]) => dates.set(`${k.id} ${part}`, Math.max(at, dates.get(`${k.id} ${part}`) ?? 0)));
    kits.filter((k) => k.deletedAt != null).forEach(had);
    const pile = p.disk.rows('SELECT * FROM kits').map((row) => ({ ...row, items: JSON.parse(String(row.items)) }) as unknown as Kit);
    for (const k of pile) {
      ids.add(k.id);
      had(k);
    }
    p.app = appFor(p.slot, true);
    await open(p);
    ledger.staysBehind(p.name);
    out.wentBack++;
  }

  /** Update again: what this version had here before is here, whatever older ones
   *  did in between, unless somebody deleted it on that list. */
  async function updateAgain(p: Phone, kept: NonNullable<Phone['kept']>): Promise<void> {
    await close(p);
    const before = kitsOf(p);
    const pile = p.app.kits.getState().kits;
    const lists = secretsOf(p);
    const placed = p.disk.rows('SELECT place, id FROM placed_kits WHERE deletedAt IS NULL');
    p.app = appFor(p.slot, false);
    p.kept = null;
    await open(p);
    out.updates++;
    const after = placesOf(p);
    const isAt = (mark: string, spot: string) => after.get(mark)?.has(spot === alone(p) ? '' : spot);
    const wasAt = (mark: string, spot: string) => kept.live.some((k) => k.mark === mark && k.spot === spot);
    for (const { mark, spot, place, left } of kept.live) {
      out.kitsChecked++;
      // On a list that was left on 1.0.15, it stays as just theirs or where it also is.
      const isLeft = left || (place !== undefined && !listsOf(p).some((l) => l.id === place));
      const here = isLeft ? after.has(mark) : isAt(mark, spot);
      if (here || deletedOn(mark, spot)) continue;
      // Another phone on 1.0.15 took a deletion along to the only list this one has.
      if (lists.length === 1 && lists[0] === spot && [...together(spot)].some((s) => everRemoved.has(`${mark} ${s}`))) out.lostToOld++;
      else out.lost.push(`${p.name} lost ${mark} by going back`);
    }
    // Made or received in between: as on any update day.
    for (const kit of before.filter((k) => !kept.ids.has(k.id))) {
      for (const spot of lists.length > 0 ? lists : [alone(p)]) {
        out.kitsChecked++;
        if (!isAt(markOf(kit) ?? '', spot)) out.lost.push(`${p.name} lost ${markOf(kit)} on update day`);
      }
    }
    // Whatever came into a kit there, from anyone, is still here in one of its places
    // (or what somebody made of it later), also when this version had deleted the kit.
    // Only what it had deleted together with the kit stays gone.
    const latest = new Map<string, number>();
    const shown = new Set(kitsOf(p).flatMap((k) => textsOf(k).map((text) => `${markOf(k)} ${text}`)));
    for (const k of kitsOf(p)) {
      for (const [part, at] of datesOf(k)) latest.set(`${markOf(k)} ${part}`, Math.max(at, latest.get(`${markOf(k)} ${part}`) ?? 0));
    }
    for (const kit of before) {
      const texts = textsOf(kit);
      for (const [i, [part, at]] of shownIn(kit).entries()) {
        // The same name or amount given again changes nothing.
        if (at <= (kept.dates.get(`${kit.id} ${part}`) ?? 0) || shown.has(`${markOf(kit)} ${texts[i]}`)) continue;
        out.kitsChecked++;
        if ((latest.get(`${markOf(kit)} ${part}`) ?? 0) < at) out.lost.push(`${p.name} lost ${part} from ${markOf(kit)} by updating again`);
      }
    }
    // And what the kits held before going back, where they still are.
    for (const kit of kept.kits) {
      const now = kitsOf(p).find((k) => k.id === kit.id && k.place === kit.place);
      const dates = new Map(now && datesOf(now));
      for (const [part, at] of now ? datesOf(kit) : []) {
        out.kitsChecked++;
        if ((dates.get(part) ?? 0) < at) out.lost.push(`${p.name} lost ${part} from ${markOf(kit)}, which it had before going back`);
      }
    }
    for (const kit of pile) {
      const copies = placed.filter((row) => row.id === kit.id);
      for (const list of listsOf(p).filter((l) => l.shareIdentity)) {
        // One that is new here goes to every list. One that went on under a new id
        // there stays as it was: the change is in its other copies.
        const hasCopy = !kept.ids.has(kit.id) || copies.some((row) => row.place === list.id);
        ledger.replaced(p.name, list.shareIdentity!.secret, kit.id, hasCopy);
      }
    }
    for (const kit of kitsOf(p)) {
      const mark = markOf(kit) ?? '';
      const [spot] = spotsOf(p, kit);
      if (spot !== alone(p) && !allowed.get(mark)?.has(spot) && !wasAt(mark, spot) && !before.some((k) => markOf(k) === mark)) out.crossed.push(`${p.name} put ${mark} somewhere new by going back`);
      // As on any update day: a deletion that is still on its way stands.
      if (removed.has(`${mark} ${spot}`) && spot !== alone(p)) ledger.put(mark, kit, spot);
      else putAt(kit, [spot]);
    }
  }

  async function update(p: Phone): Promise<void> {
    if (p.kept) return updateAgain(p, p.kept);
    await close(p);
    const before = placesOf(p);
    const kitsBefore = kitsOf(p);
    p.app = appFor(p.slot, false);
    await open(p);
    out.updates++;
    const after = placesOf(p);
    for (const [mark, where] of before) {
      for (const secret of where) {
        out.kitsChecked++;
        if (!after.get(mark)?.has(secret)) out.lost.push(`${p.name} lost ${mark} on update day`);
      }
    }
    for (const [mark, where] of after) {
      for (const secret of where) {
        if (!before.get(mark)?.has(secret)) out.crossed.push(`${p.name} put ${mark} somewhere new on update day`);
      }
    }
    for (const kit of kitsBefore) {
      const copies = kitsOf(p).filter((k) => k.id === kit.id);
      if (copies.some((k) => !sameContents(kit, k))) out.changed.push(`${p.name} changed ${markOf(kit)} on update day`);
      // Not put there by anyone: a deletion that is still on its way stands.
      for (const k of copies) {
        for (const spot of spotsOf(p, k)) {
          if (spot === alone(p)) putAt(k, [spot]);
          else ledger.put(markOf(k) ?? '', k, spot);
        }
      }
    }
  }

  // --- what people do -------------------------------------------------------

  const NAMES = ['Milk', 'Eggs', 'Flour', 'Salsa', 'Rice'];
  const NOTES = ['500 g', 'the big one', 'for Ana', ''];
  /** Mostly something nobody has written before, so that it can be told apart. */
  const aNote = () => (chance(0.3) ? '' : `note ${values++}`);
  const anAmount = () => 1 + (values++ % 98);

  function newKit(p: Phone): void {
    const { kits } = p.app;
    const key = kits.getState().createKit(`Kit ${marks}`);
    const mark = `#${marks++}`;
    kits.getState().addKitItem(key, mark, 'en', 'Other');
    kits.getState().addKitItem(key, pick(NAMES)!, 'en', 'Pantry');
    if (p.app.old) oldPile(p);
    else putAt(kits.getState().getKit(key)!, spotsOf(p, kits.getState().getKit(key)!));
  }

  /** `kit` is about to be taken away from here. Returns what to call afterwards. */
  function taken(p: Phone, kit: Kit, where: string[]): () => void {
    const mark = markOf(kit) ?? '';
    const twins = p.app.old ? [] : kitsOf(p).filter((k) => k.id === kit.id && k !== kit);
    for (const secret of secrets.includes(where[0]) ? secrets : []) {
      spared.delete(`${mark} ${secret}`);
      if (twins.some((k) => secretOf(p, k) === secret)) spared.add(`${mark} ${secret}`);
    }
    for (const secret of where) {
      removed.add(`${mark} ${secret}`);
      everRemoved.add(`${mark} ${secret}`);
      deletedByHand.add(`${mark} ${secret}`);
      deletions.push([secret, kit.id, mark, p]);
      ledger.takenAway(secret, kit.id, p.name);
    }
    return () => {
      // One that stayed when its list was deleted, and that is on another list too,
      // isn't shown twice. So this was that one as well.
      const mine = `${mark} ${alone(p)}`;
      if (leftWith.has(mine) && !kitsOf(p).some((k) => markOf(k) === mark && spotsOf(p, k)[0] === alone(p))) removed.add(mine);
      // Copies elsewhere may go on under a new id.
      for (const twin of twins) {
        const now = p.app.kits.getState().kits.find((k) => k.place === twin.place && k.id === twin.id);
        if (now?.deletedAt == null) continue;
        const next = kitsOf(p).filter((k) => k.place === twin.place && markOf(k) === mark && sameContents(k, twin));
        if (next.length === 0) out.lost.push(`${p.name} deleted ${mark}, and its copy elsewhere is gone or changed`);
        next.filter((k) => k.id === now.nowId).forEach((k) => ledger.goesOnAs(spotsOf(p, k)[0], twin.id, k.id));
      }
    };
  }

  function undoDeletion(p: Phone, kit: Kit, where: string[]): void {
    const mark = markOf(kit) ?? '';
    const K = p.app.kits.getState();
    if (!K.restoreKit(keyOf(p, kit))) return;
    const back = p.app.kits.getState().getKit(keyOf(p, kit));
    if (!back || back.deletedAt != null) out.lost.push(`${p.name} undid deleting ${mark}, and it isn't back`);
    deletions = deletions.filter(([, id, , by]) => id !== kit.id || by !== p);
    // They may have left the list in between: then it is back as just theirs.
    const spots = back ? spotsOf(p, back) : where;
    if (back && !where.includes(spots[0])) stays(p, mark);
    for (const secret of where.filter((s) => spots.includes(s))) {
      ledger.putBack(secret, kit.id, p.name);
      p.undone.add(`${mark} ${secret}`);
      // Unless somebody else deleted it as well.
      if (!deletions.some(([s, , its]) => s === secret && its === mark)) removed.delete(`${mark} ${secret}`);
    }
  }

  function touchKit(p: Phone): void {
    const K = p.app.kits.getState();
    const kit = pick(live(K.kits));
    if (!kit) return newKit(p);
    const key = keyOf(p, kit);
    const mark = markOf(kit);
    const item = pick(live(kit.items).filter((it) => !it.name.startsWith('#')));
    const here = spotsOf(p, kit);
    const what = rand();
    if (mark) changedBy.set(mark, (changedBy.get(mark) ?? new Set()).add(p));
    if (what < 0.15) change(p, key, () => K.addKitItem(key, pick(NAMES)!, 'en', 'Pantry'));
    else if (what < 0.28 && item) change(p, key, () => K.setKitItemQuantity(key, item.id, anAmount()));
    else if (what < 0.36) change(p, key, () => K.renameKit(key, `Kit ${values++}`));
    else if (what < 0.4 && item) change(p, key, () => K.setKitItemName(key, item.id, `${pick(NAMES)} ${values++}`));
    else if (what < 0.48 && item) {
      change(p, key, () => K.deleteKitItem(key, item.id));
      p.undo = () => {
        // On 1.0.15 this dates the deletion of a kit later, if somebody deleted
        // the kit meanwhile, and their own Undo then does nothing.
        if (p.app.old && p.app.kits.getState().getKit(key)?.deletedAt != null) secretsOf(p).forEach((s) => removed.add(`${mark} ${s}`));
        change(p, key, () => p.app.kits.getState().restoreKitItems(key, [item]));
        const back = p.app.kits.getState().getKit(key)?.items.find((it) => it.id === item.id);
        if (back && back.deletedAt != null) out.lost.push(`${p.name} undid deleting an item of ${mark}, and it isn't back`);
      };
    } else if (what < 0.54) {
      const copy = K.duplicateKit(key);
      // A copy is a kit of its own, so it gets a mark of its own.
      if (copy) {
        const its = `#${marks++}`;
        const made = p.app.kits.getState().getKit(copy)!;
        if (!sameContents({ ...made, name: kit.name }, kit)) out.changed.push(`${p.name} copied ${mark}, and the copy is different`);
        p.app.kits.getState().setKitItemName(copy, made.items.find((it) => it.name.startsWith('#'))!.id, its);
        if (p.app.old) oldPile(p);
        else putAt(p.app.kits.getState().getKit(copy)!, spotsOf(p, made));
      }
    } else if (what < 0.64) {
      const after = taken(p, kit, here);
      K.deleteKit(key);
      after();
      if (!p.app.old) p.undo = () => undoDeletion(p, kit, here);
    } else if (!p.app.old && what < 0.78) moveIt(p, kit, here);
    else if (!p.app.old && item) change(p, key, () => K.setKitItemNote(key, item.id, aNote()));
  }

  function moveIt(p: Phone, kit: Kit, here: string[]): void {
    const K = p.app.kits.getState();
    const mark = markOf(kit);
    const lists = listsOf(p).filter((l) => l.shareIdentity);
    const to = pick([...lists.map((l) => l.id), '']) ?? '';
    const secret = lists.find((l) => l.id === to)?.shareIdentity?.secret ?? alone(p);
    // Putting a kit where it is already changes nothing.
    const after = secret === here[0] ? () => {} : taken(p, kit, here);
    const before = K.kits;
    const key = K.moveKit(keyOf(p, kit), to);
    const moved = key === null ? undefined : p.app.kits.getState().getKit(key);
    after();
    if (!moved || moved.deletedAt != null) out.lost.push(`${p.name} moved ${mark} and it was gone`);
    else if (!sameContents(moved, kit)) out.changed.push(`${p.name} moved ${mark} and it was different`);
    // The same kit was there already: then nothing new was put there.
    else if (!before.some((k) => k.deletedAt == null && markOf(k) === mark && spotsOf(p, k).includes(secret))) putAt(moved, [secret]);
    else ledger.put(mark ?? '', moved, secret);
  }

  /** Bring back the kits from a file, some of which may still be here. */
  function importFile(p: Phone): void {
    if (p.app.old) return;
    if (p.file.length === 0 || chance(0.3)) {
      p.file = kitsOf(p).map((k) => ({ ...k, items: live(k.items) }));
      return;
    }
    const before = new Set(kitsOf(p));
    p.app.kits.getState().importKits(p.file);
    out.imported++;
    const now = kitsOf(p);
    for (const kit of p.file) {
      const back = now.some((k) => sameContents({ ...k, name: '' }, { ...kit, name: '' }));
      if (!back) out.lost.push(`${p.name} imported ${markOf(kit)} and it isn't there`);
    }
    // Each is a new kit, so it gets a mark of its own.
    for (const kit of now.filter((k) => !before.has(k))) {
      const mark = kit.items.find((it) => it.name.startsWith('#'));
      if (mark) p.app.kits.getState().setKitItemName(keyOf(p, kit), mark.id, `#${marks++}`);
      const named = p.app.kits.getState().getKit(keyOf(p, kit))!;
      putAt(named, spotsOf(p, named));
    }
  }

  function touchList(p: Phone): void {
    const L = p.app.lists.getState();
    const list = pick(L.lists);
    if (!list) return;
    const item = pick(live(list.items));
    const what = rand();
    if (what < 0.3 || !item) L.addItem(list.id, pick(NAMES)!, 'en', 'Pantry');
    else if (what < 0.45) L.setChecked(list.id, item.id, !item.checked);
    else if (what < 0.57) L.setQuantity(list.id, item.id, 1 + Math.floor(rand() * 9));
    else if (what < 0.75) L.setNote(list.id, item.id, pick(NOTES)!);
    else if (what < 0.8) {
      L.deleteItem(list.id, item.id);
      if (chance(0.4)) p.app.lists.getState().restoreItems(list.id, [item]);
    } else if (what < 0.84) L.clearChecked(list.id);
    else {
      const kit = pick(live(p.app.kits.getState().kits));
      if (!kit) return;
      if (p.app.adds) {
        const done = p.app.adds.addKitToList(list.id, keyOf(p, kit));
        if (chance(0.3)) done.undo();
      } else L.addKitItems(list.id, live(kit.items).slice(0, 3));
    }
  }

  function share(p: Phone): void {
    const L = p.app.lists.getState();
    const known = secretsOf(p);
    const other = pick(secrets.filter((s) => !known.includes(s)));
    if (other && chance(0.7)) L.joinShared(other);
    else if (secrets.length < 3) {
      const secret = L.shareList(L.createList(`List ${secrets.length}`))!;
      secrets.push(secret);
      channelName.set(crypto.channelId(secret), secret);
    }
    oldPile(p);
  }

  function leave(p: Phone): void {
    const list = pick(listsOf(p).filter((l) => l.shareIdentity));
    if (!list) return;
    const { secret } = list.shareIdentity!;
    const before = placesOf(p);
    const kitsBefore = kitsOf(p);
    const deletedThere = p.app.kits.getState().kits.filter((k) => k.place === list.id && k.deletedAt != null);
    p.app.lists.getState().deleteList(list.id);
    const after = placesOf(p);
    if (p.app.old) {
      // What it did there may not have been sent yet, and won't be now. A phone
      // of this version still sends it.
      deletions = deletions.filter((d) => d[0] !== secret || d[3] !== p || told.has(d));
      ledger.leftUnsent(p.name, secret);
      // Whoever hadn't heard that a deletion was undone never will: 1.0.15 has sent
      // its own kits in place of that.
      for (const one of p.kept?.undone ?? []) {
        const [mark, there] = one.split(' ');
        const others = phones.filter((o) => o !== p && secretsOf(o).includes(secret));
        if (there === secret && others.some((o) => !placesOf(o).get(mark)?.has(secret))) removed.add(one);
      }
      // Nor does 1.0.15 send the kits it doesn't know, which this version had there.
      for (const { mark, spot } of p.kept?.live ?? []) {
        // A copy may have gone on there under a new id that nobody has heard of.
        if (spot === secret) spared.delete(`${mark} ${secret}`);
        const isKnown = phones.some((one) => one !== p && placesOf(one).get(mark)?.has(secret));
        if (spot === secret && !before.has(mark) && !isKnown) removed.add(`${mark} ${secret}`);
      }
    }
    before.forEach((where, mark) => {
      out.kitsChecked++;
      if (!after.has(mark)) out.lost.push(`${p.name} lost ${mark} by leaving a list`);
      // One that never went out from there leaves with its owner.
      if (p.app.old && where.has(secret) && !sent.has(`${mark} ${secret}`)) removed.add(`${mark} ${secret}`);
    });
    if (p.app.old) return;
    const others = phones.filter((o) => o !== p).flatMap((o) => o.app.kits.getState().kits.filter((k) => o.app.old || secretOf(o, k) === secret));
    for (const k of deletedThere) ledger.leftDeleted(p.name, secret, k.id, others.filter((o) => o.id === k.id));
    const theirs = kitsBefore.filter((k) => k.place === list.id);
    // Often they look at these kits next, and the app puts them in order then.
    // Otherwise it does so later, when some may have changed.
    // (With no list left it always waits for the next launch.)
    const looks = chance(0.7) && listsOf(p).length > 0;
    if (looks) p.app.kits.getState().moveKit('any other kit', '');
    for (const kit of theirs) {
      const mark = markOf(kit);
      const same = kitsOf(p).filter((k) => sameContents(k, kit));
      if (same.length === 0) out.changed.push(`${p.name} changed ${mark} by leaving a list`);
      // One that is on another of their lists too stays there only.
      if (!mark || same.some((k) => secretOf(p, k))) continue;
      if (looks) same.filter((k) => !kitsBefore.includes(k)).forEach((k) => putAt(k, [alone(p)]));
      else stays(p, mark);
    }
    if (!looks) theirs.forEach((k) => loose.add(`${markOf(k)} ${alone(p)}`));
  }

  async function act(p: Phone): Promise<void> {
    if (p.undo && chance(0.6)) {
      const { undo } = p;
      p.undo = null;
      out.undone++;
      return as(p, undo);
    }
    if (chance(0.5)) p.undo = null;
    const what = rand();
    if (what < 0.3) as(p, () => touchKit(p));
    else if (what < 0.62) as(p, () => touchList(p));
    else if (what < 0.7) as(p, () => share(p));
    else if (what < 0.72) as(p, () => leave(p));
    else if (what < 0.74) as(p, () => importFile(p));
    else if (what < 0.84) {
      p.online = !p.online;
      if (p.online) for (const sub of [...p.subs.values()]) connect(sub);
      else {
        p.inbox = [];
        as(p, () => p.subs.forEach((s) => s.onStatus(0)));
      }
    } else if (what < 0.88) {
      await close(p, chance(0.5));
      await open(p);
    } else if (p.app.old && (mix === 'updating' || mix === 'back')) await update(p);
    else if (mix === 'back' && what > 0.92) await goBack(p);
  }

  // --- the run --------------------------------------------------------------

  for (let i = 0; i < count; i++) {
    // Without an old phone at the end `mixed` would be `new`.
    const old = mix !== 'mixed' || i === 0 || (i > 1 && chance(0.5));
    const p: Phone = {
      name: `phone ${i}`, slot: i, app: appFor(i, old), disk: makeFakeSqlite({ immediate: true }),
      // Most clocks are off by up to a minute, some by hours.
      skew: Math.floor((rand() - 0.5) * (chance(0.15) ? 22 * 3_600_000 : 120_000)), online: true, subs: new Map(), inbox: [], piled: new Set(), undo: null, file: [], kept: null, undone: new Set(),
    };
    phones.push(p);
    await open(p);
    for (let k = 0; k < 2; k++) if (chance(0.7)) as(p, () => newKit(p));
    if (chance(0.7)) as(p, () => share(p));
    if (chance(0.4)) as(p, () => share(p));
  }
  if (mix === 'new') {
    // They have shared for a while, then everybody updates.
    for (let i = 0; i < 20; i++) {
      pass(rand() * 900);
      read(pick(phones)!);
    }
    for (const p of phones) await update(p);
    const waiting = () => timers.length > 0 || phones.some((p) => p.inbox.length > 0);
    for (let i = 0; i < 50 && waiting(); i++) {
      pass(800);
      for (const p of phones) while (p.inbox.length > 0) read(p);
    }
    // From here on nobody passes kits on: start counting from what there is.
    linked = [];
    out.passedOn = 0;
    deletedByHand.clear();
    allowed.clear();
    removed.clear();
    everRemoved.clear();
    changedBy.clear();
    deletions = [];
    ledger = makeLedger();
    spared.clear();
    phones.forEach((p) => kitsOf(p).forEach((k) => putAt(k, spotsOf(p, k))));
  }

  for (let step = 0; step < steps; step++) {
    pass(rand() * 1500);
    for (const p of phones) while (p.inbox.length > 0 && chance(0.6)) read(p);
    const p = pick(phones)!;
    await act(p);
    // What was being saved is saved, on this phone's clock.
    active = p;
    await settled();
    active = null;
  }

  // Whoever went back updates once more.
  for (const p of phones) if (p.kept) await update(p);
  // Everyone comes online and stops touching their phone.
  for (const p of phones) {
    if (!p.online) {
      p.online = true;
      for (const sub of [...p.subs.values()]) connect(sub);
    }
  }
  const limit = out.messages + 4000;
  const quiet = () => timers.length === 0 && phones.every((p) => p.inbox.length === 0);
  while (!quiet() && out.messages < limit) {
    pass(800);
    for (const p of phones) while (p.inbox.length > 0) read(p);
  }
  out.restless = !quiet();
  await settled();

  // --- what is left ---------------------------------------------------------

  function checkContents(p: Phone, spot: string): void {
    const kits = new Map<string, Kit[]>();
    // A phone on 1.0.15 keeps an item as a whole, note included. When everybody else
    // has left the list, nobody puts a later note right.
    const onlyOld = phones.filter((one) => secretsOf(one).includes(spot)).every((one) => one.app.old);
    for (const k of kitsOf(p).filter((one) => spotsOf(p, one).includes(spot))) {
      const mark = markOf(k);
      if (mark) kits.set(mark, [...(kits.get(mark) ?? []), k]);
    }
    for (const [mark, theirs] of kits) {
      if (loose.has(`${mark} ${spot}`)) continue;
      const found = ledger.check(mark, theirs, spot, together(spot));
      out.fieldsChecked += found.checked;
      out.noteBack += found.noteBack;
      out.leftBehind += found.leftBehind;
      if (found.twice) out.twice++;
      const notes = onlyOld ? found.wrong.filter((w) => w.includes(' note is ')) : [];
      out.noteBack += notes.length;
      out.changed.push(...found.wrong.filter((w) => !notes.includes(w)).map((w) => `${mark} on ${secrets.includes(spot) ? `list ${secrets.indexOf(spot)} on ${p.name}` : p.name}: ${w}`));
    }
  }

  for (const secret of secrets) {
    const on = phones.filter((p) => secretsOf(p).includes(secret));
    const n = secrets.indexOf(secret);
    if (on.length > 1) out.compared++;
    const listTexts = on.map((p) => listText(listsOf(p).find((l) => l.shareIdentity?.secret === secret)!));
    if (new Set(listTexts).size > 1) out.disagree.push(`list ${n}: ${listTexts.join(' / ')}`);
    const kitTexts = on.map((p) =>
      live(p.app.kits.getState().kits)
        .filter((k) => p.app.old || secretOf(p, k) === secret)
        .map(kitText)
        .sort()
        .join('\n')
    );
    if (new Set(kitTexts).size > 1) out.disagree.push(`kits of list ${n}: ${kitTexts.join('\n/\n')}`);

    // Every kit that was put here, and that nobody took away here, is here.
    for (const [mark, lists] of allowed) {
      if (!lists.has(secret) || removed.has(`${mark} ${secret}`) || strayed.has(`${mark} ${secret}`)) continue;
      for (const p of on) {
        // A list nobody was left on when the kit went there can't tell anyone.
        out.kitsChecked++;
        if (placesOf(p).get(mark)?.has(secret)) continue;
        const along = [...together(secret)].some((s) => s !== secret && everRemoved.has(`${mark} ${s}`));
        if (along && !spared.has(`${mark} ${secret}`)) out.lostToOld++;
        else out.lost.push(`${mark} is not on list ${n} on ${p.name}`);
      }
    }
    for (const p of on) checkContents(p, secret);
    for (const [there, id, mark, by] of deletions) {
      if (mix !== 'new' || there !== secret || [...(changedBy.get(mark) ?? [])].some((p) => p !== by)) continue;
      out.deletionsChecked++;
      for (const p of on) {
        const back = live(p.app.kits.getState().kits).some((k) => k.id === id && secretOf(p, k) === secret);
        if (back) out.cameBack.push(`${mark} is on list ${n} again on ${p.name}`);
      }
    }
  }
  // And what is just somebody's own.
  for (const p of phones.filter((one) => !one.app.old)) {
    const here = new Set(kitsOf(p).filter((k) => spotsOf(p, k)[0] === alone(p)).map(markOf));
    for (const [mark, spots] of allowed) {
      if (!spots.has(alone(p)) || removed.has(`${mark} ${alone(p)}`)) continue;
      out.mineChecked++;
      if (here.has(mark)) continue;
      // It was on another list of theirs too, so it was one kit. It still is there,
      // or somebody has deleted it there since.
      const onList =
        secretsOf(p).some((s) => placesOf(p).get(mark)?.has(s)) ||
        [...spots].some((s) => secrets.includes(s) && [...together(s)].some((one) => everRemoved.has(`${mark} ${one}`)));
      const isOnList = secretsOf(p).some((s) => placesOf(p).get(mark)?.has(s));
      if (onList && leftWith.has(`${mark} ${alone(p)}`)) out.followed += isOnList ? 0 : 1;
      else out.lost.push(`${mark}, which is just theirs, is gone on ${p.name}`);
    }
    checkContents(p, alone(p));
  }
  for (const p of phones) await close(p);
  timers = [];
  return out;
}
