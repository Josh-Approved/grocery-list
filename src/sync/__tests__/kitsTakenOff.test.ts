/**
 * What others get to hear about a kit that is no longer on their list: that it
 * is gone, and not what was in it. Phones of this version and of 1.0.15.
 */
import { sqlite as mockSqlite, usePhones, World, at, join, kitOn, share, takeOff, type Phone } from '../testPhones';

jest.mock('expo-sqlite', () => ({ openDatabaseAsync: () => mockSqlite.openDatabaseAsync() }));
jest.mock('../transport', () => ({ DropBoxTransport: class {} }));
jest.mock('../../../qa/compat/phone-1.0.15/sync/transport', () => ({ DropBoxTransport: class {} }));
usePhones();

const WEEK = 7 * 24 * 3600 * 1000;
const onDisk = (p: Phone) => JSON.stringify(p.disk.rows(`SELECT * FROM ${p.old ? 'kits' : 'placed_kits'}`));

describe.each([['this version', false], ['1.0.15', true]])('the others are on %s', (_n, old) => {
  async function pair() {
    const w = new World();
    const ana = await w.phone('ana');
    const ben = await w.phone('ben', { old });
    const secret = share(ana, 'Home');
    join(ben, secret);
    const key = kitOn(ana, 'Tacos', 'Home');
    await w.pass();
    return { w, ana, ben, secret, key };
  }

  test('someone who joins later never gets what was in it', async () => {
    const { w, ana, ben, secret, key } = await pair();
    ben.offline();
    ana.do(() => {
      ana.K.addKitItem(key, 'Surprise gift', 'en', 'Pantry');
      ana.K.moveKit(key, '');
    });
    await w.pass(WEEK);
    await ana.restart();
    const dan = await w.phone('dan', { old });
    join(dan, secret);
    await w.pass();
    expect(dan.shown()).toEqual([]);
    expect(onDisk(dan)).not.toContain('Surprise gift');
    expect(ana.shown()).toEqual(['me: Tacos']);
    expect(JSON.stringify(ana.kit('me: Tacos').items)).toContain('Surprise gift');
  });

  test('one deleted before the update goes out without it too', async () => {
    const w = new World();
    const ana = await w.phone('ana', { old: true });
    const secret = share(ana, 'Home');
    kitOn(ana, 'Tacos', undefined, ['Surprise gift']);
    ana.offline();
    ana.do(() => ana.K.deleteKit(ana.liveKits()[0].id));
    await w.pass();
    await ana.close();
    ana.old = false;
    ana.online = true;
    await ana.open();
    await w.pass();
    const dan = await w.phone('dan', { old });
    join(dan, secret);
    await w.pass();
    expect(dan.shown()).toEqual([]);
    expect(onDisk(dan)).not.toContain('Surprise gift');
  });

  test('it is gone for them, no empty kit shows, and they keep working', async () => {
    const { w, ana, ben, key } = await pair();
    ana.do(() => ana.K.deleteKit(key));
    await w.pass();
    expect(ben.shown()).toEqual([]);
    await ben.restart();
    await w.pass();
    expect(ben.shown()).toEqual([]);
    ben.do(() => ben.L.addItem(ben.list('Home').id, 'Milk', 'en', 'Dairy'));
    kitOn(ben, 'Soup', 'Home');
    await w.pass();
    expect(ana.items('Home')).toEqual(['Milk x1']);
    expect(ana.shown()).toEqual(['Home: Soup']);
  });

  test('Undo brings all of it back, for everyone', async () => {
    const { w, ana, ben, key } = await pair();
    ana.do(() => ana.K.deleteKit(key));
    await w.pass();
    ana.do(() => ana.K.restoreKit(key));
    await w.pass();
    for (const p of [ana, ben]) {
      expect(p.liveKits().map((k) => [k.name, k.items.map((i: any) => i.name)])).toEqual([['Tacos', ['Salsa']]]);
    }
  });

  test('changed by somebody who had not heard yet: it is back for everyone, whole', async () => {
    const { w, ana, ben, secret, key } = await pair();
    ben.offline();
    ana.do(() => ana.K.deleteKit(key));
    await w.pass();
    ben.do(() => ben.K.addKitItem(ben.key(ben.liveKits()[0]), 'Lime', 'en', 'Produce'));
    await w.pass();
    // Somebody new only ever saw that it was deleted.
    const dan = await w.phone('dan', { old });
    join(dan, secret);
    await w.pass();
    ben.back();
    await w.pass();
    for (const p of [ana, ben, dan]) {
      expect(p.liveKits().map((k) => [k.name, k.items.map((i: any) => i.name).sort()])).toEqual([['Tacos', ['Lime', 'Salsa']]]);
    }
  });
});

test('a kit on two lists, taken off one: the other list keeps it, whole', async () => {
  const w = new World();
  const ana = await w.phone('ana', { old: true });
  const ben = await w.phone('ben', { old: true });
  const cam = await w.phone('cam');
  const home = share(ana, 'Home');
  join(ben, home);
  join(ben, share(ana, 'Work'));
  join(cam, home);
  kitOn(ana, 'Tacos');
  await w.pass();
  await ana.update();
  await w.pass();
  takeOff(ana, 'Work', 'Tacos');
  await w.pass(60_000);
  // Ben's phone, on both lists, passes on that it was deleted.
  expect(at(ana, 'Home').map((k) => k.name)).toEqual(['Tacos']);
  expect(cam.liveKits().map((k) => [k.name, k.items.length])).toEqual([['Tacos', 1]]);
});

test('changed under its old id while it got a new one: the change is on the list, and the two are separate', async () => {
  const w = new World();
  const ana = await w.phone('ana', { old: true });
  const ben = await w.phone('ben', { old: true });
  join(ben, share(ana, 'Home'));
  join(ben, share(ana, 'Work'));
  kitOn(ana, 'Tacos');
  await w.pass();
  await ana.update();
  await ben.update();
  await w.pass();
  ben.offline();
  takeOff(ana, 'Home', 'Tacos');
  await w.pass();
  ben.do(() => ben.K.addKitItem(ben.key(at(ben, 'Work')[0]), 'Lime', 'en', 'Produce'));
  await w.pass();
  ben.back();
  await w.pass();
  for (const p of [ana, ben]) {
    expect(at(p, 'Work').some((k) => k.items.some((i: any) => i.name === 'Lime'))).toBe(true);
  }
  // Changing one of them changes no other.
  const keys = at(ana, 'Work').map((k) => ana.key(k));
  for (const [n, key] of keys.entries()) {
    ana.do(() => ana.K.renameKit(key, `Tacos ${n}`));
    await w.pass();
  }
  expect(at(ben, 'Work').map((k) => k.name).sort()).toEqual(keys.map((_, n) => `Tacos ${n}`));
});

test('changed just before that, and heard of just after: the change is on the list, with a phone on 1.0.15 on both', async () => {
  const w = new World();
  const ana = await w.phone('ana', { old: true });
  const ben = await w.phone('ben');
  const cam = await w.phone('cam', { old: true });
  const home = share(ana, 'Home');
  const work = share(ana, 'Work');
  join(cam, home);
  join(cam, work);
  join(ben, work);
  kitOn(ana, 'Tacos');
  await w.pass();
  await ana.update();
  await w.pass();
  ben.offline();
  ben.do(() => ben.K.setKitItemQuantity(ben.key(at(ben, 'Work')[0]), at(ben, 'Work')[0].items[0].id, 4));
  await w.pass(5000);
  takeOff(ana, 'Home', 'Tacos');
  await w.pass();
  ben.back();
  await w.pass();
  for (const p of [ana, ben, cam]) {
    expect(p.liveKits().filter((k) => k.place !== '').flatMap((k) => k.items.map((i: any) => i.quantity))).toContain(4);
  }
  expect(at(ana, 'Work')).toHaveLength(1);
});

// Seed 1500488 of the household test, step by step. What was in a deleted kit isn't
// sent, so a note that reached nobody before that is only with whoever wrote it.
describe('a note reaches nobody, the kit is deleted, and a later change by somebody else brings it back', () => {
  async function broughtBack(leaves: boolean) {
    const w = new World();
    const ana = await w.phone('ana');
    const ben = await w.phone('ben', { old: true });
    const cam = await w.phone('cam');
    const secret = share(ana, 'Home');
    for (const p of [ben, cam]) join(p, secret);
    await w.pass();
    kitOn(ana, 'Tacos', 'Home', ['Salsa']);
    await w.pass();
    const kit = (p: Phone) => at(p, 'Home', 'Tacos')[0];
    cam.offline();
    const line = ben.subs.get(ben.app.crypto.channelId(secret))!;
    const { onMessage } = line;
    line.onMessage = () => {}; // a message that gets lost on the way
    ana.do(() => ana.K.setKitItemNote(ana.key(kit(ana)), kit(ana).items[0].id, 'the hot one'));
    await w.pass();
    line.onMessage = onMessage;
    expect(ben.liveKits()[0].items[0].note).toBeUndefined();
    ben.do(() => ben.K.deleteKit(ben.liveKits()[0].id));
    await w.pass();
    expect(ana.shown()).toEqual([]); // gone for her too, note and all
    if (leaves) ana.do(() => ana.L.deleteList(ana.list('Home').id));
    await w.pass();
    cam.do(() => cam.K.addKitItem(cam.key(kit(cam)), 'Lime', 'en', 'Produce'));
    cam.back();
    await w.pass();
    expect(ben.liveKits()).toHaveLength(1);
    return Object.fromEntries(kit(cam).items.map((it: any) => [it.name, it.note]));
  }

  test('whoever wrote it is on the list: the note is back too', async () => {
    expect(await broughtBack(false)).toEqual({ Salsa: 'the hot one', Lime: undefined });
  });

  test('they had left the list by then: the kit is back as the others knew it', async () => {
    expect(await broughtBack(true)).toEqual({ Salsa: undefined, Lime: undefined });
  });
});
