/**
 * One shared list that is on this phone twice. From the next launch there is one
 * entry, and nothing that was on either is lost.
 */
import { sqlite as mockSqlite, usePhones, World, join, kitOn, share, type Phone } from '../../sync/testPhones';

jest.mock('expo-sqlite', () => ({ openDatabaseAsync: () => mockSqlite.openDatabaseAsync() }));
jest.mock('../../sync/transport', () => ({ DropBoxTransport: class {} }));
jest.mock('../../../qa/compat/phone-1.0.15/sync/transport', () => ({ DropBoxTransport: class {} }));
usePhones();

const NAMES = (p: Phone) => p.liveKits().flatMap((k) => k.items.map((i: any) => i.name)).sort();

/** A link that started the app up to 1.0.12: joined while the lists were still
 *  being read, so the list was saved but not shown, and people joined again. */
async function joinTwice(p: Phone, secret: string): Promise<void> {
  await p.do(async () => {
    const reading = p.L.hydrate();
    p.L.joinShared(secret);
    await reading;
  });
  p.do(() => p.L.joinShared(secret));
}
async function twice() {
  const w = new World();
  const ben = await w.phone('ben', { old: true });
  const secret = share(ben, 'Home');
  kitOn(ben, 'Tacos');
  await w.pass();
  const ana = await w.phone('ana', { old: true });
  await joinTwice(ana, secret);
  await w.pass();
  await ana.restart();
  await w.pass();
  expect(ana.L.lists).toHaveLength(2);
  return { w, ana, ben, secret };
}

test('after the update there is one, and a change to its kits reaches the others', async () => {
  const { w, ana, ben } = await twice();
  await ben.update();
  await ana.update();
  await w.pass();
  expect(ana.shown()).toEqual(['Home: Tacos']);
  ana.do(() => ana.K.addKitItem(ana.key(ana.kit('Home: Tacos')), 'Lime', 'en', 'Produce'));
  ana.do(() => ana.L.addItem(ana.list('Home').id, 'Milk', 'en', 'Dairy'));
  await w.pass();
  expect(NAMES(ben)).toEqual(['Lime', 'Salsa']);
  expect(ben.items('Home')).toEqual(['Milk x1']);
  await ana.restart();
  expect(ana.L.lists).toHaveLength(1);
  expect(ana.disk.rows('SELECT id FROM lists')).toHaveLength(1);
});

test('what is only on one of the two is there afterwards', async () => {
  const { w, ana, ben } = await twice();
  ana.offline();
  const [first, second] = ana.L.lists;
  ana.do(() => ana.L.addItem(first.id, 'Milk', 'en', 'Dairy'));
  ana.do(() => ana.L.addItem(second.id, 'Bread', 'en', 'Bakery'));
  ana.do(() => ana.L.renameList(second.id, 'Our shopping'));
  await ana.update();
  expect(ana.L.lists).toHaveLength(1);
  expect(ana.items('Our shopping')).toEqual(['Bread x1', 'Milk x1']);
  ana.back();
  await w.pass();
  expect(ben.items('Our shopping')).toEqual(['Bread x1', 'Milk x1']);
});

test('on a phone that updated while it had two, with a kit changed on each', async () => {
  const { w, ana, ben } = await twice();
  await ben.update();
  // As a version from before this left it: each entry with a copy of its own.
  await ana.update();
  await ana.close();
  const [list] = ana.disk.rows('SELECT * FROM lists');
  const [kit] = ana.disk.rows('SELECT * FROM placed_kits');
  const lime = JSON.stringify([...JSON.parse(String(kit.items)), { id: 'l', name: 'Lime', category: 'Produce', updatedAt: 1 }]);
  ana.disk.exec(`INSERT INTO lists (id, name, nameUpdatedAt, items, categoryOrder, shareIdentity, createdAt, updatedAt)
    SELECT 'second', name, nameUpdatedAt, items, categoryOrder, shareIdentity, createdAt + 1, updatedAt FROM lists WHERE id = '${list.id}'`);
  ana.disk.exec(`INSERT INTO placed_kits (place, id, name, nameUpdatedAt, items, createdAt, updatedAt)
    SELECT 'second', id, name, nameUpdatedAt, '${lime}', createdAt, updatedAt + 5 FROM placed_kits WHERE id = '${kit.id}'`);
  // Stopped before anything is saved: the next launch does it again.
  ana.disk.failOn = /INSERT|DELETE/;
  await ana.open();
  expect(ana.shown()).toEqual(['Home: Tacos']);
  await ana.close(true);
  expect(ana.disk.rows('SELECT id FROM lists')).toHaveLength(2);
  expect(ana.disk.rows('SELECT id FROM placed_kits')).toHaveLength(2);
  ana.disk.failOn = null;
  await ana.open();
  await w.pass();
  expect(NAMES(ana)).toEqual(['Lime', 'Salsa']);
  expect(NAMES(ben)).toEqual(['Lime', 'Salsa']);
  await ana.restart();
  expect(ana.disk.rows('SELECT id FROM lists')).toHaveLength(1);
  expect(ana.disk.rows('SELECT id FROM placed_kits')).toHaveLength(1);
});

test('joining again while the lists could not be read leaves one', async () => {
  const w = new World();
  const ana = await w.phone('ana');
  const secret = share(ana, 'Home');
  kitOn(ana, 'Tacos', 'Home');
  ana.do(() => ana.L.addItem(ana.list('Home').id, 'Milk', 'en', 'Dairy'));
  await w.pass();
  await ana.close();
  ana.disk.failOn = /SELECT \* FROM lists/;
  await ana.open();
  ana.disk.failOn = null;
  join(ana, secret);
  await w.pass();
  await ana.restart();
  await w.pass();
  expect(ana.L.lists).toHaveLength(1);
  expect(ana.items(ana.L.lists[0].name)).toEqual(['Milk x1']);
  expect(ana.liveKits().map((k) => k.name)).toEqual(['Tacos']);
});

test('two lists that are not the same one are left alone', async () => {
  const w = new World();
  const ana = await w.phone('ana');
  share(ana, 'Home');
  share(ana, 'Work');
  ana.do(() => ana.L.createList('Mine'));
  ana.do(() => ana.L.createList('Mine'));
  await w.pass();
  await ana.restart();
  expect(ana.L.lists).toHaveLength(4);
});

test.each([['this version', false], ['1.0.15', true]])(
  'kits that cannot be read for one launch keep changes that were not sent yet (the other on %s)', async (_n, old) => {
    const w = new World();
    const ana = await w.phone('ana');
    const ben = await w.phone('ben', { old });
    join(ben, share(ana, 'Home'));
    const key = kitOn(ana, 'Tacos', 'Home');
    await w.pass();
    ana.offline();
    ana.do(() => ana.K.addKitItem(key, 'Lime', 'en', 'Produce'));
    await w.pass();
    await ana.close();
    ana.disk.failOn = /SELECT \* FROM placed_kits/;
    ana.online = true;
    await ana.open();
    ana.disk.failOn = null;
    await w.pass();
    expect(NAMES(ben)).toEqual(['Salsa']);
    await ana.restart();
    await w.pass();
    expect(NAMES(ana)).toEqual(['Lime', 'Salsa']);
    expect(NAMES(ben)).toEqual(['Lime', 'Salsa']);
  }
);
