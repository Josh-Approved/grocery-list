/** Undo on a list item takes back what the person did, and nothing somebody else
 *  has done to it since. Whole phones (testPhones.ts). */
import { sqlite as mockSqlite, usePhones, World, at, join, kitOn, share, type Phone } from '../testPhones';

jest.mock('expo-sqlite', () => ({ openDatabaseAsync: () => mockSqlite.openDatabaseAsync() }));
jest.mock('../transport', () => ({ DropBoxTransport: class {} }));
jest.mock('../../../qa/compat/phone-1.0.15/sync/transport', () => ({ DropBoxTransport: class {} }));
usePhones();

const K = (p: Phone, name: string, list = 'Home') => at(p, list, name)[0];
async function two(kit = ['Salsa', 'Beef']) {
  const w = new World();
  const ana = await w.phone('ana');
  const ben = await w.phone('ben');
  join(ben, share(ana, 'Home'));
  join(ben, share(ana, 'Work'));
  await w.pass();
  kitOn(ana, 'Tacos', 'Home', kit);
  await w.pass();
  return { w, ana, ben };
}

test('Ana deletes an item that Ben has just changed, and undoes it: his change stays', async () => {
  const { w, ana, ben } = await two();
  ana.do(() => ana.L.addItem(ana.list('Home').id, 'Milk', 'en', 'Dairy'));
  await w.pass();
  const snap = { ...ana.item('Home', 'Milk') };
  ana.do(() => ana.L.deleteItem(ana.list('Home').id, snap.id));
  ben.do(() => { ben.L.setQuantity(ben.list('Home').id, snap.id, 4); ben.L.setNote(ben.list('Home').id, snap.id, 'oat, not cow'); });
  await w.pass(1500);
  expect(ana.items('Home')).toEqual(['Milk x4 (oat, not cow)']); // she sees his change, and Undo is still on screen
  ana.do(() => ana.L.restoreItems(ana.list('Home').id, [snap]));
  await w.pass();
  expect([ana.items('Home'), ben.items('Home')]).toEqual(Array(2).fill(['Milk x4 (oat, not cow)']));
});

test('a kit brought a crossed-off item back and Ben has changed it since: undoing the kit leaves it', async () => {
  const { w, ana, ben } = await two(['Salsa']);
  ana.do(() => { ana.L.addItem(ana.list('Home').id, 'Salsa', 'en', 'Pantry'); ana.L.setChecked(ana.list('Home').id, ana.item('Home', 'Salsa').id, true); });
  await w.pass();
  let done: any;
  ana.do(() => { done = ana.app.adds.addKitToList(ana.list('Home').id, ana.key(K(ana, 'Tacos'))); });
  await w.pass(1500);
  ben.do(() => { const i = ben.item('Home', 'Salsa'); ben.L.setQuantity(ben.list('Home').id, i.id, 5); ben.L.setNote(ben.list('Home').id, i.id, 'the hot one'); });
  await w.pass(1500);
  ana.do(() => done.undo());
  await w.pass();
  expect(ana.items('Home')).toEqual(ben.items('Home'));
  expect(ana.items('Home')).toEqual(['Salsa x5 (the hot one)']);
});

test('a new row from a kit that Ben has changed since stays when the kit is undone', async () => {
  const { w, ana, ben } = await two(['Salsa']);
  let done: any;
  ana.do(() => { done = ana.app.adds.addKitToList(ana.list('Home').id, ana.key(K(ana, 'Tacos'))); });
  await w.pass(1500);
  ben.do(() => { const i = ben.item('Home', 'Salsa'); ben.L.setQuantity(ben.list('Home').id, i.id, 5); ben.L.setNote(ben.list('Home').id, i.id, 'the hot one'); });
  await w.pass(1500);
  ana.do(() => done.undo());
  await w.pass();
  expect(ben.items('Home')).toEqual(['Salsa x5 (the hot one)']);
});

test('Ana clears what is crossed off and Ben wants one of them again: undoing it leaves his', async () => {
  const { w, ana, ben } = await two();
  const id = ana.list('Home').id;
  for (const n of ['Milk', 'Eggs']) ana.do(() => { ana.L.addItem(id, n, 'en', 'Dairy'); ana.L.setChecked(id, ana.item('Home', n).id, true); });
  await w.pass();
  const milk = ben.item('Home', 'Milk');
  let gone: any;
  ana.do(() => { gone = ana.L.clearChecked(id); });
  await w.pass(1500);
  expect(ben.items('Home')).toEqual([]);
  ben.do(() => ben.L.restoreItems(ben.list('Home').id, [milk]));
  ben.do(() => { ben.L.setChecked(ben.list('Home').id, milk.id, false); ben.L.setQuantity(ben.list('Home').id, milk.id, 2); });
  await w.pass(1500);
  ana.do(() => ana.L.restoreItems(id, gone));
  await w.pass();
  expect(ana.items('Home')).toEqual(['Eggs x1 done', 'Milk x2']);
  expect(ben.items('Home')).toEqual(ana.items('Home'));
});

test('undoing a kit nobody has touched puts the list back as it was', async () => {
  const { w, ana, ben } = await two();
  const id = ana.list('Home').id;
  ana.do(() => { ana.L.addItem(id, 'Salsa', 'en', 'Pantry'); ana.L.setChecked(id, ana.item('Home', 'Salsa').id, true); });
  await w.pass();
  let done: any;
  ana.do(() => { done = ana.app.adds.addKitToList(id, ana.key(K(ana, 'Tacos'))); });
  await w.pass();
  expect(ben.items('Home')).toEqual(['Beef x1', 'Salsa x1']);
  ana.do(() => done.undo());
  await w.pass();
  expect([ana.items('Home'), ben.items('Home')]).toEqual(Array(2).fill(['Salsa x1 done']));
});
