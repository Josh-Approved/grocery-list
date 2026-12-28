/**
 * A note somebody wrote stays, also when a phone on 1.0.15 that never saw it
 * changes the same item later. (That version saves an item as a whole.)
 */
import { sqlite as mockSqlite, usePhones, World, join, kitOn, share, type Phone } from '../testPhones';

jest.mock('expo-sqlite', () => ({ openDatabaseAsync: () => mockSqlite.openDatabaseAsync() }));
jest.mock('../transport', () => ({ DropBoxTransport: class {} }));
jest.mock('../../../qa/compat/phone-1.0.15/sync/transport', () => ({ DropBoxTransport: class {} }));
usePhones();

test.each([['2', 2], ['the same number again', 1]])('the other phone sets the number to %s', async (_n, number) => {
  const w = new World();
  const ana = await w.phone('ana');
  const ben = await w.phone('ben', { old: true });
  join(ben, share(ana, 'Home'));
  ana.do(() => ana.L.addItem(ana.list('Home').id, 'Milk', 'en', 'Dairy'));
  await w.pass();
  ben.offline();
  const id = ana.item('Home', 'Milk').id;
  ana.do(() => ana.L.setNote(ana.list('Home').id, id, 'whole, two if it is on offer'));
  await w.pass();
  ana.do(() => ana.L.setQuantity(ana.list('Home').id, id, 3));
  await w.pass();
  ben.do(() => ben.L.setQuantity(ben.list('Home').id, id, number));
  await w.pass();
  ben.back();
  await w.pass();
  for (const p of [ana, ben]) expect(p.items('Home')).toEqual([`Milk x${number} (whole, two if it is on offer)`]);
});

test('a note that was cleared stays cleared when a phone that never saw it changes the number', async () => {
  const w = new World();
  const ana = await w.phone('ana');
  const cam = await w.phone('cam');
  const ben = await w.phone('ben', { old: true });
  const secret = share(ana, 'Home');
  join(ben, secret);
  join(cam, secret);
  ana.do(() => ana.L.addItem(ana.list('Home').id, 'Milk', 'en', 'Dairy'));
  await w.pass();
  const { id } = ana.item('Home', 'Milk');
  ben.offline();
  ana.do(() => ana.L.setNote(ana.list('Home').id, id, 'oat'));
  await w.pass();
  ana.offline();
  ana.do(() => ana.L.setNote(ana.list('Home').id, id, ''));
  await w.pass();
  ben.do(() => ben.L.setQuantity(ben.list('Home').id, id, 2));
  await w.pass();
  cam.offline(); // so that what Ben has reaches Ana by itself
  ben.back();
  await w.pass();
  ana.back();
  await w.pass();
  cam.back();
  await w.pass();
  for (const p of [ana, ben, cam]) expect(p.items('Home')).toEqual(['Milk x2']);
});

describe.each([['a list', false], ['a kit', true]])('two phones set the number in %s in the same instant', (_what, inKit) => {
  test.each([
    'ben, ana, cam',
    'ana, ben, cam',
    'ben 400, ana 400, cam 50, ana 400, ana, cam',
    'cam 400, cam, ben, ana 50, ana 400, ana',
    'ana, ana 50, ben, ana 50, cam 400, cam',
  ])('all of them end up with the same one (their connection comes and goes: %s)', async (order) => {
    const w = new World();
    const ana = await w.phone('ana');
    const cam = await w.phone('cam');
    const ben = await w.phone('ben', { old: true });
    const people = { ana, ben, cam };
    const secret = share(ana, 'Home');
    for (const p of [ben, cam]) join(p, secret);
    if (inKit) kitOn(ana, 'Tacos', 'Home', ['Milk']);
    else ana.do(() => ana.L.addItem(ana.list('Home').id, 'Milk', 'en', 'Dairy'));
    await w.pass();
    const kit = (p: Phone) => p.liveKits().find((k) => k.name === 'Tacos')!;
    const number = (p: Phone) => (inKit ? kit(p).items[0] : p.item('Home', 'Milk')).quantity;
    const set = (p: Phone, n: number) =>
      p.do(() => (inKit ? p.K.setKitItemQuantity(p.key(kit(p)), kit(p).items[0].id, n) : p.L.setQuantity(p.list('Home').id, p.item('Home', 'Milk').id, n)));
    for (const p of [ana, ben]) p.offline();
    set(ana, 3);
    set(ben, 2);
    for (const step of order.split(', ')) {
      const [name, ms] = step.split(' ');
      const p = people[name as 'ana'];
      if (p.online) p.offline();
      else p.back();
      await w.pass(ms ? Number(ms) : 3000);
    }
    for (const p of [ana, ben, cam]) if (!p.online) p.back();
    await w.pass(10_000);
    expect([2, 3]).toContain(number(ana));
    expect([number(ben), number(cam)]).toEqual([number(ana), number(ana)]);
  });
});
