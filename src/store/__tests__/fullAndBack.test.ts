/**
 * Updating on a full phone, stopped at any moment, and going back to 1.0.15 and
 * forward again. Whole phones (sync/testPhones.ts) on a real SQLite.
 */
import { sqlite as mockSqlite, usePhones, World, at, join, kitOn, share, takeOff, type Phone } from '../../sync/testPhones';

jest.mock('expo-sqlite', () => ({ openDatabaseAsync: () => mockSqlite.openDatabaseAsync() }));
jest.mock('../../sync/transport', () => ({ DropBoxTransport: class {} }));
jest.mock('../../../qa/compat/phone-1.0.15/sync/transport', () => ({ DropBoxTransport: class {} }));
usePhones();
import type { FakeSqlite } from '../fakeSqlite';

const DAY = 24 * 3600 * 1000;
const tables = (p: Phone) => p.disk.rows("SELECT name FROM sqlite_master WHERE type = 'table'").map((r) => r.name);
const oldRows = (p: Phone) => p.disk.rows('SELECT * FROM kits ORDER BY id');
const meta = (p: Phone, k: string) => p.disk.rows('SELECT v FROM sync_meta WHERE k = ?', k)[0]?.v;
/** `spare`: how many more pages fit. A real SQLite says it is full by itself. */
function fill(p: Phone, spare = 0): void {
  const pages = Number(Object.values(p.disk.rows('PRAGMA page_count')[0])[0]);
  p.disk.exec(`PRAGMA max_page_count = ${pages + spare}`);
}
const makeSpace = (p: Phone) => p.disk.exec('PRAGMA max_page_count = 100000');
/** Put the other version on, over the same data. */
async function install(p: Phone, version: 'old' | 'new'): Promise<void> {
  await p.close();
  p.old = version === 'old';
  await p.open();
}
const takeOffMine = (p: Phone, name: string) => p.do(() => p.K.deleteKit(p.key(p.kit(`me: ${name}`))));
const rename = (p: Phone, from: string, to: string) =>
  p.do(() => p.K.renameKit(p.key(p.liveKits().find((k) => k.name === from)), to));

describe('no space left on the phone', () => {
  async function fullPhone(spare = 0): Promise<{ w: World; ana: Phone; before: unknown }> {
    const w = new World();
    const ana = await w.phone('ana', { old: true });
    share(ana, 'Home');
    ana.do(() => ana.L.addItem(ana.list('Home').id, 'Milk', 'en', 'Dairy'));
    kitOn(ana, 'Tacos');
    await w.pass();
    fill(ana, spare);
    return { w, ana, before: oldRows(ana) };
  }

  test('lists and kits show after the update', async () => {
    const { w, ana, before } = await fullPhone();
    await ana.update();
    expect(ana.items('Home')).toEqual(['Milk x1']);
    expect(ana.shown()).toEqual(['Home: Tacos']);
    await w.pass();
    await ana.restart();
    expect(ana.items('Home')).toEqual(['Milk x1']);
    expect(ana.shown()).toEqual(['Home: Tacos']);
    expect(oldRows(ana)).toEqual(before);
    expect(tables(ana)).not.toContain('placed_kits');
  });

  test('once there is space the next change finishes it, with what was changed before', async () => {
    const { w, ana, before } = await fullPhone();
    await ana.update();
    rename(ana, 'Tacos', 'Best tacos');
    kitOn(ana, 'Soup', 'Home');
    ana.do(() => ana.L.addItem(ana.list('Home').id, 'Bread', 'en', 'Bakery'));
    await w.pass();
    expect(oldRows(ana)).toEqual(before);
    makeSpace(ana);
    ana.do(() => ana.L.addItem(ana.list('Home').id, 'Eggs', 'en', 'Dairy'));
    await w.pass();
    await ana.restart(true);
    expect(ana.shown()).toEqual(['Home: Best tacos', 'Home: Soup']);
    expect(ana.items('Home')).toEqual(['Bread x1', 'Eggs x1', 'Milk x1']);
    expect(oldRows(ana)).toEqual(before);
  });

  test('once there is space the next launch finishes it', async () => {
    const { ana, before } = await fullPhone();
    await ana.update();
    await ana.close();
    makeSpace(ana);
    await ana.open();
    expect(ana.shown()).toEqual(['Home: Tacos']);
    expect(ana.disk.rows('SELECT id FROM placed_kits')).toHaveLength(1);
    expect(oldRows(ana)).toEqual(before);
  });

  test('a kit deleted meanwhile stays deleted', async () => {
    const { w, ana } = await fullPhone();
    await ana.update();
    takeOff(ana, 'Home', 'Tacos');
    await w.pass();
    makeSpace(ana);
    await ana.close();
    await ana.open();
    expect(ana.shown()).toEqual([]);
  });

  // From too little for anything, by way of enough for a list only, to plenty.
  test.each([0, 1, 2, 4, 8, 16, 64])(
    'kits that show as just yours never go to a list that is shared before it is finished (%i pages)',
    async (spare) => {
      const w = new World();
      const ana = await w.phone('ana', { old: true });
      ana.do(() => ana.L.createList('Party'));
      for (let i = 0; i < 40; i++) kitOn(ana, `Private ${i}`, undefined, Array.from({ length: 20 }, (_, n) => `Thing ${n}`));
      await w.pass();
      await ana.close();
      fill(ana, spare);
      ana.old = false;
      await ana.open();
      expect(ana.shown()).toHaveLength(40);
      const secret = share(ana, 'Party');
      const guest = await w.phone('guest');
      join(guest, secret);
      ana.do(() => ana.L.addItem(ana.list('Party').id, 'Balloons', 'en', 'Other'));
      await w.pass();
      expect(guest.liveKits()).toEqual([]);
      expect(guest.items('Party')).toEqual(['Balloons x1']);
      await ana.restart(true);
      await w.pass();
      makeSpace(ana);
      await ana.restart(true);
      await w.pass();
      expect(guest.liveKits()).toEqual([]);
      expect(ana.shown()).toHaveLength(40);
      expect(ana.shown().filter((s) => !s.startsWith('me: '))).toEqual([]);
      expect(ana.items('Party')).toEqual(['Balloons x1']);
      expect(JSON.stringify(w.sent(ana.app.crypto, secret))).not.toContain('Private');
    }
  );

  test('a list shared meanwhile is shared after all once there is space', async () => {
    const w = new World();
    const ana = await w.phone('ana', { old: true });
    ana.do(() => ana.L.createList('Party'));
    kitOn(ana, 'Private');
    await w.pass();
    await ana.close();
    ana.disk.failOn = /CREATE TABLE IF NOT EXISTS placed_kits|kitsMoving|INTO sync_meta/;
    ana.old = false;
    await ana.open();
    const secret = share(ana, 'Party');
    await w.pass();
    ana.disk.failOn = null;
    ana.do(() => ana.L.addItem(ana.list('Party').id, 'Balloons', 'en', 'Other'));
    await w.pass();
    await ana.restart(true);
    expect(ana.list('Party').shareIdentity.secret).toBe(secret);
    expect(ana.shown()).toEqual(['me: Private']);
  });

  test.each([['none', []], ['one', ['Home']]])('a list joined meanwhile stays shared, however often the app starts (%s before)', async (_n, before) => {
    const w = new World();
    const ana = await w.phone('ana', { old: true });
    for (const name of before) share(ana, name);
    kitOn(ana, 'Private');
    const ben = await w.phone('ben');
    const beach = share(ben, 'Beach');
    const add = (name: string) => ben.do(() => ben.L.addItem(ben.list('Beach').id, name, 'en', 'Other'));
    add('Towel');
    await w.pass();
    await ana.close();
    ana.disk.failOn = /kitsMoving|INTO sync_meta|placed_kits/;
    ana.old = false;
    await ana.open();
    join(ana, beach);
    await w.pass();
    const shown = ana.shown();
    for (const name of ['Ball', 'Kite']) {
      await ana.restart(true);
      await w.pass();
      add(name);
      await w.pass();
      expect(ana.items('Beach')).toContain(`${name} x1`);
      ana.do(() => ana.L.addItem(ana.list('Beach').id, `Her ${name}`, 'en', 'Other'));
      await w.pass();
      expect(ben.items('Beach')).toContain(`Her ${name} x1`);
    }
    ana.disk.failOn = null;
    await ana.restart(true);
    await w.pass();
    expect(ana.items('Beach')).toHaveLength(5);
    expect(ana.shown()).toEqual(shown);
    expect(ben.liveKits()).toEqual([]);
    expect(ana.disk.rows('SELECT shareIdentity FROM lists').map((r) => Object.keys(JSON.parse(String(r.shareIdentity))))).toEqual(
      [...before, 'Beach'].map(() => ['secret', 'createdAt'])
    );
  });
});

describe('back to 1.0.15 and forward again', () => {
  async function tester(lists: string[] = []): Promise<{ w: World; ana: Phone }> {
    const w = new World();
    const ana = await w.phone('ana', { old: true });
    for (const name of lists) share(ana, name);
    kitOn(ana, 'Tacos');
    kitOn(ana, 'Soup');
    await w.pass();
    await ana.update();
    await w.pass();
    return { w, ana };
  }

  test('a kit made and a kit changed there are here after updating again', async () => {
    const { w, ana } = await tester();
    await install(ana, 'old');
    kitOn(ana, 'Birthday cake');
    rename(ana, 'Tacos', 'Best tacos');
    await w.pass();
    await install(ana, 'new');
    expect(ana.shown()).toEqual(['me: Best tacos', 'me: Birthday cake', 'me: Soup']);
  });

  test('with shared lists they go where that version had them: on each', async () => {
    const { w, ana } = await tester(['Home', 'Work']);
    await install(ana, 'old');
    kitOn(ana, 'Birthday cake');
    rename(ana, 'Tacos', 'Best tacos');
    await w.pass();
    await install(ana, 'new');
    expect(ana.shown()).toEqual([
      'Home: Best tacos', 'Home: Birthday cake', 'Home: Soup', 'Work: Best tacos', 'Work: Birthday cake', 'Work: Soup',
    ]);
  });

  test('what was changed here in between stays, both ways and many times', async () => {
    const { w, ana } = await tester();
    const all = ['me: Soup', 'me: Tacos'];
    for (let round = 0; round < 4; round++) {
      kitOn(ana, `New ${round}`);
      ana.do(() => ana.K.addKitItem(ana.key(ana.kit('me: Soup')), `Leek ${round}`, 'en', 'Produce'));
      await w.pass(DAY);
      await install(ana, 'old');
      kitOn(ana, `Old ${round}`);
      const soup = ana.liveKits().find((k) => k.name === 'Soup');
      ana.do(() => ana.K.addKitItem(soup.id, `Onion ${round}`, 'en', 'Produce'));
      await w.pass(DAY);
      await install(ana, 'new');
      all.push(`me: New ${round}`, `me: Old ${round}`);
      expect(ana.shown()).toEqual([...all].sort());
    }
    expect(ana.kit('me: Soup').items.map((i: any) => i.name).sort()).toEqual([
      'Leek 0', 'Leek 1', 'Leek 2', 'Leek 3', 'Onion 0', 'Onion 1', 'Onion 2', 'Onion 3', 'Salsa',
    ]);
  });

  test('a kit that was made just yours does not go back on a list because it was changed there', async () => {
    const { w, ana } = await tester(['Home']);
    ana.do(() => ana.K.moveKit(ana.key(ana.kit('Home: Tacos')), ''));
    await w.pass();
    await install(ana, 'old');
    rename(ana, 'Tacos', 'Best tacos');
    ana.offline(); // whatever 1.0.15 sends to the list is its own business
    await w.pass();
    await install(ana, 'new');
    expect(ana.shown()).toEqual(['Home: Soup', 'me: Best tacos', 'me: Tacos']);
  });

  describe('something is added there to a kit that was taken off its list here', () => {
    const itemsOf = (p: Phone, name: string) =>
      p.liveKits().filter((k) => k.name === name).map((k) => k.items.filter((i: any) => i.deletedAt == null).map((i: any) => i.name).sort());

    test.each([['stays on', false], ['deletes', true]])('by somebody who had not heard of it, and she %s the list', async (_n, leaves) => {
      const { w, ana } = await tester(['Home']);
      const ben = await w.phone('ben');
      join(ben, ana.list('Home').shareIdentity.secret);
      await w.pass();
      ana.offline();
      ben.do(() => ben.K.addKitItem(ben.key(at(ben, 'Home', 'Tacos')[0]), 'Rice', 'en', 'Pantry'));
      await w.pass();
      ana.do(() => ana.K.moveKit(ana.key(ana.kit('Home: Tacos')), ''));
      await w.pass();
      await install(ana, 'old');
      ana.back();
      await w.pass();
      expect(itemsOf(ana, 'Tacos')).toEqual([expect.arrayContaining(['Rice'])]);
      if (leaves) ana.do(() => ana.L.deleteList(ana.list('Home').id));
      ana.offline();
      await w.pass();
      await install(ana, 'new');
      expect(itemsOf(ana, 'Tacos').flat()).toContain('Rice');
      const shown = ana.shown();
      await ana.restart();
      expect(ana.shown()).toEqual(shown);
    });

    // Seed 1340089 of the household test, step by step.
    test('what comes in there is older than what was deleted here: it stays off the list', async () => {
      const { w, ana } = await tester(['Home']);
      const ben = await w.phone('ben');
      join(ben, ana.list('Home').shareIdentity.secret);
      await w.pass();
      const key = () => ben.key(at(ben, 'Home', 'Tacos')[0]);
      const add = () => ben.do(() => ben.K.addKitItem(key(), 'Rice', 'en', 'Pantry'));
      add();
      await w.pass();
      const [rice] = at(ben, 'Home', 'Tacos')[0].items.filter((i: any) => i.name === 'Rice');
      const first = JSON.stringify(at(ben, 'Home', 'Tacos')[0].items); // what a phone without a connection still has
      ben.do(() => ben.K.deleteKitItem(key(), rice.id));
      ben.do(() => ben.K.restoreKitItems(key(), [rice]));
      await w.pass();
      ben.do(() => ben.K.moveKit(key(), ''));
      await w.pass();
      expect(ana.shown()).toEqual(['Home: Soup']);
      ana.offline();
      await install(ana, 'old');
      await ana.close();
      ana.disk.exec(`UPDATE kits SET items = '${first}' WHERE name = 'Tacos'`); // it has come in
      await ana.open();
      expect(itemsOf(ana, 'Tacos')).toEqual([['Rice', 'Salsa']]);
      await install(ana, 'new');
      expect(ana.shown()).toEqual(['Home: Soup']);
    });

    // Seed 1330232 of the household test, step by step.
    test('she undoes deleting it, goes back before that is sent, and deletes the list there: it is hers', async () => {
      const { w, ana } = await tester(['Home']);
      const ben = await w.phone('ben');
      join(ben, ana.list('Home').shareIdentity.secret);
      await w.pass();
      const key = ana.key(ana.kit('Home: Tacos'));
      ana.do(() => ana.K.deleteKit(key));
      await w.pass();
      ana.offline();
      ana.do(() => ana.K.restoreKit(key));
      await install(ana, 'old');
      ana.do(() => ana.L.deleteList(ana.list('Home').id));
      ana.back();
      await w.pass();
      await install(ana, 'new');
      await w.pass();
      expect(ana.shown()).toEqual(['me: Soup', 'me: Tacos']);
      expect(ben.shown()).toEqual(['Home: Soup']);
    });

    test('nothing new was added: it stays off the list, and she has it once', async () => {
      const { w, ana } = await tester(['Home']);
      const ben = await w.phone('ben');
      join(ben, ana.list('Home').shareIdentity.secret);
      await w.pass();
      ben.do(() => ben.K.addKitItem(ben.key(at(ben, 'Home', 'Tacos')[0]), 'Rice', 'en', 'Pantry'));
      await w.pass();
      ana.offline();
      ana.do(() => ana.K.moveKit(ana.key(ana.kit('Home: Tacos')), ''));
      await w.pass();
      await install(ana, 'old');
      ana.back(); // Rice is new to this version, though not to her
      await w.pass();
      ana.offline();
      await install(ana, 'new');
      expect(ana.shown()).toEqual(['Home: Soup', 'me: Tacos']);
    });
  });

  const deleteThere = (p: Phone, name: string) =>
    p.do(() => p.K.deleteKit(p.liveKits().find((k) => k.name === name).id));

  // Until December 2026 this expected the kit to be gone. But that version has one
  // pile of kits and doesn't say who deleted one, or on which list. It may have been
  // somebody else, and then a kit that was never theirs would be lost. One that
  // comes back can be deleted again.
  test('a kit deleted there is still here when it is just yours', async () => {
    const { w, ana } = await tester();
    await install(ana, 'old');
    deleteThere(ana, 'Tacos');
    await w.pass();
    await install(ana, 'new');
    expect(ana.shown()).toEqual(['me: Soup', 'me: Tacos']);
    takeOffMine(ana, 'Tacos');
    await ana.restart();
    expect(ana.shown()).toEqual(['me: Soup']);
  });

  test('a kit deleted there is deleted here when it can only have been on that one list', async () => {
    const { w, ana } = await tester(['Home']);
    await install(ana, 'old');
    deleteThere(ana, 'Tacos');
    await w.pass();
    await install(ana, 'new');
    await w.pass();
    expect(ana.shown()).toEqual(['Home: Soup']);
  });

  describe('somebody else deletes a kit', () => {
    /** Ana's two lists, with somebody else on each. */
    async function family() {
      const { w, ana } = await tester(['Home', 'Work']);
      const ben = await w.phone('ben');
      join(ben, ana.list('Home').shareIdentity.secret);
      const cam = await w.phone('cam');
      join(cam, ana.list('Work').shareIdentity.secret);
      await w.pass();
      return { w, ana, ben, cam };
    }
    const thereAndBack = async (w: World, p: Phone) => {
      await install(p, 'old');
      await w.pass();
      await install(p, 'new');
      await w.pass();
    };

    test('on one list, before she goes back: her other list keeps it, for everyone', async () => {
      const { w, ana, ben, cam } = await family();
      takeOff(ben, 'Home', 'Tacos');
      await w.pass();
      expect(ana.shown()).toEqual(['Home: Soup', 'Work: Soup', 'Work: Tacos']);
      await thereAndBack(w, ana);
      expect(ana.shown()).toEqual(['Home: Soup', 'Work: Soup', 'Work: Tacos']);
      expect(cam.shown()).toEqual(['Work: Soup', 'Work: Tacos']);
      expect(ben.shown()).toEqual(['Home: Soup']);
    });

    test('while she is on 1.0.15, so that nobody can tell on which list: nobody loses it', async () => {
      const { w, ana, ben, cam } = await family();
      await install(ana, 'old');
      await w.pass();
      takeOff(ben, 'Home', 'Tacos');
      await w.pass();
      await install(ana, 'new');
      await w.pass();
      expect(cam.shown()).toEqual(['Work: Soup', 'Work: Tacos']);
      expect(ana.shown().filter((s) => s.startsWith('Work'))).toEqual(['Work: Soup', 'Work: Tacos']);
      expect(at(ana, 'Home').length).toBe(at(ben, 'Home').length);
    });

    test('a private kit that 1.0.15 had put on a list stays hers when it is deleted there', async () => {
      const { w, ana } = await tester();
      const guest = await w.phone('guest');
      join(guest, share(ana, 'Party'));
      await w.pass();
      await thereAndBack(w, ana);
      takeOff(guest, 'Party', 'Tacos');
      await w.pass();
      await thereAndBack(w, ana);
      expect(ana.shown().filter((s) => s.startsWith('me'))).toEqual(['me: Soup', 'me: Tacos']);
      await install(ana, 'old');
      await w.pass();
      takeOff(guest, 'Party', 'Soup');
      await w.pass();
      await install(ana, 'new');
      await w.pass();
      expect(ana.shown().filter((s) => s.startsWith('me'))).toEqual(['me: Soup', 'me: Tacos']);
    });

    test('she had left the list with the kit as her own, and joined it again', async () => {
      const { w, ana } = await tester(['Home']);
      const secret = ana.list('Home').shareIdentity.secret;
      const ben = await w.phone('ben');
      join(ben, secret);
      await w.pass();
      ana.do(() => ana.L.deleteList(ana.list('Home').id));
      await w.pass();
      await ana.restart();
      takeOff(ben, 'Home', 'Tacos');
      await w.pass();
      join(ana, secret);
      await w.pass();
      await thereAndBack(w, ana);
      expect(ana.shown()).toEqual(['Home: Soup', 'me: Soup', 'me: Tacos']);
    });

    test('on a list she joined and left again on 1.0.15: her own list keeps it', async () => {
      const { w, ana } = await tester(['Home']);
      const guest = await w.phone('guest');
      const party = share(guest, 'Party');
      await w.pass();
      await install(ana, 'old');
      join(ana, party);
      await w.pass();
      takeOff(guest, 'Party', 'Tacos');
      await w.pass();
      ana.do(() => ana.L.deleteList(ana.list('Party').id));
      await w.pass();
      await install(ana, 'new');
      await w.pass();
      expect(ana.shown()).toEqual(['Home: Soup', 'Home: Tacos']);
    });

    test('the list it was on was left there: it is hers now, and stays', async () => {
      const { w, ana } = await tester(['Home']);
      await install(ana, 'old');
      ana.do(() => ana.L.deleteList(ana.list('Home').id));
      await w.pass();
      deleteThere(ana, 'Tacos');
      await w.pass();
      await install(ana, 'new');
      expect(ana.shown()).toEqual(['me: Soup', 'me: Tacos']);
    });
  });

  test('launching again without going back changes nothing', async () => {
    const { w, ana } = await tester(['Home']);
    rename(ana, 'Tacos', 'Best tacos');
    takeOff(ana, 'Home', 'Soup');
    await w.pass();
    const before = ana.disk.rows('SELECT * FROM placed_kits ORDER BY id');
    await ana.restart();
    await ana.restart();
    expect(ana.disk.rows('SELECT * FROM placed_kits ORDER BY id')).toEqual(before);
    expect(ana.shown()).toEqual(['Home: Best tacos']);
  });

  test('the old table never goes while it holds something new, however long ago the update was', async () => {
    const { w, ana } = await tester();
    for (let month = 0; month < 5; month++) {
      await w.pass(25 * DAY);
      await ana.restart();
    }
    expect(tables(ana)).not.toContain('kits'); // nothing new in it for 90 days
    await install(ana, 'old');
    kitOn(ana, 'Birthday cake');
    await w.pass(200 * DAY);
    await install(ana, 'new');
    expect(ana.shown()).toEqual(['me: Birthday cake', 'me: Soup', 'me: Tacos']);
    expect(tables(ana)).toContain('kits');
  });

  test('taking them over fails: they still show, the table stays, and it is done later', async () => {
    const { w, ana } = await tester();
    await install(ana, 'old');
    kitOn(ana, 'Birthday cake');
    await w.pass(100 * DAY);
    await ana.close();
    ana.old = false;
    ana.disk.failOn = /INTO placed_kits/;
    for (let i = 0; i < 6; i++) {
      await ana.open();
      expect(ana.shown()).toEqual(['me: Birthday cake', 'me: Soup', 'me: Tacos']);
      await w.pass(25 * DAY);
      await ana.close();
    }
    expect(oldRows(ana)).toHaveLength(3);
    ana.disk.failOn = null;
    await ana.open();
    await ana.restart();
    expect(ana.disk.rows('SELECT id FROM placed_kits')).toHaveLength(3);
  });

  test('a kit there that cannot be read keeps the table', async () => {
    const { w, ana } = await tester();
    await install(ana, 'old');
    rename(ana, 'Tacos', 'Best tacos');
    await w.pass();
    await ana.close();
    ana.disk.exec("UPDATE kits SET items = '[{' WHERE name = 'Best tacos'");
    ana.old = false;
    for (let i = 0; i < 6; i++) {
      await ana.open();
      await w.pass(25 * DAY);
      await ana.close();
    }
    expect(tables(ana)).toContain('kits');
    await ana.open();
    expect(ana.shown()).toEqual(['me: Soup', 'me: Tacos']);
  });

  test('a clock far behind on update day does not use up the 90 days', async () => {
    const w = new World();
    const ana = await w.phone('ana', { old: true, skew: -400 * DAY });
    kitOn(ana, 'Tacos');
    await w.pass();
    await ana.update();
    ana.skew = 0;
    await ana.restart();
    await ana.restart();
    expect(tables(ana)).toContain('kits');
    ana.skew = -400 * DAY;
    await ana.restart();
    ana.skew = 0;
    await ana.restart();
    expect(tables(ana)).toContain('kits');
  });

  test('a phone on a test version from before this kept count: its kits stay as they are', async () => {
    const { w, ana } = await tester(['Home']);
    rename(ana, 'Tacos', 'Best tacos');
    ana.do(() => ana.K.moveKit(ana.key(ana.kit('Home: Soup')), ''));
    await w.pass();
    await ana.close();
    ana.disk.exec("DELETE FROM sync_meta WHERE k IN ('kitsTaken', 'kitsOldKept', 'kitsMoving')");
    await ana.open();
    expect(ana.shown()).toEqual(['Home: Best tacos', 'me: Soup']);
  });
});

describe('stopped after any number of writes', () => {
  /** From write `n` on nothing reaches the disk: the app is dead. */
  function dieAfter(disk: FakeSqlite, n: number): () => void {
    const { execAsync, runAsync } = disk.db;
    let writes = 0;
    const gate = (go: any) => (...a: any[]) => {
      if (/^\s*(SELECT|PRAGMA)/i.test(a[0])) return go(...a);
      return writes++ < n ? go(...a) : new Promise(() => {});
    };
    disk.db.execAsync = gate(execAsync) as never;
    disk.db.runAsync = gate(runAsync) as never;
    return () => {
      disk.db.execAsync = execAsync;
      disk.db.runAsync = runAsync;
    };
  }
  const settle = async () => {
    for (let i = 0; i < 9; i++) await new Promise<void>((r) => setImmediate(r));
  };
  const own = (p: Phone, list: string, name: string) => p.key(at(p, list, name)[0]);

  test.each<[string, (p: Phone) => void]>([
    ['moving to just you', (p) => p.K.moveKit(own(p, 'Home', 'Tacos'), '')],
    ['moving to another list', (p) => p.K.moveKit(own(p, 'Home', 'Tacos'), p.list('Work').id)],
    ['deleting one of two copies', (p) => p.K.deleteKit(own(p, 'Home', 'Tacos'))],
    ['deleting the list', (p) => p.L.deleteList(p.list('Home').id)],
    ['deleting the list after changing the kit', (p) => {
      p.K.renameKit(own(p, 'Home', 'Tacos'), 'Tacos 2');
      p.L.deleteList(p.list('Home').id);
      p.K.renameKit(own(p, 'Work', 'Soup'), 'Soup 2');
    }],
  ])('%s: every kit is still there', async (_n, action) => {
    for (let n = 0; n < 12; n++) {
      const w = new World();
      const ana = await w.phone('ana', { old: true });
      share(ana, 'Home');
      share(ana, 'Work');
      kitOn(ana, 'Tacos');
      kitOn(ana, 'Soup');
      await w.pass();
      await ana.update();
      ana.offline();
      const revive = dieAfter(ana.disk, n);
      ana.do(() => action(ana));
      await settle();
      revive();
      ana.do(() => ana.app.engine.stopSyncEngine());
      for (let again = 0; again < 2; again++) {
        await ana.open();
        await settle();
        const names = new Set(ana.liveKits().map((k) => k.name.replace(/ 2$/, '')));
        expect([n, again, [...names].sort()]).toEqual([n, again, ['Soup', 'Tacos']]);
        await ana.close();
      }
    }
  });

  test.each([['the first time', false], ['after going back to 1.0.15', true]])('updating, %s', async (_n, again) => {
    for (let n = 0; n < 12; n++) {
      const w = new World();
      const ana = await w.phone('ana', { old: true });
      share(ana, 'Home');
      share(ana, 'Work');
      kitOn(ana, 'Tacos');
      await w.pass();
      if (again) {
        await ana.update();
        await install(ana, 'old');
        rename(ana, 'Tacos', 'Tacos 2');
      }
      kitOn(ana, 'Soup');
      await w.pass();
      await ana.close();
      ana.old = false;
      const revive = dieAfter(ana.disk, n);
      await Promise.race([ana.open(), settle().then(settle).then(settle)]);
      revive();
      try {
        ana.do(() => ana.app.engine.stopSyncEngine());
      } catch {
        // It never got that far.
      }
      const tacos = again ? 'Tacos 2' : 'Tacos';
      await ana.open();
      expect([n, ana.shown()]).toEqual([n, ['Home: Soup', `Home: ${tacos}`, 'Work: Soup', `Work: ${tacos}`]]);
      await ana.restart();
      expect(meta(ana, 'kitsMoving') ?? '').toBe('');
      expect(ana.shown()).toHaveLength(4);
    }
  });
});
