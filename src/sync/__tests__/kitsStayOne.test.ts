/**
 * A kit that is on two shared lists since update day, taken off one of them by one
 * person and changed by another who hasn't heard of that. It gets a new id then
 * (reissue in store/kits.ts), and has to stay one kit, with everything in it.
 */
import { sqlite as mockSqlite, usePhones, World, at, join, kitOn, share, type Phone } from '../testPhones';

jest.mock('expo-sqlite', () => ({ openDatabaseAsync: () => mockSqlite.openDatabaseAsync() }));
jest.mock('../transport', () => ({ DropBoxTransport: class {} }));
jest.mock('../../../qa/compat/phone-1.0.15/sync/transport', () => ({ DropBoxTransport: class {} }));
usePhones();

const K = (p: Phone, list: string) => at(p, list, 'Tacos');
const names = (k: any) => k.items.filter((i: any) => i.deletedAt == null).map((i: any) => i.name).sort();
/** Two people, two lists, updated: the kit is on each list under one id. */
async function couple() {
  const w = new World();
  const ana = await w.phone('ana', { old: true });
  const ben = await w.phone('ben', { old: true });
  const home = share(ana, 'Home');
  join(ben, home);
  join(ben, share(ana, 'Work'));
  await w.pass();
  kitOn(ana, 'Tacos', undefined, ['Salsa']);
  await w.pass();
  await ana.update();
  await ben.update();
  await w.pass();
  return { w, ana, ben, home };
}
const offWork = (p: Phone) => p.do(() => p.K.deleteKit(p.key(K(p, 'Work')[0])));
const add = (p: Phone, what: string) => p.do(() => p.K.addKitItem(p.key(K(p, 'Home')[0]), what, 'en', 'Other'));

test.each([[2000], [5000]])('both online, the other one changes it %i ms later', async (ms) => {
  const { w, ana, ben } = await couple();
  offWork(ben);
  await w.pass(ms);
  add(ana, 'Lime');
  await w.pass();
  expect([K(ana, 'Home').map(names), K(ben, 'Home').map(names)]).toEqual(Array(2).fill([['Lime', 'Salsa']]));
});


test('changed without a connection after it was taken off the other list', async () => {
  const { w, ana, ben } = await couple();
  ana.offline();
  offWork(ben);
  await w.pass(60_000);
  add(ana, 'Lime');
  ana.back();
  await w.pass();
  expect([K(ana, 'Home').map(names), K(ben, 'Home').map(names)]).toEqual(Array(2).fill([['Lime', 'Salsa']]));
  // And again, on the kit as it is now.
  add(ben, 'Rice');
  await w.pass();
  expect(K(ana, 'Home').map(names)).toEqual([['Lime', 'Rice', 'Salsa']]);
});

test('changed without a connection before it was taken off', async () => {
  const { w, ana, ben } = await couple();
  ana.offline();
  add(ana, 'Lime');
  await w.pass(60_000);
  offWork(ben);
  await w.pass(1000);
  ana.back();
  await w.pass();
  expect([K(ana, 'Home').map(names), K(ben, 'Home').map(names)]).toEqual(Array(2).fill([['Lime', 'Salsa']]));
});

test('changed under its old id after somebody deleted the new one: it is back, with the change', async () => {
  const { w, ana, ben } = await couple();
  ana.offline();
  offWork(ben);
  await w.pass(1000);
  ben.do(() => ben.K.deleteKit(ben.key(K(ben, 'Home')[0])));
  await w.pass(60_000);
  add(ana, 'Lime');
  ana.back();
  await w.pass();
  expect([K(ana, 'Home').map(names), K(ben, 'Home').map(names)]).toEqual(Array(2).fill([['Lime', 'Salsa']]));
  // Deleted again, it stays deleted.
  ana.do(() => ana.K.deleteKit(ana.key(K(ana, 'Home')[0])));
  await w.pass();
  await ben.restart();
  await w.pass();
  expect([K(ana, 'Home'), K(ben, 'Home')]).toEqual([[], []]);
});

test('changed under its old id before somebody deleted the new one: it stays deleted', async () => {
  const { w, ana, ben } = await couple();
  ana.offline();
  offWork(ben);
  await w.pass(1000);
  add(ana, 'Lime');
  await w.pass(60_000);
  ben.do(() => ben.K.deleteKit(ben.key(K(ben, 'Home')[0])));
  ana.back();
  await w.pass();
  expect([K(ana, 'Home'), K(ben, 'Home')]).toEqual([[], []]);
});

test.each([[false], [true]])('a phone on 1.0.15 changes it meanwhile (on both lists: %s): the change is there for everyone', async (both) => {
  const { w, ana, ben, home } = await couple();
  const old = await w.phone('old', { old: true });
  join(old, home);
  if (both) join(old, ana.list('Work').shareIdentity.secret);
  await w.pass();
  old.offline();
  offWork(ben);
  await w.pass(60_000);
  old.do(() => old.K.addKitItem(old.liveKits().find((k) => k.name === 'Tacos').id, 'Lime', 'en', 'Other'));
  old.back();
  await w.pass();
  for (const p of [ana, ben]) expect(K(p, 'Home').flatMap(names)).toContain('Lime');
  if (!both) expect([K(ana, 'Home').length, K(ben, 'Home').length, old.liveKits().filter((k) => k.name === 'Tacos').length]).toEqual([1, 1, 1]);
});
