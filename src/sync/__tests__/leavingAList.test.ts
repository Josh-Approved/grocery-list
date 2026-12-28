/**
 * What somebody did just before deleting a shared list from their phone still
 * reaches the others, and then that list is really gone from the phone.
 */
import { sqlite as mockSqlite, usePhones, World, at, join, kitOn, share, takeOff, type Phone } from '../testPhones';

jest.mock('expo-sqlite', () => ({ openDatabaseAsync: () => mockSqlite.openDatabaseAsync() }));
jest.mock('../transport', () => ({ DropBoxTransport: class {} }));
jest.mock('../../../qa/compat/phone-1.0.15/sync/transport', () => ({ DropBoxTransport: class {} }));
usePhones();

const DAY = 24 * 3600 * 1000;
const names = (p: Phone) => p.liveKits().map((k) => k.name).sort();
const leave = (p: Phone, name: string) => p.do(() => p.L.deleteList(p.list(name).id));
const waiting = (p: Phone) => String(p.disk.rows("SELECT v FROM sync_meta WHERE k = 'leavingLists'")[0]?.v ?? '');

async function pair(old = false) {
  const w = new World();
  const ana = await w.phone('ana');
  const ben = await w.phone('ben', { old });
  const secret = share(ana, 'Home');
  join(ben, secret);
  const key = kitOn(ana, 'Tacos', 'Home');
  await w.pass();
  return { w, ana, ben, secret, key };
}
/** Without a connection: take the kit off, add an item, delete the list. */
async function doThingsAndLeave({ w, ana, key }: Awaited<ReturnType<typeof pair>>) {
  ana.offline();
  await w.pass();
  ana.do(() => ana.L.addItem(ana.list('Home').id, 'Milk', 'en', 'Dairy'));
  ana.do(() => ana.K.deleteKit(key));
  leave(ana, 'Home');
  await w.pass();
}

describe.each([['this version', false], ['1.0.15', true]])('the others are on %s', (_n, old) => {
  test('taking a kit off and deleting the list at once: the kit is gone for them too', async () => {
    const { w, ana, ben, key } = await pair(old);
    ana.do(() => {
      ana.K.deleteKit(key);
      ana.L.deleteList(ana.L.lists[0].id);
    });
    await w.pass();
    expect(names(ben)).toEqual([]);
    expect(ana.L.lists).toEqual([]);
  });

  test('done without a connection, it goes out when there is one', async () => {
    const all = await pair(old);
    await doThingsAndLeave(all);
    const { w, ana, ben } = all;
    expect(names(ben)).toEqual(['Tacos']);
    ana.back();
    await w.pass();
    expect(names(ben)).toEqual([]);
    expect(ben.items('Home')).toEqual(['Milk x1']);
  });

  test('also when the app was closed or killed in between', async () => {
    for (const kill of [false, true]) {
      const all = await pair(old);
      await doThingsAndLeave(all);
      const { w, ana, ben } = all;
      await ana.restart(kill);
      await w.pass(DAY);
      await ana.restart(kill);
      expect(ana.L.lists).toEqual([]);
      ana.back();
      await w.pass();
      expect(names(ben)).toEqual([]);
      expect(ben.items('Home')).toEqual(['Milk x1']);
    }
  });
});

test('once it has gone out nothing of the list is left, its key neither', async () => {
  const all = await pair();
  await doThingsAndLeave(all);
  const { w, ana, secret } = all;
  expect(waiting(ana)).toContain(secret);
  ana.back();
  await w.pass();
  expect(waiting(ana)).toBe('');
  expect(ana.subs.size).toBe(0);
  const before = w.wire.length;
  await ana.restart();
  await w.pass();
  expect(w.wire).toHaveLength(before);
});

test('what others do meanwhile is not taken in, and the list does not come back', async () => {
  const all = await pair();
  await doThingsAndLeave(all);
  const { w, ana, ben } = all;
  ben.do(() => ben.L.addItem(ben.list('Home').id, 'Bread', 'en', 'Bakery'));
  kitOn(ben, 'Soup', 'Home');
  await w.pass();
  ana.back();
  await w.pass();
  await ana.restart();
  await w.pass();
  expect(ana.L.lists).toEqual([]);
  expect(ana.liveKits()).toEqual([]);
  expect(ben.items('Home')).toEqual(['Bread x1', 'Milk x1']);
  expect(names(ben)).toEqual(['Soup']);
});

test('after 14 days it is given up, and the key goes', async () => {
  const all = await pair();
  await doThingsAndLeave(all);
  const { w, ana, ben, secret } = all;
  await w.pass(13 * DAY);
  await ana.restart();
  expect(waiting(ana)).toContain(secret);
  await w.pass(1.1 * DAY);
  await ana.restart();
  expect(waiting(ana)).toBe('');
  ana.back();
  await w.pass();
  expect(names(ben)).toEqual(['Tacos']);
});

test('also while the app stays open, and with a clock that was ahead', async () => {
  const all = await pair();
  all.ana.skew = 400 * DAY;
  await doThingsAndLeave(all);
  const { w, ana, ben } = all;
  ana.skew = 0;
  await ana.restart();
  await w.pass(15 * DAY);
  ana.back();
  await w.pass();
  expect(waiting(ana)).toBe('');
  expect(names(ben)).toEqual(['Tacos']);
});

test.each([[false], [true]])('joining the list again before it went out: nothing is lost (restarted: %s)', async (restarted) => {
  const all = await pair();
  await doThingsAndLeave(all);
  const { w, ana, ben, secret } = all;
  if (restarted) await ana.restart(true);
  join(ana, secret);
  await w.pass();
  ana.back();
  await w.pass();
  await ana.restart();
  await w.pass();
  expect(waiting(ana)).toBe('');
  expect(ana.L.lists).toHaveLength(1);
  for (const p of [ana, ben]) {
    expect(p.items('Home')).toEqual(['Milk x1']);
    expect(names(p)).toEqual([]);
  }
});

test('taken off one list, then the other one left as well, all offline: people on that other list keep the kit', async () => {
  const w = new World();
  const ana = await w.phone('ana', { old: true });
  const ben = await w.phone('ben', { old: true }); // on 1.0.15, on both lists
  const cam = await w.phone('cam', { old: true });
  const home = share(ana, 'Home');
  join(ben, home);
  join(ben, share(ana, 'Work'));
  join(cam, home);
  kitOn(ana, 'Tacos');
  await w.pass();
  await ana.update();
  await cam.update();
  await w.pass();
  ana.offline();
  takeOff(ana, 'Work', 'Tacos');
  await w.pass(60_000);
  leave(ana, 'Home');
  await w.pass(60_000);
  await ana.restart(true);
  ana.back();
  await w.pass(60_000);
  expect(names(cam)).toEqual(['Tacos']);
});

test('a list left with many kits: one of them, changed later, is there once', async () => {
  const { w, ana, secret } = await pair();
  ana.do(() => ana.L.createList('Mine'));
  w.inject(secret, { _sync: 'kits', kits: Array.from({ length: 5000 }, (_, i) => ({ id: `x${i}`, name: `Kit ${i}`, items: [] })) }, ana.app.crypto);
  await w.pass();
  leave(ana, 'Home');
  await w.pass();
  await ana.restart();
  ana.do(() => ana.K.renameKit(ana.key(ana.kit('me: Tacos')), 'Best tacos'));
  await w.pass();
  await ana.restart();
  expect(names(ana).filter((n) => /tacos/i.test(n))).toEqual(['Best tacos']);
  expect(at(ana, 'Mine')).toEqual([]);
});

describe('sent days later', () => {
  const buy = (p: Phone, ...items: string[]) =>
    p.do(() => {
      for (const n of items) p.L.setChecked(p.list('Home').id, p.item('Home', n).id, true);
      p.L.clearChecked(p.list('Home').id);
    });
  async function two(...items: string[]) {
    const w = new World();
    const ana = await w.phone('ana');
    const ben = await w.phone('ben');
    const secret = share(ana, 'Home');
    join(ben, secret);
    for (const i of items) ana.do(() => ana.L.addItem(ana.list('Home').id, i, 'en', 'Other'));
    await w.pass();
    return { w, ana, ben, secret };
  }
  /** Ben opens the app now and then, for as long as a relay may keep a copy. */
  async function weeks(w: World, ben: Phone) {
    for (let d = 0; d < 24; d++) {
      await w.pass(DAY);
      await ben.restart();
      await w.pass();
    }
  }

  test.each([[2, 12, false], [2, 12, true], [25, 1, false], [16, 13, true]])(
    'what the others bought stays gone (deleted %i days after the last contact, sent %i days later, restarted: %s)',
    async (before, after, restarted) => {
      const { w, ana, ben } = await two('Milk', 'Bread', 'Rice');
      ana.offline();
      await w.pass(DAY);
      buy(ben, 'Milk', 'Bread');
      await w.pass((before - 1) * DAY);
      ana.do(() => {
        // One of them she changes, not knowing that it has been bought.
        ana.L.setQuantity(ana.list('Home').id, ana.item('Home', 'Bread').id, 3);
        ana.L.setChecked(ana.list('Home').id, ana.item('Home', 'Rice').id, true);
        ana.L.addItem(ana.list('Home').id, 'Eggs', 'en', 'Other');
      });
      leave(ana, 'Home');
      await w.pass(after * DAY);
      await ben.restart();
      if (restarted) await ana.restart(true);
      ana.back();
      await w.pass();
      expect(waiting(ana)).toBe('');
      expect(ana.L.lists).toEqual([]);
      expect(ben.items('Home')).toEqual(['Eggs x1', 'Rice x1 done']);
      await weeks(w, ben);
      expect(ben.items('Home')).toEqual(['Eggs x1', 'Rice x1 done']);
    }
  );

  test('someone who joins from it weeks later gets no old items either', async () => {
    const { w, ana, ben, secret } = await two('Milk', 'Rice');
    ana.offline();
    buy(ben, 'Milk');
    await w.pass(10 * DAY);
    leave(ana, 'Home');
    await w.pass(10 * DAY);
    ana.back();
    await w.pass();
    await weeks(w, ben);
    const cam = await w.phone('cam');
    join(cam, secret);
    await w.pass();
    expect(cam.items('Home')).toEqual(['Rice x1']);
  });

  test('connected for a moment only, before it is known what the others have: nothing old goes out', async () => {
    const { w, ana, ben, secret } = await two('Milk');
    ana.offline();
    buy(ben, 'Milk');
    await w.pass(20 * DAY);
    await ben.restart();
    ana.back();
    leave(ana, 'Home');
    await w.pass();
    await weeks(w, ben);
    expect(ben.items('Home')).toEqual([]);
    const last = w.sent(ana.app.crypto, secret, 'ana').filter((m) => m.items).at(-1);
    expect(last.items.filter((i: any) => i.name === 'Milk' && !i.deletedAt)).toEqual([]);
  });

  test('nobody else has been on the list: the copy from before stays as it was', async () => {
    const w = new World();
    const ana = await w.phone('ana');
    const secret = share(ana, 'Home');
    ana.do(() => ana.L.addItem(ana.list('Home').id, 'Milk', 'en', 'Other'));
    await w.pass();
    ana.offline();
    leave(ana, 'Home');
    await w.pass(DAY);
    ana.back();
    await w.pass();
    expect(waiting(ana)).toBe('');
    const ben = await w.phone('ben');
    join(ben, secret);
    await w.pass();
    expect(ben.items('Home')).toEqual(['Milk x1']);
  });
});
