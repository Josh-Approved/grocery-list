/**
 * Nothing that arrives over sync is trusted (issue #21, item 4).
 *
 * Two kinds of stranger can hand the app a message: a relay, which can send
 * any frame it likes but cannot read or forge what is inside, and someone who
 * holds a list's key, who can send correctly encrypted nonsense. Neither may
 * make a socket handler throw, leave an unusable record in the store, or stop
 * later messages from arriving.
 *
 * Everything here goes in at the socket and is read back from the real stores:
 * real transport, real decryption, real engine, real merge. Only the socket,
 * the database and the two signing primitives are stand-ins.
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
import { saveKit, saveList } from '../../store/db';
import { channelId, newSecret, open, seal } from '../crypto';
import { DropBoxTransport, LIVE_KIND, STORED_KIND } from '../transport';
import { _resetForTest as resetClock } from '../clock';
import { startSyncEngine, stopSyncEngine } from '../index';
import { useSyncStatusStore } from '../status';
import { clear as clearLog, entryCount, serializeCurrent } from '../../feedback/log';
import { kitProblems, listProblems } from '../../qa/wellFormed';
import { makeItem, makeList, type GroceryItem, type GroceryList } from '../../data/list';
import { makeKit, makeKitItem, type Kit } from '../../data/kit';

class FakeWebSocket {
  static all: FakeWebSocket[] = [];
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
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
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  /** A frame exactly as a relay would put it on the wire. */
  raw(data: unknown) {
    this.onmessage?.({ data });
  }
  receive(frame: unknown) {
    this.raw(JSON.stringify(frame));
  }
  events(): { id: string; kind: number; content: string }[] {
    return this.sent.map((s) => JSON.parse(s)).filter((m) => m[0] === 'EVENT').map((m) => m[1]);
  }
}

const SECRET = newSecret();
const CHANNEL = channelId(SECRET);
const DAY = 24 * 3600 * 1000;
const realWebSocket = (globalThis as { WebSocket?: unknown }).WebSocket;

let socket: FakeWebSocket;
let local: GroceryList;
let localKit: Kit;
let warn: jest.SpyInstance;
let seq = 0;

/** One relay event on our channel. `over` replaces fields. */
function event(content: unknown, over: object = {}): unknown[] {
  seq += 1;
  return [
    'EVENT',
    'sub',
    {
      id: `event-${seq}`,
      pubkey: 'f'.repeat(64),
      created_at: Math.floor(Date.now() / 1000),
      kind: STORED_KIND,
      tags: [['d', `${CHANNEL}:list`], ['t', CHANNEL]],
      content,
      sig: '',
      ...over,
    },
  ];
}

/** A correctly encrypted message from someone who holds the key. Text is sent
 *  as it is, so a case can use JSON that JSON.stringify would never write. */
function fromPartner(payload: unknown, over: object = {}): void {
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
  socket.receive(event(seal(SECRET, text), over));
}

function partnerList(over: object = {}): object {
  return {
    ...local,
    id: 'partner-local-id',
    updatedAt: Date.now(),
    ...over,
  };
}
function partnerItem(name: string, over: object = {}): GroceryItem {
  return { ...makeItem(name, 'en', 'Pantry'), ...over } as GroceryItem;
}
const kitsMessage = (kits: unknown) => ({ _sync: 'kits', kits });

const theList = () => useListsStore.getState().lists.find((l) => l.id === local.id)!;
const itemNames = () => theList().items.map((it) => it.name);
const kitNames = () => useKitsStore.getState().kits.map((k) => k.name);

/** Everything the app now holds, and everything it wrote to disk, is usable,
 *  and what the person had before is still there. */
function expectHealthy(): void {
  const { lists } = useListsStore.getState();
  const { kits } = useKitsStore.getState();
  expect(lists.flatMap(listProblems)).toEqual([]);
  expect(kits.flatMap(kitProblems)).toEqual([]);
  // What a restart would read back: the same records after a trip through JSON.
  const disk = <T,>(fn: unknown): T[] =>
    (fn as jest.Mock).mock.calls.map(([r]) => JSON.parse(JSON.stringify(r)) as T);
  expect(disk(saveList).flatMap(listProblems)).toEqual([]);
  expect(disk(saveKit).flatMap(kitProblems)).toEqual([]);

  expect(itemNames()).toContain('Milk');
  const kit = kits.find((k) => k.id === localKit.id)!;
  expect(kit.name).toBe('Taco night');
  expect(kit.items.map((it) => it.name)).toContain('Salsa');
}

/** The channel still works: an ordinary list and an ordinary kit get through. */
function expectStillSyncing(): void {
  fromPartner(partnerList({ items: [...local.items, partnerItem('Bread')] }));
  expect(itemNames()).toContain('Bread');
  const later = makeKit('Pasta night');
  fromPartner(kitsMessage([later]));
  expect(kitNames()).toContain('Pasta night');
}

beforeAll(() => {
  (globalThis as { WebSocket?: unknown }).WebSocket = FakeWebSocket;
});
afterAll(() => {
  (globalThis as { WebSocket?: unknown }).WebSocket = realWebSocket;
});

beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ['Date'] });
  warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  FakeWebSocket.all = [];
  useSyncStatusStore.setState({ bySecret: {} });
  // The person's own data is an hour old, so whatever the partner sends "now"
  // is newer and would win the merge if it were let in.
  resetClock();
  const ago = Date.now() - 3_600_000;
  local = {
    ...makeList('Weekly shop'),
    nameUpdatedAt: ago,
    createdAt: ago,
    updatedAt: ago,
    items: [
      {
        ...makeItem('Milk', 'en', 'Dairy & eggs'),
        note: 'The blue one',
        checkedUpdatedAt: ago,
        addedAt: ago,
        updatedAt: ago,
      },
    ],
    shareIdentity: { secret: SECRET, createdAt: ago },
  };
  localKit = {
    ...makeKit('Taco night'),
    nameUpdatedAt: ago,
    createdAt: ago,
    updatedAt: ago,
    items: [{ ...makeKitItem('Salsa', 'en', 'Pantry'), updatedAt: ago }],
  };
  useListsStore.setState({ lists: [local], hydrated: true });
  useKitsStore.setState({ kits: [localKit], hydrated: true });
  startSyncEngine();
  socket = FakeWebSocket.all[0];
  socket.open();
  (saveList as jest.Mock).mockClear();
  (saveKit as jest.Mock).mockClear();
  clearLog();
});
afterEach(() => {
  stopSyncEngine();
  warn.mockRestore();
  jest.useRealTimers();
});

// ---------------------------------------------------------------------------
// What a relay can send: anything, but only on the outside of the envelope
// ---------------------------------------------------------------------------

describe('a relay frame that is not shaped like one', () => {
  test.each<[string, unknown]>([
    ['a number', 5],
    ['true', true],
    ['text', 't'],
    ['a record', { t: 1 }],
    ['a list holding null', [null]],
    ['a list holding null before the real tag', [null, ['t', CHANNEL]]],
  ])('tags that are %s are ignored', (_label, tags) => {
    expect(() => socket.receive(event('x', { tags }))).not.toThrow();
    expectHealthy();
    expectStillSyncing();
  });

  test.each<[string, string]>([
    ['not JSON', 'hello'],
    ['null', 'null'],
    ['a number', '7'],
    ['an empty list', '[]'],
    ['an event with nothing in it', '["EVENT"]'],
    ['an event that is null', '["EVENT","sub",null]'],
    ['an event that is text', '["EVENT","sub","x"]'],
    ['an event that is a list', '["EVENT","sub",[1,2]]'],
    ['an event with no fields', '["EVENT","sub",{}]'],
    ['an event with no tags', `["EVENT","sub",{"id":"a","kind":${STORED_KIND},"content":"x"}]`],
    ['a notice', '["NOTICE",{"a":1}]'],
    ['end of stored events', '["EOSE","sub"]'],
    ['nested far too deep', '['.repeat(100_000) + ']'.repeat(100_000)],
  ])('a frame that is %s is ignored', (_label, data) => {
    expect(() => socket.raw(data)).not.toThrow();
    expectHealthy();
    expectStillSyncing();
  });

  test('a frame that is not text is ignored', () => {
    for (const data of [undefined, null, 5, {}, new ArrayBuffer(8)])
      expect(() => socket.raw(data)).not.toThrow();
    expectStillSyncing();
  });

  test.each<[string, unknown]>([
    ['a record', { toString: 1, valueOf: 1 }],
    ['a list of records', [{ toString: 1, valueOf: 1 }]],
    ['missing', undefined],
  ])('a refusal whose reason is %s is handled', (_label, reason) => {
    const mine = socket.events()[0];
    expect(() => socket.receive(['OK', mine.id, false, reason])).not.toThrow();
    expectStillSyncing();
  });
});

describe('only a complete, sensible event is passed on', () => {
  function openTransport() {
    const onMessage = jest.fn();
    const tr = new DropBoxTransport(CHANNEL, onMessage, undefined, undefined, undefined, new Uint8Array(32).fill(3));
    tr.start();
    const ws = FakeWebSocket.all.at(-1)!;
    ws.open();
    return { tr, ws, onMessage };
  }

  test.each<[string, object]>([
    ['content is a number', { content: 5 }],
    ['content is a record', { content: { a: 1 } }],
    ['content is missing', { content: undefined }],
    ['id is missing', { id: undefined }],
    ['id is a number', { id: 5 }],
    ['id is a record', { id: { a: 1 } }],
  ])('dropped when %s', (_label, over) => {
    const { tr, ws, onMessage } = openTransport();
    ws.receive(event('sealed', over));
    expect(onMessage).not.toHaveBeenCalled();
    ws.receive(event('sealed'));
    expect(onMessage).toHaveBeenCalledTimes(1);
    tr.close();
  });

  test('a message of many megabytes is dropped before anything tries to read it', () => {
    const { tr, ws, onMessage } = openTransport();
    ws.receive(event('A'.repeat(8 * 1024 * 1024)));
    // Counted, so a failure does not print all eight megabytes.
    expect(onMessage.mock.calls.length).toBe(0);
    tr.close();
  });

  test.each<[string, unknown]>([
    ['thousands of years ahead', 1e14],
    ['not a real number', 1e300],
    ['negative', -1e12],
    ['text', 'tomorrow'],
  ])('a publish time that is %s never reaches the "last heard" line', (_label, created_at) => {
    fromPartner(partnerList(), { created_at });
    const at = useSyncStatusStore.getState().bySecret[SECRET]?.lastReceivedAt ?? null;
    if (at !== null) {
      expect(Number.isFinite(at)).toBe(true);
      expect(at).toBeGreaterThanOrEqual(0);
      expect(at).toBeLessThanOrEqual(Date.now() + 2 * DAY);
    }
    expectStillSyncing();
  });

  test('a partner whose phone clock is a day fast still syncs', () => {
    const at = Math.floor((Date.now() + DAY) / 1000);
    fromPartner(partnerList({ items: [...local.items, partnerItem('Bread')] }), { created_at: at });
    expect(itemNames()).toContain('Bread');
  });
});

describe('the diagnostic log stays small and quotes no message', () => {
  /** What a report would hold: the log itself plus anything sent to
   *  console.warn, which the app copies into the log. */
  const logged = () => serializeCurrent() + '\n' + warn.mock.calls.flat().map(String).join('\n');

  test('the wording of a refusal is not copied into it', () => {
    const mine = socket.events()[0];
    socket.receive(['OK', mine.id, false, 'wording of the refusal']);
    expect(logged()).not.toContain('wording of the refusal');
  });

  test('many refusals add only a few lines', () => {
    const mine = socket.events()[0];
    for (let i = 0; i < 2000; i++) socket.receive(['OK', mine.id, false, `refused ${i}`]);
    expect(entryCount() + warn.mock.calls.length).toBeLessThan(50);
  });

  test('many unreadable messages add only a few lines', () => {
    for (let i = 0; i < 2000; i++) socket.receive(event(`junk ${i}`));
    expect(entryCount() + warn.mock.calls.length).toBeLessThan(50);
    expectStillSyncing();
  });

  test('a message that cannot be used is never quoted in it', () => {
    try {
      fromPartner(partnerList({ name: 5, items: [null, { name: 'private words', updatedAt: 'private words' }] }));
      fromPartner(kitsMessage([null, { name: 'private words' }]));
    } catch {
      /* throwing is covered above */
    }
    expect(logged()).not.toContain('private words');
    expect(logged()).not.toContain(SECRET);
  });
});

// ---------------------------------------------------------------------------
// What a key holder can send: anything at all
// ---------------------------------------------------------------------------

describe('a list message that is not a list', () => {
  test.each<[string, string]>([
    ['null', 'null'],
    ['a number', '5'],
    ['text', '"Milk"'],
    ['a list', '[1,2]'],
    ['an empty record', '{}'],
    ['not JSON', 'Milk, eggs'],
    ['a sharing identity that is text', '{"shareIdentity":"x"}'],
    ['an unknown kind of message', '{"_sync":"something-later","kits":5}'],
  ])('%s is ignored', (_label, text) => {
    expect(() => fromPartner(text)).not.toThrow();
    expect(theList()).toEqual(local);
    expectHealthy();
    expectStillSyncing();
  });

  test.each<[string, unknown]>([
    ['missing', undefined],
    ['null', null],
    ['text', 'Milk'],
    ['a number', 5],
    ['a record', { 0: 'Milk' }],
  ])('items that are %s leave this list as it was', (_label, items) => {
    expect(() => fromPartner(partnerList({ items }))).not.toThrow();
    expectHealthy();
    expectStillSyncing();
  });
});

describe('one bad item does not cost the others', () => {
  test.each<[string, unknown]>([
    ['null', null],
    ['a number', 5],
    ['text', 'Eggs'],
    ['a list', []],
    ['an empty record', {}],
    ['missing its name', { id: 'bad', quantity: 1, category: 'Pantry', checked: false, addedAt: 1, updatedAt: 1 }],
    ['named with a number', partnerItem('x', { id: 'bad', name: 5 })],
    ['named with a record', partnerItem('x', { id: 'bad', name: { a: 1 } })],
    ['missing its id', partnerItem('Eggs', { id: undefined })],
    ['given a record for an id', partnerItem('Eggs', { id: { a: 1 } })],
  ])('an item that is %s', (_label, bad) => {
    expect(() =>
      fromPartner(partnerList({ items: [bad, ...local.items, partnerItem('Butter')] }))
    ).not.toThrow();
    expect(itemNames()).toContain('Butter');
    expectHealthy();
    expectStillSyncing();
  });

  // Sent as text: 1e999 is valid JSON and reads back as Infinity.
  test.each<[string, string, string]>([
    ['quantity is huge', 'quantity', '1e9'],
    ['quantity is infinite', 'quantity', '1e999'],
    ['quantity is zero', 'quantity', '0'],
    ['quantity is negative', 'quantity', '-3'],
    ['quantity is a fraction', 'quantity', '1.5'],
    ['quantity is text', 'quantity', '"2"'],
    ['quantity is null', 'quantity', 'null'],
    ['aisle is a record', 'category', '{"a":1}'],
    ['aisle is a number', 'category', '5'],
    ['aisle is null', 'category', 'null'],
    ['note is a record', 'note', '{"a":1}'],
    ['note is a number', 'note', '5'],
    ['check mark is text', 'checked', '"no"'],
    ['check mark is a number', 'checked', '1'],
    ['last change is text', 'updatedAt', '"later"'],
    ['last change is null', 'updatedAt', 'null'],
    ['last change is infinite', 'updatedAt', '1e999'],
    ['last change is negative', 'updatedAt', '-1e999'],
    ['added date is text', 'addedAt', '"earlier"'],
    ['added date is negative', 'addedAt', '-5'],
    ['checked date is text', 'checkedAt', '"later"'],
    ['check clock is a record', 'checkedUpdatedAt', '{}'],
    ['deleted date is text', 'deletedAt', '"later"'],
    ['deleted date is false', 'deletedAt', 'false'],
  ])('an item whose %s', (_label, field, value) => {
    const bad = JSON.stringify(partnerItem('Eggs', { id: 'bad', [field]: '@@' })).replace('"@@"', value);
    const text = JSON.stringify(
      partnerList({ items: ['@@bad', ...local.items, partnerItem('Butter')] })
    ).replace('"@@bad"', bad);
    expect(() => fromPartner(text)).not.toThrow();
    expect(itemNames()).toContain('Butter');
    expectHealthy();
    expectStillSyncing();
  });

  test('a damaged copy of an item the person already has does not replace it', () => {
    const milk = local.items[0];
    for (const over of [{ name: 5 }, { name: null }, { category: {} }, { quantity: 1e9 }, { note: {} }]) {
      try {
        fromPartner(partnerList({ items: [{ ...milk, updatedAt: Date.now(), ...over }] }));
      } catch {
        /* throwing is covered above */
      }
    }
    const kept = theList().items.find((it) => it.id === milk.id)!;
    expect(kept.name).toBe('Milk');
    expect(kept.category).toBe('Dairy & eggs');
    expectHealthy();
  });
});

describe('damaged list-level fields', () => {
  test.each<[string, string, string]>([
    ['aisle order is null', 'categoryOrder', 'null'],
    ['aisle order is text', 'categoryOrder', '"Pantry"'],
    ['aisle order is a record', 'categoryOrder', '{}'],
    ['aisle order holds things that are not aisles', 'categoryOrder', '["Pantry",null,5,{"a":1}]'],
    ['name is a number', 'name', '5'],
    ['name is a record', 'name', '{"a":1}'],
    ['name is null', 'name', 'null'],
    ['name is empty', 'name', '""'],
    ['name clock is text', 'nameUpdatedAt', '"later"'],
    ['last change is text', 'updatedAt', '"later"'],
    ['last change is infinite', 'updatedAt', '1e999'],
    ['last change is negative infinity', 'updatedAt', '-1e999'],
    ['created date is text', 'createdAt', '"earlier"'],
    ['created date is negative infinity', 'createdAt', '-1e999'],
    ['created date is null', 'createdAt', 'null'],
  ])('%s', (_label, field, value) => {
    const text = JSON.stringify(
      partnerList({
        // A later name clock too, so a damaged name would win if it were let in.
        nameUpdatedAt: Date.now(),
        items: [...local.items, partnerItem('Butter')],
        [field]: '@@',
      })
    ).replace('"@@"', value);
    expect(() => fromPartner(text)).not.toThrow();
    expectHealthy();
    expectStillSyncing();
  });
});

describe('kit messages', () => {
  test.each<[string, unknown]>([
    ['missing', undefined],
    ['null', null],
    ['a record', {}],
    ['text', 'Taco night'],
  ])('kits that are %s are ignored', (_label, kits) => {
    expect(() => fromPartner(kitsMessage(kits))).not.toThrow();
    expectHealthy();
    expectStillSyncing();
  });

  test.each<[string, unknown]>([
    ['null', null],
    ['a number', 5],
    ['text', 'Taco night'],
    ['an empty record', {}],
    ['missing its items', { ...makeKit('Bad'), items: undefined }],
    ['given null for items', { ...makeKit('Bad'), items: null }],
    ['given text for items', { ...makeKit('Bad'), items: 'Salsa' }],
    ['given a number for items', { ...makeKit('Bad'), items: 5 }],
    ['holding a null item', { ...makeKit('Bad'), items: [null] }],
    ['holding an item with no name', { ...makeKit('Bad'), items: [{ ...makeKitItem('x'), name: undefined }] }],
    ['holding an item named with a record', { ...makeKit('Bad'), items: [{ ...makeKitItem('x'), name: {} }] }],
    ['holding an item with no aisle', { ...makeKit('Bad'), items: [{ ...makeKitItem('x'), category: undefined }] }],
    ['holding an item with a huge quantity', { ...makeKit('Bad'), items: [{ ...makeKitItem('x'), quantity: 1e9 }] }],
    ['named with a record', { ...makeKit('x'), name: { a: 1 } }],
    ['missing its name', { ...makeKit('x'), name: undefined }],
    ['missing its id', { ...makeKit('Bad'), id: undefined }],
    ['given a record for an id', { ...makeKit('Bad'), id: { a: 1 } }],
    ['given text for its last change', { ...makeKit('Bad'), updatedAt: 'later' }],
    ['missing its created date', { ...makeKit('Bad'), createdAt: undefined }],
  ])('one bad kit does not cost the others: a kit that is %s', (_label, bad) => {
    expect(() => fromPartner(kitsMessage([bad, makeKit('Curry night')]))).not.toThrow();
    expect(kitNames()).toContain('Curry night');
    expectHealthy();
    expectStillSyncing();
  });

  test('a damaged copy of a kit the person already has does not replace it', () => {
    const at = Date.now();
    for (const over of [{ name: { a: 1 } }, { items: [{ ...localKit.items[0], updatedAt: at, name: null }] }]) {
      try {
        fromPartner(kitsMessage([{ ...localKit, nameUpdatedAt: at, updatedAt: at, ...over }]));
      } catch {
        /* throwing is covered above */
      }
    }
    expectHealthy();
  });

  test.each<[string, string]>([
    ['ten years ahead', String(Date.now() + 3650 * DAY)],
    ['infinite', '1e999'],
  ])('a kit dated %s can still be renamed and deleted here', (_label, stamp) => {
    const dated = { ...localKit, name: 'Theirs', updatedAt: '@@', nameUpdatedAt: '@@' };
    const text = JSON.stringify(kitsMessage([dated])).split('"@@"').join(stamp);

    fromPartner(text);
    useKitsStore.getState().renameKit(localKit.id, 'My name for it');
    fromPartner(text);
    expect(useKitsStore.getState().getKit(localKit.id)!.name).toBe('My name for it');

    useKitsStore.getState().deleteKit(localKit.id);
    fromPartner(text);
    expect(useKitsStore.getState().getKit(localKit.id)!.deletedAt).toBeDefined();
    expect(useKitsStore.getState().kits.flatMap(kitProblems)).toEqual([]);
  });

  test('an ingredient dated years ahead can still be changed', () => {
    const it0 = localKit.items[0];
    const dated = kitsMessage([
      { ...localKit, items: [{ ...it0, quantity: 5, updatedAt: Date.now() + 3650 * DAY }] },
    ]);
    fromPartner(dated);
    useKitsStore.getState().setKitItemQuantity(localKit.id, it0.id, 2);
    fromPartner(dated);
    expect(useKitsStore.getState().getKit(localKit.id)!.items[0].quantity).toBe(2);
  });
});

describe('amounts no household could send', () => {
  test('a list of tens of thousands of items is not taken in', () => {
    const at = Date.now();
    const items = Array.from({ length: 60_000 }, (_, i) =>
      ({ id: `x${i}`, name: `x${i}`, quantity: 1, category: 'Other', checked: false, addedAt: at, updatedAt: at })
    );
    expect(() => fromPartner(partnerList({ items }))).not.toThrow();
    expect(theList().items.length).toBeLessThan(10_000);
    expectHealthy();
    expectStillSyncing();
  });

  test('tens of thousands of kits are not taken in', () => {
    const at = Date.now();
    const kits = Array.from({ length: 60_000 }, (_, i) =>
      ({ id: `k${i}`, name: `k${i}`, nameUpdatedAt: at, items: [], createdAt: at, updatedAt: at })
    );
    expect(() => fromPartner(kitsMessage(kits))).not.toThrow();
    expect(useKitsStore.getState().kits.length).toBeLessThan(10_000);
    expectHealthy();
    expectStillSyncing();
  });

  test('a deeply nested item does not stop the list syncing', () => {
    const deep = '['.repeat(50_000) + ']'.repeat(50_000);
    const odd = partnerItem('Eggs', { later: '@@' });
    const send = (...items: GroceryItem[]) =>
      fromPartner(
        JSON.stringify(partnerList({ items: [...local.items, odd, ...items] })).replace('"@@"', deep)
      );
    expect(() => {
      send();
      send();
      send(partnerItem('Bread'));
    }).not.toThrow();
    expect(itemNames()).toContain('Bread');
  });
});

describe('sending', () => {
  test('after a bad message, this phone still sends its own edits in the usual form', () => {
    try {
      fromPartner(kitsMessage([null]));
      fromPartner(partnerList({ items: [null] }));
    } catch {
      /* throwing is covered above */
    }
    socket.sent = [];
    useListsStore.getState().addItem(local.id, 'Bananas');
    jest.advanceTimersByTime(700);
    const events = socket.events();
    expect(events.map((e) => e.kind)).toEqual([LIVE_KIND, STORED_KIND]);
    const sent = JSON.parse(open(SECRET, events[1].content) as string) as GroceryList;
    expect(sent.items.map((it) => it.name)).toEqual(expect.arrayContaining(['Milk', 'Bananas']));
  });
});
