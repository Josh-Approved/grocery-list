/**
 * Joining a shared list. The list a link opens is only a stand-in until the real
 * one arrives, so nothing about it may reach the people who already have the
 * list. What the person adds to it in the meantime is theirs, and does.
 *
 * Real stores and clocks, one set per phone (../simHarness).
 */

jest.mock('../../store/db', () => ({
  loadAllLists: jest.fn(async () => []),
  saveList: jest.fn(async () => {}),
  deleteListFromDb: jest.fn(async () => {}),
  putTombstone: jest.fn(async () => {}),
  removeTombstone: jest.fn(async () => {}),
  getSyncMeta: jest.fn(async () => null),
  setSyncMeta: jest.fn(async () => {}),
}));

import {
  type SimDev,
  type SimWorld,
  converge,
  deliver,
  fingerprint,
  installWorldClock,
  makeDev,
  makeWorld,
  on,
  sharedListOf,
} from '../simHarness';

const DAY = 24 * 3600 * 1000;
const world: SimWorld = makeWorld();
let clock: jest.SpyInstance;
beforeAll(() => {
  clock = installWorldClock(world);
});
afterAll(() => clock.mockRestore());

const list = (d: SimDev, secret: string) => sharedListOf(d, secret);
const order = (d: SimDev, secret: string) => list(d, secret).categoryOrder;
const store = (d: SimDev) => d.store.getState();
const join = (d: SimDev, secret: string) => on(d, () => store(d).joinShared(secret))!;
const add = (d: SimDev, secret: string, name: string) => on(d, () => store(d).addItem(list(d, secret).id, name));

/** One person's list, with an aisle of their own and the aisles turned round. */
function owner() {
  const a = makeDev(world, 'a');
  const id = on(a, () => store(a).createList('Weekly shop'));
  on(a, () => store(a).addCategory(id, 'Garden'));
  on(a, () => store(a).reorderAisles(id, [...store(a).getList(id)!.categoryOrder].reverse()));
  on(a, () => store(a).addItem(id, 'Milk'));
  const secret = on(a, () => store(a).shareList(id))!;
  world.now += DAY;
  return { a, secret, theirs: [...order(a, secret)] };
}

describe('joining a shared list', () => {
  test('changes nothing for the person who shared it', () => {
    const { a, secret, theirs } = owner();
    const b = makeDev(world, 'b', 2_000);
    join(b, secret);
    converge([a, b], secret);

    for (const d of [a, b]) {
      expect(order(d, secret)).toEqual(theirs);
      expect(list(d, secret).name).toBe('Weekly shop');
      expect(fingerprint(d, secret)).toBe('milk=1,0');
    }
  });

  test('nor when things are added, ticked and edited before the real list arrives', () => {
    const { a, secret, theirs } = owner();
    const b = makeDev(world, 'b', 2_000);
    const id = join(b, secret);
    add(b, secret, 'Bread');
    add(b, secret, 'Eggs');
    add(b, secret, 'Soap');
    const [bread, eggs, soap] = list(b, secret).items;
    on(b, () => {
      store(b).setChecked(id, bread.id, true);
      store(b).setQuantity(id, eggs.id, 6);
      store(b).deleteItem(id, soap.id);
    });
    converge([a, b], secret);

    for (const d of [a, b]) {
      expect(order(d, secret)).toEqual(theirs);
      expect(fingerprint(d, secret)).toBe('bread=1,1;eggs=6,0;milk=1,0');
    }
  });

  test('nor when the aisles are moved before the real list arrives', () => {
    const { a, secret, theirs } = owner();
    const b = makeDev(world, 'b', 2_000);
    const id = join(b, secret);
    on(b, () => {
      store(b).addCategory(id, 'Pets');
      store(b).addItem(id, 'Cat food', 'en', 'Pets');
    });
    expect(order(b, secret)).toContain('Pets'); // it does work on this phone meanwhile
    converge([a, b], secret);

    for (const d of [a, b]) {
      expect(order(d, secret)).toEqual(theirs);
      expect(fingerprint(d, secret)).toBe('cat food=1,0;milk=1,0');
    }
  });

  test('once the real list is here, moving the aisles counts for everyone', () => {
    const { a, secret, theirs } = owner();
    const b = makeDev(world, 'b', 2_000);
    const id = join(b, secret);
    add(b, secret, 'Bread');
    deliver(a, b, secret);
    const mine = [...theirs].reverse();
    on(b, () => store(b).reorderAisles(id, mine));
    expect(list(b, secret).updatedAt).toBeGreaterThan(world.now); // by this phone's clock
    converge([a, b], secret);
    expect(order(a, secret)).toEqual(mine);
    expect(order(b, secret)).toEqual(mine);
  });

  test('someone who deletes the list and joins again gets it back as it was', () => {
    const { a, secret, theirs } = owner();
    const b = makeDev(world, 'b', 2_000);
    join(b, secret);
    converge([a, b], secret);
    on(a, () => store(a).deleteList(list(a, secret).id));
    world.now += DAY;
    join(a, secret);
    add(a, secret, 'Bread');
    converge([a, b], secret);
    for (const d of [a, b]) {
      expect(order(d, secret)).toEqual(theirs);
      expect(fingerprint(d, secret)).toBe('bread=1,0;milk=1,0');
    }
  });

  test('phones that only have each other still agree, and the latest change to the aisles holds', () => {
    // The person who shared it is out of reach: every phone here has a stand-in.
    const { a, secret, theirs } = owner();
    const b = makeDev(world, 'b', 2_000);
    const c = makeDev(world, 'c', -2_000);
    const id = join(b, secret);
    join(c, secret);
    add(c, secret, 'Bread');
    converge([b, c], secret);
    const first = [...order(b, secret)].sort();
    for (const next of [first, [...first].reverse()]) {
      on(b, () => store(b).reorderAisles(id, next));
      add(c, secret, 'Bread');
      converge([b, c], secret);
      expect(order(b, secret)).toEqual(next);
      expect(order(c, secret)).toEqual(next);
    }
    converge([a, b, c], secret);
    for (const d of [a, b, c]) {
      expect(order(d, secret)).toEqual(theirs);
      expect(fingerprint(d, secret)).toBe('bread=3,0;milk=1,0');
    }
  });

  test('a list that is not shared is dated by the clock, whatever date it had', () => {
    const a = makeDev(world, 'a');
    const id = on(a, () => store(a).createList('Mine'));
    a.store.setState({ lists: store(a).lists.map((l) => ({ ...l, updatedAt: 0 })) });
    on(a, () => store(a).addItem(id, 'Milk'));
    expect(store(a).getList(id)!.updatedAt).toBeGreaterThan(world.now - DAY);
  });
});
