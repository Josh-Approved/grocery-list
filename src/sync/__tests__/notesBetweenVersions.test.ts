/**
 * A note somebody wrote stays, also when a phone on 1.0.15 that never saw it
 * changes the same item later. (That version saves an item as a whole.)
 */
import { sqlite as mockSqlite, usePhones, World, join, share } from '../testPhones';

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
