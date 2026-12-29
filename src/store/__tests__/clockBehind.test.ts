/**
 * A phone whose clock goes more than a day behind (a date changed by hand, a
 * clock battery that ran down) and is opened like that. What the person does
 * meanwhile must still stand once the clock is put right and the partner's
 * older copy of the list arrives.
 */
const mockDisk = new Map<string, string>();
const mockMeta = new Map<string, string>();
jest.mock('../../sync/transport', () => ({ DropBoxTransport: class {}, RELAYS: [] }));
jest.mock('../db', () => ({
  loadAllLists: async () => [...mockDisk.values()].map((l) => JSON.parse(l)),
  saveList: async (l: { id: string }) => void mockDisk.set(l.id, JSON.stringify(l)),
  deleteListFromDb: async (id: string) => void mockDisk.delete(id),
  putTombstone: async () => {},
  removeTombstone: async () => {},
  getSyncMeta: async (k: string) => mockMeta.get(k) ?? null,
  setSyncMeta: async (k: string, v: string) => void mockMeta.set(k, v),
}));

import type { GroceryList } from '../../data/list';

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
const T0 = 1_750_000_000_000;

let real = T0;
let offset = 0; // how far the phone's clock is off
// Set before the app's modules load: its clock keeps the function it finds then.
const trueNow = Date.now;
Date.now = () => real + offset;
afterAll(() => {
  Date.now = trueNow;
});

/* eslint-disable @typescript-eslint/no-var-requires */
const { useListsStore } = require('../lists') as typeof import('../lists');
const { _resetForTest: resetClock } = require('../../sync/clock') as typeof import('../../sync/clock');
/* eslint-enable @typescript-eslint/no-var-requires */

const store = () => useListsStore.getState();
const copy = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const saved = () => [...mockDisk.values()];

/** Close the app and open it again: only the disk is kept. */
async function reopen() {
  await store().flushPending();
  resetClock();
  useListsStore.setState({ lists: [], hydrated: false });
  await store().hydrate();
}

async function run(clockBackBy: number) {
  real = T0;
  offset = 0;
  mockDisk.clear();
  mockMeta.clear();
  await reopen();
  const id = store().createList('Groceries');
  store().shareList(id);
  store().addItem(id, 'Milk');
  store().addItem(id, 'Eggs');
  // The partner's copy: the same list as it stands now, Milk and Eggs wanted.
  const partner: GroceryList = copy(store().getList(id)!);
  const itemId = (name: string) => partner.items.find((it) => it.name === name)!.id;

  // The phone's clock goes wrong, and the app is opened.
  real += HOUR;
  offset = -clockBackBy;
  const before = saved();
  await reopen();
  const datesKept = JSON.stringify(saved()) === JSON.stringify(before);
  // The shop is done: Milk deleted, Eggs ticked.
  store().deleteItem(id, itemId('Milk'));
  store().setChecked(id, itemId('Eggs'), true);

  // The clock is put right, and the partner's copy arrives.
  real += HOUR;
  offset = 0;
  await reopen();
  store().mergeRemoteList(copy(partner));
  const list = store().getList(id)!;
  const milk = list.items.find((it) => it.id === itemId('Milk'));
  const eggs = list.items.find((it) => it.id === itemId('Eggs'));
  return {
    datesKept,
    milkDeleted: milk == null || milk.deletedAt != null,
    eggsTicked: eggs?.checked === true,
  };
}

test.each([0, 1.5, 365])(
  'clock %s days behind: what was done meanwhile stands',
  async (days) => {
    expect(await run(days * DAY)).toEqual({ datesKept: true, milkDeleted: true, eggsTicked: true });
  }
);
