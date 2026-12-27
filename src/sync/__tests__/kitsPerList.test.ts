/**
 * Which kits go out on which list, and what this phone learns from the kits
 * messages it gets. Real engine, real stores, real encryption; the transport is
 * a recording stand-in.
 */

jest.mock('../transport', () => ({ DropBoxTransport: class {}, RELAYS: [] }));
const mockMeta: { [k: string]: string } = {};
const mockSave = { fails: false };
jest.mock('../../store/db', () => ({
  loadAllLists: async () => [],
  loadAllKits: async () => [],
  saveList: async () => {},
  deleteListFromDb: async () => {},
  putTombstone: async () => {},
  saveKit: async () => {
    if (mockSave.fails) throw new Error('disk full');
  },
  saveKits: async () => {
    if (mockSave.fails) throw new Error('disk full');
  },
  removeKitRow: async () => {},
  getSyncMeta: async (k: string) => mockMeta[k] ?? null,
  setSyncMeta: async (k: string, v: string) => void (mockMeta[k] = v),
}));

import { useKitsStore } from '../../store/kits';
import { useListsStore } from '../../store/lists';
import { __setTransportFactory, flushSyncEngine, resyncNow, startSyncEngine, stopSyncEngine } from '../index';
import { channelId, open, seal } from '../crypto';
import { hasOlderPhone, loadPhones, usePhonesStore } from '../phones';
import { makeShareIdentity } from '../share';
import { makeList, type GroceryList } from '../../data/list';
import { makeKit, makeKitItem, type Kit } from '../../data/kit';

const DAY = 24 * 3600 * 1000;
const list = (id: string): GroceryList => ({ ...makeList(id), id, shareIdentity: makeShareIdentity() });
const A = list('A');
const B = list('B');
const secret = (l: GroceryList) => l.shareIdentity!.secret;
const kit = (id: string, place?: string): Kit => ({
  ...makeKit(`Kit ${id}`),
  id,
  ...(place ? { place } : {}),
  items: [makeKitItem('Salsa')],
});

interface Wire {
  sent: string[];
  stored: string[];
  hear: (text: string, at?: number, from?: string) => void;
  connect: () => void;
}
let wires: { [channel: string]: Wire };
let restore: () => void;
const wire = (l: GroceryList) => wires[channelId(secret(l))];
const kitsIn = (l: GroceryList, frames: string[]): { v?: number; kits: Kit[] }[] =>
  frames.map((ct) => JSON.parse(open(secret(l), ct)!)).filter((m) => m._sync === 'kits');
const ids = (l: GroceryList, frames = wire(l).stored) => kitsIn(l, frames).at(-1)?.kits.map((k) => k.id).sort();
const clear = () => Object.values(wires).forEach((w) => ((w.sent = []), (w.stored = [])));

beforeEach(() => {
  jest.useFakeTimers();
  wires = {};
  for (const k of Object.keys(mockMeta)) delete mockMeta[k];
  usePhonesStore.setState({ phones: {} });
  restore = __setTransportFactory((channel, onMessage, onReconnect) => {
    const w: Wire = { sent: [], stored: [], hear: onMessage, connect: onReconnect };
    wires[channel] = w;
    return { start() {}, close() {}, publish: (ct) => w.sent.push(ct), publishStored: (ct) => w.stored.push(ct) };
  });
  useListsStore.setState({ lists: [A, B], hydrated: true });
  useKitsStore.setState({ kits: [kit('a', 'A'), kit('b', 'B'), kit('mine')], hydrated: true, home: '' });
});
afterEach(() => {
  stopSyncEngine();
  restore();
  jest.useRealTimers();
});

test('on every way of sending, a list gets its own kits and never a just-you one', () => {
  startSyncEngine();
  const ways: (() => void)[] = [
    () => [A, B].forEach((l) => wire(l).connect()),
    () => [A, B].forEach((l) => wire(l).hear(seal(secret(l), JSON.stringify({ _sync: 'hello' })))),
    () => flushSyncEngine(),
    () => [A, B].forEach((l) => resyncNow(secret(l))),
    () => {
      useKitsStore.getState().renameKit('A/a', `Kit ${Math.random()}`);
      useKitsStore.getState().renameKit('B/b', `Kit ${Math.random()}`);
      jest.advanceTimersByTime(700);
    },
  ];
  for (const send of ways) {
    clear();
    send();
    expect(ids(A)).toEqual(['a']);
    expect(ids(B)).toEqual(['b']);
    for (const l of [A, B]) {
      const everything = [...wire(l).sent, ...wire(l).stored].map((ct) => open(secret(l), ct)).join();
      expect(everything).not.toContain('Kit mine');
      expect(everything).not.toContain('"place"');
    }
  }
});

test('a change to a kit goes to its list only, and to a just-you kit nowhere', () => {
  startSyncEngine();
  [A, B].forEach((l) => wire(l).connect());
  jest.advanceTimersByTime(700);
  clear();
  useKitsStore.getState().renameKit('A/a', 'New name');
  jest.advanceTimersByTime(700);
  expect(kitsIn(A, wire(A).stored)).toHaveLength(1);
  expect(kitsIn(B, wire(B).stored)).toHaveLength(0);
  clear();
  useKitsStore.getState().renameKit('mine', 'Mine still');
  useKitsStore.getState().createKit('Another');
  jest.advanceTimersByTime(700);
  expect([...wire(A).sent, ...wire(B).sent]).toEqual([]);
});

test('with no kits on the list, connecting still replaces what this phone left there before', () => {
  useKitsStore.setState({ kits: [kit('mine')] });
  startSyncEngine();
  wire(A).connect();
  expect(kitsIn(A, wire(A).stored).at(-1)!.kits).toEqual([]);
});

test('a kit taken off a list is told to that list as deleted, without what was in it', async () => {
  startSyncEngine();
  [A, B].forEach((l) => wire(l).connect());
  jest.advanceTimersByTime(700);
  clear();
  useKitsStore.getState().moveKit('A/a', '');
  await jest.advanceTimersByTimeAsync(700);
  const sent = kitsIn(A, wire(A).stored).at(-1)!.kits;
  expect(sent).toEqual([
    { id: 'a', name: '', nameUpdatedAt: 0, items: [], createdAt: expect.any(Number), updatedAt: expect.any(Number), deletedAt: expect.any(Number) },
  ]);
  expect(wire(B).stored).toEqual([]);
  // Here it is all still there, for Undo.
  expect(useKitsStore.getState().getKit('A/a')).toMatchObject({ name: 'Kit a', items: [{ name: 'Salsa' }] });
});

test('that is not told before the kit in its new place is saved', async () => {
  startSyncEngine();
  wire(A).connect();
  await jest.advanceTimersByTimeAsync(700);
  clear();
  mockSave.fails = true;
  useKitsStore.getState().moveKit('A/a', '');
  await jest.advanceTimersByTimeAsync(700);
  flushSyncEngine();
  wire(A).connect();
  resyncNow(secret(A));
  expect(kitsIn(A, [...wire(A).sent, ...wire(A).stored])).toEqual([]);
  mockSave.fails = false;
  useKitsStore.getState().createKit('Another');
  await jest.advanceTimersByTimeAsync(700);
  expect(kitsIn(A, wire(A).stored).at(-1)!.kits).toEqual([expect.objectContaining({ id: 'a', deletedAt: expect.any(Number) })]);
});

test('sharing a list sends none of the kits that are just yours', () => {
  const party = makeList('party');
  useListsStore.setState({ lists: [party] });
  startSyncEngine();
  useListsStore.getState().shareList(party.id);
  const shared = useListsStore.getState().lists[0];
  wire(shared).connect();
  jest.advanceTimersByTime(700);
  expect(ids(shared)).toEqual([]);
});

test('what arrives on one list stays on that list', () => {
  startSyncEngine();
  wire(A).hear(seal(secret(A), JSON.stringify({ _sync: 'kits', kits: [{ ...kit('b'), name: 'Changed' }, kit('new')] })));
  jest.advanceTimersByTime(700);
  expect(useKitsStore.getState().getKit('B/b')!.name).toBe('Kit b');
  expect(ids(A)).toEqual(['a', 'b', 'new']);
  expect(ids(B) ?? []).not.toContain('new');
});

describe('noticing a phone with an older version', () => {
  const now = () => Date.now();
  const older = (l: GroceryList, at = now()) => hasOlderPhone(usePhonesStore.getState().phones, channelId(secret(l)), at);
  const says = (l: GroceryList, phone: string, at: number, v?: number) =>
    wire(l).hear(seal(secret(l), JSON.stringify({ _sync: 'kits', v, kits: [] })), at, phone);

  test('its kits come without the mark ours carry; it stops counting once it has updated', () => {
    startSyncEngine();
    wire(B).connect();
    const { v } = kitsIn(B, wire(B).stored)[0];
    says(A, 'ben', now() - 1000);
    expect(older(A)).toBe(true);
    expect(older(B)).toBe(false);
    says(A, 'ana', now(), v);
    expect(older(A)).toBe(true);
    says(A, 'ben', now(), v);
    expect(older(A)).toBe(false);
    says(A, 'ben', now() - 5000); // an old deposit that arrives late
    expect(older(A)).toBe(false);
  });

  test('it is remembered over a restart, and forgotten with the list or after 90 days', async () => {
    startSyncEngine();
    says(A, 'ben', now());
    usePhonesStore.setState({ phones: {} });
    await loadPhones();
    expect(older(A)).toBe(true);
    expect(older(A, now() + 91 * DAY)).toBe(false);
    useListsStore.getState().deleteList('A');
    expect(older(A)).toBe(false);
    usePhonesStore.setState({ phones: {} });
    await loadPhones();
    expect(older(A)).toBe(false);
  });

  test('a damaged note about phones does no harm', async () => {
    for (const saved of ['', 'null', '5', '{"x":null}', '{"x":{"y":null}}', '{"x":{"y":{"at":"z"}}}']) {
      mockMeta.phones = saved;
      await loadPhones();
    }
    expect(usePhonesStore.getState().phones).toEqual({});
  });
});
