/**
 * Only a real key pairs a list (issue #21, item 3).
 *
 * A sharing key has always been 32 random bytes written as base64. A link can
 * arrive damaged (cut off by a chat app, retyped, or made up), and a damaged
 * key must stop at the door: no list is added, nothing already on the phone is
 * touched, and every other shared list keeps saving and syncing. The same goes
 * for a damaged key that is somehow already in the store.
 */

// The transport opens WebSockets and pulls in pure-ESM @noble/*; the engine
// gets a recording fake through __setTransportFactory instead.
jest.mock('../transport', () => ({
  DropBoxTransport: class {
    start() {}
    publish() {}
    publishStored() {}
    close() {}
  },
  RELAYS: [],
}));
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

import { useListsStore } from '../../store/lists';
import { useKitsStore } from '../../store/kits';
import { saveList } from '../../store/db';
import { channelId, newSecret, open, seal } from '../crypto';
import { buildShareLink, makeShareIdentity, parseShareLink } from '../share';
import { serializeCurrent, clear as clearLog } from '../../feedback/log';
import {
  startSyncEngine,
  stopSyncEngine,
  flushSyncEngine,
  __setTransportFactory,
  type EngineTransport,
} from '../index';
import { makeItem, makeList, type GroceryList } from '../../data/list';

/** Bytes 0..31: a valid key whose text is fixed, so near misses are too. */
const KEY = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=';
/** The same 32 bytes spelled with different spare bits at the end. */
const KEY_OTHER_SPELLING = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh9=';

const base64 = (bytes: number) => Buffer.alloc(bytes, 7).toString('base64');

const DAMAGED: [string, string][] = [
  ['the last character is missing', KEY.slice(0, -1)],
  ['the last four characters are missing', KEY.slice(0, -4)],
  ['only the first half arrived', KEY.slice(0, 20)],
  ['words instead of a key', 'this-is-not-a-real-key'],
  ['a full stop was picked up after it', `${KEY}.`],
  ['a space got into the middle', `${KEY.slice(0, 20)} ${KEY.slice(20)}`],
  ['the web-safe spelling of base64', base64(32).slice(0, 40) + '-_c='],
  ['one byte short', base64(31)],
  ['one byte long', base64(33)],
  ['twice as long', base64(64)],
  ['a second spelling of a real key', KEY_OTHER_SPELLING],
  ['extremely long', 'A'.repeat(6_000)],
];

class FakeTransport implements EngineTransport {
  sent: string[] = [];
  started = false;
  constructor(
    public channel: string,
    public onMessage: (ct: string) => void
  ) {}
  start() {
    this.started = true;
  }
  publish(ct: string) {
    this.sent.push(ct);
  }
  publishStored() {}
  close() {}
}

let created: FakeTransport[];
let restore: () => void;
const transportFor = (secret: string) => created.find((t) => t.channel === channelId(secret));

const savedIds = () => (saveList as jest.Mock).mock.calls.map(([l]) => (l as GroceryList).id);

function shared(name: string, secret: string): GroceryList {
  const l = makeList(name);
  l.items = [makeItem('Milk')];
  l.shareIdentity = { secret, createdAt: Date.now() };
  return l;
}

beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ['Date'] });
  created = [];
  restore = __setTransportFactory((channel, onMessage) => {
    const t = new FakeTransport(channel, onMessage);
    created.push(t);
    return t;
  });
  useListsStore.setState({ lists: [], hydrated: true });
  useKitsStore.setState({ kits: [], hydrated: true });
  (saveList as jest.Mock).mockClear();
  clearLog();
});
afterEach(() => {
  try {
    stopSyncEngine();
  } finally {
    restore();
    jest.useRealTimers();
  }
});

describe('every link that ever shipped still pairs', () => {
  // A few keys, so ones containing + / and = are covered.
  const keys = [KEY, ...Array.from({ length: 40 }, () => newSecret())];

  test('web links (1.0.13 and later)', () => {
    for (const k of keys)
      expect(
        parseShareLink(`https://joshapproved.com/join/grocery-list/#?s=${encodeURIComponent(k)}`)
      ).toBe(k);
  });

  test('app links (1.0.0 to 1.0.12)', () => {
    for (const k of keys)
      expect(parseShareLink(`grocerylist://join?s=${encodeURIComponent(k)}`)).toBe(k);
  });

  test('whatever this version sends', () => {
    for (const k of [...keys, makeShareIdentity().secret])
      expect(parseShareLink(buildShareLink(k))).toBe(k);
  });

  test('a link a chat app added its own extras to', () => {
    const s = encodeURIComponent(KEY);
    expect(parseShareLink(`https://joshapproved.com/join/grocery-list/?utm_source=x#?s=${s}`)).toBe(KEY);
    expect(parseShareLink(`https://joshapproved.com/join/grocery-list/#?s=${s}&utm_source=x`)).toBe(KEY);
  });

  test('joining with a real key adds one shared list, saves it, and opens its channel', () => {
    startSyncEngine();
    const id = useListsStore.getState().joinShared(KEY);
    expect(useListsStore.getState().lists.map((l) => l.id)).toEqual([id]);
    expect(savedIds()).toContain(id);
    expect(transportFor(KEY)?.started).toBe(true);
    // Tapping the same link again opens the same list.
    expect(useListsStore.getState().joinShared(KEY)).toBe(id);
    expect(useListsStore.getState().lists).toHaveLength(1);
  });
});

describe('a damaged link', () => {
  // With a full stop after it the key itself is whole: see share.test.ts.
  test.each(DAMAGED.filter(([, bad]) => !bad.startsWith(KEY)))('is not read as a share link: %s', (_label, bad) => {
    expect(parseShareLink(`https://joshapproved.com/join/grocery-list/#?s=${encodeURIComponent(bad)}`)).toBeNull();
    expect(parseShareLink(`grocerylist://join?s=${encodeURIComponent(bad)}`)).toBeNull();
  });

  // The store is the last door, whoever calls it.
  test.each(DAMAGED)('adds no list and saves nothing: %s', (_label, bad) => {
    const mine = shared('Weekly shop', newSecret());
    useListsStore.setState({ lists: [mine], hydrated: true });
    startSyncEngine();

    let id: unknown;
    expect(() => {
      id = useListsStore.getState().joinShared(bad);
    }).not.toThrow();

    expect(id).toBeFalsy();
    expect(useListsStore.getState().lists).toEqual([mine]);
    expect(savedIds()).toEqual([]);
  });

  test('leaves the other lists saving and syncing', () => {
    const secret = newSecret();
    const mine = shared('Weekly shop', secret);
    useListsStore.setState({ lists: [mine], hydrated: true });
    startSyncEngine();
    try {
      useListsStore.getState().joinShared('this-is-not-a-real-key');
    } catch {
      /* covered above; what matters here is what happens next */
    }

    // The person carries on: ticks something, then the app goes to the background.
    expect(() =>
      useListsStore.getState().setChecked(mine.id, mine.items[0].id, true)
    ).not.toThrow();
    expect(savedIds()).toContain(mine.id);
    jest.advanceTimersByTime(700);
    const last = transportFor(secret)?.sent.at(-1);
    expect(JSON.parse(open(secret, last as string) as string).items[0].checked).toBe(true);
  });
});

describe('a key already in use', () => {
  test.each([
    ['shorter than ours', base64(30)],
    ['much shorter', base64(3)],
    ['longer than ours', base64(64)],
    ['spelled another way', KEY_OTHER_SPELLING],
  ])('keeps its list shared and syncing: %s', (_label, key) => {
    const mine = shared('Weekly shop', key);
    useListsStore.setState({ lists: [mine], hydrated: true });
    startSyncEngine();
    const t = transportFor(key)!;
    expect(t.started).toBe(true);

    useListsStore.getState().addItem(mine.id, 'Bread');
    jest.advanceTimersByTime(700);
    const sent = JSON.parse(open(key, t.sent.at(-1)!)!) as GroceryList;
    expect(sent.items.map((it) => it.name)).toEqual(['Milk', 'Bread']);

    t.onMessage(seal(key, JSON.stringify({ ...sent, id: 'theirs', items: [...sent.items, makeItem('Butter')] })));
    const here = useListsStore.getState().lists[0];
    expect(here.items.map((it) => it.name)).toEqual(['Milk', 'Bread', 'Butter']);
    expect(here.shareIdentity).toEqual(mine.shareIdentity);

    // Sharing it again hands out the same key, not a new one the partner lacks.
    expect(useListsStore.getState().shareList(mine.id)).toBe(key);
  });
});

describe('a damaged key already in the store', () => {
  const first = newSecret();
  const last = newSecret();
  const boot = (bad: string) => {
    useListsStore.setState({
      lists: [shared('First', first), shared('Damaged', bad), shared('Last', last)],
      hydrated: true,
    });
    startSyncEngine();
  };

  test.each([
    ['not base64', 'this-is-not-a-real-key'],
    ['the last character is missing', KEY.slice(0, -1)],
    ['not text at all', 5 as unknown as string],
  ])('every other shared list still connects: %s', (_label, bad) => {
    expect(() => boot(bad)).not.toThrow();
    expect(transportFor(first)?.started).toBe(true);
    expect(transportFor(last)?.started).toBe(true);
  });

  test('edits to the other lists still go out, and messages still come in', () => {
    try {
      boot('this-is-not-a-real-key');
    } catch {
      /* covered above */
    }
    const list = useListsStore.getState().lists.find((l) => l.name === 'Last')!;
    expect(() => useListsStore.getState().addItem(list.id, 'Bread')).not.toThrow();
    jest.advanceTimersByTime(700);
    const t = transportFor(last);
    const sent = (t?.sent ?? []).map((ct) => JSON.parse(open(last, ct) as string));
    expect(sent.some((m) => m.items?.some((it: { name: string }) => it.name === 'Bread'))).toBe(true);

    const remote = { ...list, id: 'theirs', items: [...list.items, makeItem('Butter')] };
    t!.onMessage(seal(last, JSON.stringify(remote)));
    const names = useListsStore.getState().lists.find((l) => l.id === list.id)!.items.map((i) => i.name);
    expect(names).toEqual(expect.arrayContaining(['Bread', 'Butter']));
  });

  test('going to the background does not throw', () => {
    try {
      boot('this-is-not-a-real-key');
    } catch {
      /* covered above */
    }
    expect(() => flushSyncEngine()).not.toThrow();
  });

  test('the damaged key is never written to the diagnostic log', () => {
    try {
      boot('this-is-not-a-real-key');
    } catch {
      /* covered above */
    }
    expect(serializeCurrent()).not.toContain('this-is-not-a-real-key');
  });
});
