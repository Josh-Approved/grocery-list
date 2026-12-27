/**
 * Checking what arrives must not change what arrives.
 *
 * Phones on different versions share lists for years, and two phones only
 * agree because both merge the same data. So the checks on incoming data
 * (issue #21, item 4) must leave every message a real phone can send exactly
 * as it was: today's, one from any earlier version, and one from a later
 * version that carries fields this one has never heard of. These tests hold
 * that line from the other side, against a check that is too strict.
 *
 * One phone's real frames, captured at its sockets, are handed to the next
 * phone's sockets. The expected result is always the plain merge of the two
 * copies, computed here with no engine in between.
 */

jest.mock('../../store/db', () => ({
  loadAllLists: jest.fn(async () => []),
  saveList: jest.fn(async () => {}),
  deleteListFromDb: jest.fn(async () => {}),
  putTombstone: jest.fn(async () => {}),
  removeTombstone: jest.fn(async () => {}),
  getSyncMeta: jest.fn(async () => null),
  setSyncMeta: jest.fn(async () => {}),
  loadAllKits: jest.fn(async () => []),
  saveKit: jest.fn(async () => {}),
}));
// @noble/* is pure ESM, which jest doesn't transform (see storeAndForward.test).
jest.mock('@noble/curves/secp256k1.js', () => ({
  schnorr: {
    getPublicKey: (priv: Uint8Array) => {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const { createHash } = require('crypto');
      return new Uint8Array(createHash('sha256').update(Buffer.from(priv)).digest());
    },
    sign: () => new Uint8Array(64).fill(9),
  },
}));
jest.mock('@noble/hashes/sha2.js', () => ({
  sha256: (data: Uint8Array) => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { createHash } = require('crypto');
    return new Uint8Array(createHash('sha256').update(Buffer.from(data)).digest());
  },
}));
jest.mock('@noble/hashes/utils.js', () => ({
  bytesToHex: (b: Uint8Array) => Buffer.from(b).toString('hex'),
  utf8ToBytes: (s: string) => new Uint8Array(Buffer.from(s, 'utf8')),
}));

import { useListsStore } from '../../store/lists';
import { useKitsStore } from '../../store/kits';
import { channelId, newSecret, open, seal } from '../crypto';
import { mergeList } from '../merge';
import { mergeKits } from '../mergeKits';
import { _resetForTest as resetClock } from '../clock';
import { LIVE_KIND, STORED_KIND } from '../transport';
import { startSyncEngine, stopSyncEngine } from '../index';
import { KITS_VERSION } from '../phones';
import { rng } from '../simHarness';
import { makeItem, makeList, type GroceryItem, type GroceryList } from '../../data/list';
import { kitKey, makeKit, makeKitItem, type Kit } from '../../data/kit';

interface WireEvent {
  id: string;
  pubkey: string;
  created_at: number;
  kind: number;
  tags: string[][];
  content: string;
  sig: string;
}

class FakeWebSocket {
  static all: FakeWebSocket[] = [];
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  sent: string[] = [];
  constructor(public url: string) {
    FakeWebSocket.all.push(this);
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.readyState = 3;
  }
  events(): WireEvent[] {
    return this.sent.map((s) => JSON.parse(s)).filter((m) => m[0] === 'EVENT').map((m) => m[1]);
  }
}

const SECRET = newSecret();
const DAY = 24 * 3600 * 1000;
const realWebSocket = (globalThis as { WebSocket?: unknown }).WebSocket;
beforeAll(() => {
  (globalThis as { WebSocket?: unknown }).WebSocket = FakeWebSocket;
});
afterAll(() => {
  (globalThis as { WebSocket?: unknown }).WebSocket = realWebSocket;
});

/** The kits are the ones on the list. A phone also notes that they are there,
 *  which it keeps to itself: `on` and `off` add and remove that note. */
type Phone = { list: GroceryList; kits: Kit[] };
const on = (phone: Phone): Kit[] => phone.kits.map((k) => ({ ...k, place: phone.list.id }));
const off = (kits: Kit[]): Kit[] => kits.map(({ place: _place, ...k }) => k);
const json = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

function wake(phone: Phone): FakeWebSocket {
  FakeWebSocket.all = [];
  useListsStore.setState({ lists: [phone.list], hydrated: true });
  useKitsStore.setState({ kits: on(phone), hydrated: true, home: phone.list.id });
  startSyncEngine();
  const ws = FakeWebSocket.all[0];
  ws.readyState = 1;
  ws.onopen?.();
  return ws;
}
const sleep = () => stopSyncEngine();

/** The frames a phone holding this data puts on the wire when it connects. */
function framesFrom(phone: Phone): WireEvent[] {
  const events = wake(phone).events();
  sleep();
  return events;
}
const deliver = (ws: FakeWebSocket, ev: WireEvent) =>
  ws.onmessage?.({ data: JSON.stringify(['EVENT', 'sub', ev]) });

/** `to` receives everything `from` sends; returns what `to` ends up with and
 *  what it would send on. */
function exchange(from: Phone, to: Phone): { after: Phone; resent: { list: GroceryList; kits: Kit[] } } {
  const frames = framesFrom(from);
  const ws = wake(to);
  for (const ev of frames) deliver(ws, ev);
  const after = {
    list: useListsStore.getState().lists[0],
    kits: off(useKitsStore.getState().kits),
  };
  sleep();
  return { after, resent: readOut(framesFrom(after)) };
}

/** Decrypt a phone's deposits back into its list and kits. */
function readOut(events: WireEvent[]): { list: GroceryList; kits: Kit[] } {
  const msgs = events
    .filter((e) => e.kind === STORED_KIND)
    .map((e) => JSON.parse(open(SECRET, e.content) as string));
  return {
    list: msgs.find((m) => m.shareIdentity),
    kits: msgs.find((m) => m._sync === 'kits').kits,
  };
}

function sharedList(name = 'Weekly shop', items: GroceryItem[] = []): GroceryList {
  return { ...makeList(name), items, shareIdentity: { secret: SECRET, createdAt: Date.now() } };
}
/** The same shared list as another phone holds it: its own local id. */
const theirCopyOf = (l: GroceryList): GroceryList => ({ ...json(l), id: `${l.id}-theirs` });

beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ['Date'] });
  resetClock();
});
afterEach(() => {
  stopSyncEngine();
  jest.useRealTimers();
});

/** A stretch of ordinary use on one phone, through the real store actions. */
function useTheApp(phone: Phone, rand: () => number, steps: number): Phone {
  useListsStore.setState({ lists: [phone.list], hydrated: true });
  useKitsStore.setState({ kits: on(phone), hydrated: true, home: phone.list.id });
  const id = phone.list.id;
  const L = () => useListsStore.getState();
  const K = () => useKitsStore.getState();
  const pick = <T,>(xs: T[]): T | undefined => xs[Math.floor(rand() * xs.length)];
  const NAMES = ['Milk', 'milk ', 'Eggs', 'Crème fraîche', '牛乳', 'Bread "the good one"', 'Rice', '🍌', 'Olives'];
  const live = () => L().getList(id)!.items.filter((it) => it.deletedAt == null);
  const liveKit = () => pick(K().kits.filter((k) => k.deletedAt == null));
  const acts: (() => void)[] = [
    () => L().addItem(id, pick(NAMES)!),
    () => L().addItem(id, pick(NAMES)!, 'en', pick(['Deli', 'Produce', 'Other'])),
    () => { const it = pick(live()); if (it) L().setChecked(id, it.id, !it.checked); },
    () => { const it = pick(live()); if (it) L().setQuantity(id, it.id, Math.floor(rand() * 120)); },
    () => { const it = pick(live()); if (it) L().setNote(id, it.id, rand() < 0.3 ? '' : 'two\nlines, if they have it'); },
    () => { const it = pick(live()); if (it) L().setName(id, it.id, pick(NAMES)!); },
    () => { const it = pick(live()); if (it) L().deleteItem(id, it.id); },
    () => { const gone = L().clearChecked(id); if (gone.length && rand() < 0.5) L().restoreItems(id, gone); },
    () => { L().addCategory(id, pick(['Deli', 'Garden', 'Käsetheke'])!); },
    () => { L().renameCategory(id, 'Deli', 'Counter'); },
    () => L().removeCategory(id, 'Garden'),
    () => L().reorderAisles(id, [...L().getList(id)!.categoryOrder].reverse()),
    () => L().renameList(id, pick(['Weekly shop', 'Food', 'Saturday'])!),
    () => { const k = K().createKit(pick(['Tacos', 'Pasta', 'Tacos'])); K().addKitItem(k, pick(NAMES)!, 'en', undefined, 3); },
    () => { const k = liveKit(); if (k) K().addKitItem(kitKey(k), pick(NAMES)!); },
    () => { const k = liveKit(); if (k) K().renameKit(kitKey(k), pick(['Tacos', 'Curry'])!); },
    () => { const k = liveKit(); if (k && rand() < 0.4) K().deleteKit(kitKey(k)); },
    () => { const k = liveKit(); const it = k && pick(k.items); if (k && it) K().deleteKitItem(kitKey(k), it.id); },
    () => { const k = liveKit(); const it = k && pick(k.items); if (k && it) K().setKitItemQuantity(kitKey(k), it.id, 7); },
    () => { const k = liveKit(); if (k) L().addKitItems(id, k.items.filter((it) => it.deletedAt == null)); },
    () => { const k = liveKit(); if (k && rand() < 0.3) K().duplicateKit(kitKey(k)); },
  ];
  for (let i = 0; i < steps; i++) pick(acts)!();
  return { list: L().getList(id)!, kits: off(K().kits) };
}

/** Of a deleted kit only the id and the dates go out. */
function asItGoesOut(kit: Kit): Kit {
  if (kit.deletedAt == null) return kit;
  const { id, createdAt, updatedAt, deletedAt } = kit;
  return { id, name: '', nameUpdatedAt: 0, items: [], createdAt, updatedAt, deletedAt };
}

/** Drop the fields older versions never wrote. */
function asWrittenByAnOldVersion(phone: Phone, rand: () => number): Phone {
  const p = json(phone);
  if (rand() < 0.5) delete (p.list as Partial<GroceryList>).nameUpdatedAt;
  for (const it of p.list.items) if (rand() < 0.7) delete it.checkedUpdatedAt;
  return p;
}

describe('whatever a real phone sends arrives unchanged', () => {
  test('150 random households: receiving equals the plain merge of the two copies', () => {
    for (let seed = 1; seed <= 150; seed++) {
      const rand = rng(seed);
      const start = useTheApp({ list: sharedList(), kits: [] }, rand, 12);
      const theirs = useTheApp({ list: theirCopyOf(start.list), kits: json(start.kits) }, rand, 15);
      const mine = useTheApp(json(start), rand, 15);
      const sent = seed % 3 === 0 ? asWrittenByAnOldVersion(theirs, rand) : theirs;

      const expected = {
        list: mergeList(mine.list, json(sent.list)),
        kits: mergeKits(mine.kits, json(sent.kits.map(asItGoesOut))),
      };
      const { after } = exchange(sent, mine);
      expect({ seed, ...json(after), kits: byId(after.kits) }).toEqual({ seed, ...json(expected), kits: byId(expected.kits) });
    }
  });

  test('two phones that swap copies agree', () => {
    const rand = rng(99);
    const start = useTheApp({ list: sharedList(), kits: [] }, rand, 20);
    let a = useTheApp(json(start), rand, 25);
    let b = useTheApp({ list: theirCopyOf(start.list), kits: json(start.kits) }, rand, 25);
    b = exchange(a, b).after;
    a = exchange(b, a).after;
    const seen = (p: Phone) => ({ ...json(p.list), id: 'same', items: byId(p.list.items), kits: byId(p.kits.map(asItGoesOut)) });
    expect(seen(a)).toEqual(seen(b));
  });
});

function byId<T extends { id: string }>(xs: T[]): T[] {
  return json([...xs].sort((x, y) => (x.id < y.id ? -1 : 1)));
}

describe('older versions', () => {
  test('a list written by 1.0.0, with none of the newer fields, still merges', () => {
    const at = Date.now() - DAY;
    const mine = sharedList('Shared list');
    mine.nameUpdatedAt = 0;
    const old = {
      id: 'old-phone',
      name: 'Groceries',
      items: [
        { id: 'o1', name: 'Milk', quantity: 1, category: 'Dairy & eggs', checked: true, checkedAt: at, addedAt: at, updatedAt: at },
        { id: 'o2', name: 'Eggs', quantity: 2, category: 'Dairy & eggs', checked: false, addedAt: at, updatedAt: at },
        { id: 'o3', name: 'Rice', quantity: 1, category: 'Pantry', checked: false, addedAt: at, updatedAt: at, deletedAt: at + 1 },
      ],
      categoryOrder: ['Produce', 'Other'],
      createdAt: at,
      updatedAt: at,
      shareIdentity: { secret: SECRET, createdAt: at },
    } as unknown as GroceryList;
    const { after } = exchange({ list: old, kits: [] }, { list: mine, kits: [] });
    expect(after.list.name).toBe('Groceries');
    expect(after.list.items).toEqual(old.items);
  });

  test('a deleted item whose name was emptied to save space still deletes', () => {
    const milk = makeItem('Milk');
    const mine = sharedList('Weekly shop', [milk]);
    const theirs = theirCopyOf(mine);
    const at = Date.now() + 1000;
    theirs.items = [{ ...milk, name: '', deletedAt: at, updatedAt: at }];
    const { after } = exchange({ list: theirs, kits: [] }, { list: mine, kits: [] });
    expect(after.list.items[0].deletedAt).toBe(at);
  });

  test('a phone whose clock was a month fast still gets its items and kits across', () => {
    const ahead = Date.now() + 30 * DAY;
    const mine = sharedList();
    const theirs = theirCopyOf(mine);
    theirs.updatedAt = ahead;
    theirs.items = [{ ...makeItem('Bread'), addedAt: ahead, updatedAt: ahead, checkedUpdatedAt: ahead }];
    const kit: Kit = {
      ...makeKit('Tacos'),
      createdAt: ahead,
      updatedAt: ahead,
      nameUpdatedAt: ahead,
      items: [{ ...makeKitItem('Salsa'), updatedAt: ahead }],
    };
    const { after } = exchange({ list: theirs, kits: [kit] }, { list: mine, kits: [] });
    expect(after.list.items.map((it) => it.name)).toEqual(['Bread']);
    expect(after.kits.map((k) => [k.name, k.items.map((it) => it.name)])).toEqual([['Tacos', ['Salsa']]]);
  });
});

describe('later versions: fields this version does not know are carried and sent on', () => {
  const later = { someLaterField: { deep: ['kept', 1, null] } };

  test('on an item, new or already here', () => {
    const milk = makeItem('Milk');
    const mine = sharedList('Weekly shop', [milk]);
    const theirs = theirCopyOf(mine);
    theirs.items = [
      { ...milk, updatedAt: Date.now() + 1000, ...later },
      { ...makeItem('Bread'), ...later },
    ];
    const { resent } = exchange({ list: theirs, kits: [] }, { list: mine, kits: [] });
    expect(resent.list.items).toEqual([
      expect.objectContaining({ name: 'Milk', ...later }),
      expect.objectContaining({ name: 'Bread', ...later }),
    ]);
  });

  test('on an item in a kit that is new here', () => {
    const kit = { ...makeKit('Tacos'), items: [{ ...makeKitItem('Salsa'), ...later }] };
    const mine = sharedList();
    const { resent } = exchange({ list: theirCopyOf(mine), kits: [kit] }, { list: mine, kits: [] });
    expect(resent.kits[0].items).toEqual([expect.objectContaining({ name: 'Salsa', ...later })]);
  });

  test('on an item in a kit both phones have', () => {
    const kit = { ...makeKit('Tacos'), items: [makeKitItem('Salsa')] };
    const at = Date.now() + 1000;
    const theirs = { ...json(kit), updatedAt: at, items: [{ ...kit.items[0], updatedAt: at, ...later }] };
    const mine = sharedList();
    const { resent } = exchange({ list: theirCopyOf(mine), kits: [theirs] }, { list: mine, kits: [kit] });
    expect(resent.kits[0].items[0]).toEqual(expect.objectContaining(later));
  });
});

describe('real households are never too big', () => {
  const longNote = 'the one in the blue packet, not the green one. '.repeat(20);

  test('600 items with notes and 150 deleted ones arrive whole', () => {
    const at = Date.now();
    const items = [
      ...Array.from({ length: 600 }, (_, i) => ({
        ...makeItem(`Something with a fairly long name, number ${i}`),
        note: i % 5 === 0 ? longNote : undefined,
      })),
      ...Array.from({ length: 150 }, (_, i) => ({ ...makeItem(`Gone ${i}`), deletedAt: at, updatedAt: at })),
    ];
    const mine = sharedList();
    const theirs = { ...theirCopyOf(mine), items };
    const { after } = exchange({ list: theirs, kits: [] }, { list: mine, kits: [] });
    expect(json(after.list.items)).toEqual(json(items));
  });

  test('80 kits of 30 items arrive whole', () => {
    const kits = Array.from({ length: 80 }, (_, k) => ({
      ...makeKit(`Kit number ${k}`),
      items: Array.from({ length: 30 }, (_, i) => makeKitItem(`Ingredient with a long name ${i}`)),
    }));
    const mine = sharedList();
    const { after } = exchange({ list: theirCopyOf(mine), kits }, { list: mine, kits: [] });
    expect(json(after.kits)).toEqual(json(kits));
  });

  test('one item with a very long name and note arrives whole', () => {
    const item = { ...makeItem('x'.repeat(2_000)), note: 'y'.repeat(10_000) };
    const mine = sharedList();
    const { after } = exchange(
      { list: { ...theirCopyOf(mine), items: [item] }, kits: [] },
      { list: mine, kits: [] }
    );
    expect(json(after.list.items)).toEqual(json([item]));
  });
});

describe('what this phone sends does not change', () => {
  test('its whole list and the kits on it, as stored, live and then deposited', () => {
    const phone = useTheApp({ list: sharedList(), kits: [] }, rng(7), 40);
    const events = framesFrom(phone);
    const messages = events.map((e) => [e.kind, JSON.parse(open(SECRET, e.content) as string)]);
    const kits = { _sync: 'kits', v: KITS_VERSION, kits: json(phone.kits) };
    expect(messages).toEqual([
      [LIVE_KIND, json(phone.list)],
      [STORED_KIND, json(phone.list)],
      [LIVE_KIND, kits],
      [STORED_KIND, kits],
      [LIVE_KIND, { _sync: 'hello' }],
    ]);
    for (const e of events)
      expect(Object.keys(e).sort()).toEqual(['content', 'created_at', 'id', 'kind', 'pubkey', 'sig', 'tags']);
  });

  test('a hello is still answered with everything', () => {
    const mine = sharedList('Weekly shop', [makeItem('Milk')]);
    const ws = wake({ list: mine, kits: [makeKit('Tacos')] });
    ws.sent = [];
    deliver(ws, {
      id: 'hello-1',
      pubkey: 'f'.repeat(64),
      created_at: Math.floor(Date.now() / 1000),
      kind: LIVE_KIND,
      tags: [['t', channelId(SECRET)]],
      content: seal(SECRET, JSON.stringify({ _sync: 'hello' })),
      sig: '',
    });
    const out = readOut(ws.events());
    expect(out.list.items.map((it) => it.name)).toEqual(['Milk']);
    expect(out.kits.map((k) => k.name)).toEqual(['Tacos']);
  });
});
