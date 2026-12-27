/**
 * Messages no version of the app writes: made by hand by whoever has a list's
 * link, or damaged. Whole phones, real encryption.
 */
import { sqlite as mockSqlite, usePhones, World, join, kitOn, share, type Phone } from '../testPhones';

jest.mock('expo-sqlite', () => ({ openDatabaseAsync: () => mockSqlite.openDatabaseAsync() }));
jest.mock('../transport', () => ({ DropBoxTransport: class {} }));
jest.mock('../../../qa/compat/phone-1.0.15/sync/transport', () => ({ DropBoxTransport: class {} }));
usePhones();
import { rng } from '../simHarness';

describe('kits messages', () => {
  const chain = (n: number, over: object) =>
    Array.from({ length: n }, (_, i) => ({
      id: `${i}`, name: 'k', nameUpdatedAt: 1, createdAt: 1, updatedAt: 1, nowId: `${i + 1}`,
      items: [{ id: `${i}`, name: 'x', updatedAt: 1, quantity: 1, category: 'Other' }], ...over,
    }));

  test.each([
    ['deleted kits', { deletedAt: 1 }],
    ['kits that are not deleted', {}],
    ['kits with next to nothing in them', { name: undefined, nameUpdatedAt: undefined, items: [{ name: 'x' }] }],
  ])('a long string of new ids takes no more space than was sent: %s', async (_n, over) => {
    const w = new World();
    const ana = await w.phone('ana');
    const secret = share(ana, 'Home');
    await w.pass();
    const kept: number[] = [];
    for (const n of [700, 1400]) {
      const kits = chain(n, over);
      w.inject(secret, { _sync: 'kits', v: 2, kits }, ana.app.crypto);
      await w.pass();
      const rows = ana.disk.rows('SELECT items FROM placed_kits').map((r) => JSON.parse(String(r.items)).length);
      kept.push(rows.reduce((a, b) => a + b, 0));
      expect(kept.at(-1)).toBeLessThanOrEqual(2 * n);
    }
  });

  test('new ids that go round in a ring, or to the kit itself, do no harm', async () => {
    const w = new World();
    const ana = await w.phone('ana');
    const secret = share(ana, 'Home');
    await w.pass();
    const [a, b, c] = chain(3, { deletedAt: 1 });
    w.inject(secret, { _sync: 'kits', v: 2, kits: [a, b, { ...c, nowId: '0' }, { ...a, id: 's', nowId: 's' }] }, ana.app.crypto);
    w.inject(secret, { _sync: 'kits', v: 2, kits: [{ ...a, id: 'fine', name: 'Fine', deletedAt: undefined, nowId: undefined }] }, ana.app.crypto);
    await w.pass();
    expect(ana.shown()).toEqual(['Home: Fine']);
  });

  test('a kit whose id is half an emoji can be deleted, moved and sent', async () => {
    const w = new World();
    const ana = await w.phone('ana');
    const ben = await w.phone('ben');
    for (const name of ['Home', 'Work']) {
      const secret = share(ana, name);
      join(ben, secret);
      await w.pass();
      w.inject(secret, { _sync: 'kits', kits: [{ id: '\ud800', name: `Odd ${name}`, items: [], updatedAt: 1, createdAt: 1, nameUpdatedAt: 1 }] }, ana.app.crypto);
    }
    await w.pass();
    ana.do(() => ana.K.deleteKit(ana.key(ana.kit('Home: Odd Home'))));
    ana.do(() => ana.K.moveKit(ana.key(ana.kit('Work: Odd Work')), ana.list('Home').id));
    await w.pass();
    expect(ana.shown()).toEqual(['Home: Odd Work']);
    expect(ben.shown()).toEqual(['Home: Odd Work']);
  });

  test('nothing sent to one list touches a kit elsewhere, and none of those leave', async () => {
    for (let seed = 1; seed <= 25; seed++) {
      const rand = rng(seed);
      const pick = <T,>(xs: T[]): T => xs[Math.floor(rand() * xs.length)];
      const w = new World();
      const ana = await w.phone('ana', { old: true });
      const home = share(ana, 'Home');
      const work = share(ana, 'Work');
      kitOn(ana, 'Tacos');
      await w.pass();
      await ana.update();
      kitOn(ana, 'PRIVATE');
      await w.pass();
      const workId = ana.list('Work').id;
      const elsewhere = () => JSON.stringify(ana.K.kits.filter((k: any) => k.place !== ana.list('Home').id));
      const before = elsewhere();
      const ids = ana.K.kits.map((k: any) => k.id);
      for (let i = 0; i < 8; i++) {
        const id = pick([...ids, `${workId}/${ids[0]}`, `/${ids[0]}`, '']);
        w.inject(home, {
          _sync: 'kits', kits: [{
            id, place: pick(['', workId, undefined]), nowId: pick([...ids, undefined]), name: 'FOREIGN', nameUpdatedAt: 9e15, createdAt: 0, updatedAt: 9e15,
            items: [], ...(rand() < 0.5 ? { deletedAt: 9e15 } : {}),
          }],
        }, ana.app.crypto);
        await w.pass(1000);
      }
      expect(elsewhere()).toBe(before);
      await ana.restart();
      await w.pass();
      expect(elsewhere()).toBe(before);
      for (const secret of [home, work]) expect(JSON.stringify(w.sent(ana.app.crypto, secret))).not.toContain('PRIVATE');
      expect(JSON.stringify(w.sent(ana.app.crypto, work))).not.toContain('FOREIGN');
    }
  });
});

test.each([['this version', false], ['1.0.15', true]])('half an emoji in a note or a name does not stop a list from being sent (to %s)', async (_n, old) => {
  const w = new World();
  const ana = await w.phone('ana');
  const ben = await w.phone('ben', { old });
  join(ben, share(ana, 'Home'));
  const id = ana.list('Home').id;
  ana.do(() => ana.L.addItem(id, 'Milk \ud83e', 'en', 'Dairy'));
  ana.do(() => ana.L.setNote(id, ana.list('Home').items[0].id, `${'x'.repeat(499)}\ud83e`));
  const key = kitOn(ana, 'Tacos', 'Home');
  ana.do(() => ana.K.setKitItemNote(key, ana.K.getKit(key).items[0].id, `${'x'.repeat(499)}\u{1f966} and more`));
  await w.pass();
  expect(ben.items('Home')).toHaveLength(1);
  // Cut before the emoji, not through it.
  expect(ben.liveKits()[0].items[0].note).toBe('x'.repeat(499));
});

describe('odd messages', () => {
  const RUNS = Number(process.env.ODD_RUNS ?? 25);
  test.each([['old', true, true], ['mixed', false, true], ['new', false, false]])('phones agree and go quiet: %s', async (_name, a, b) => {
    let disagree = 0;
    let loud = 0;
    let first = '';
    for (let seed = 1; seed <= RUNS; seed++) {
      const rand = rng(seed);
      const pick = <T,>(xs: T[]): T => xs[Math.floor(rand() * xs.length)];
      const w = new World();
      const ana = await w.phone('ana', { old: a });
      const ben = await w.phone('ben', { old: b });
      const secret = share(ana, 'Home');
      join(ben, secret);
      await w.pass();
      const T0 = 1_766_800_000_000;
      const stamp = () => pick([0, 1, T0, T0 + 1, T0 + 2, T0 + 3, T0 + 1e15, 9e15, 1e300]);
      const row = () => ({
        id: pick(['a', 'b', 'c']), name: pick(['x', 'y', 'X ', '']), quantity: pick([1, 2, 99, 1e9]), category: pick(['Other', 'Pantry']),
        updatedAt: stamp(), addedAt: stamp(), checked: rand() < 0.5,
        ...(rand() < 0.6 ? { note: pick(['', 'n', 'm', 'long note']) } : {}),
        ...(rand() < 0.5 ? { noteAt: pick([stamp(), -1, 'x']) } : {}),
        ...(rand() < 0.5 ? { noteOf: pick(['', '1.1', '1.6a8bif', 7]) } : {}),
        ...(rand() < 0.2 ? { deletedAt: stamp() } : {}),
        ...(rand() < 0.2 ? { odd: pick([{ b: 1, a: 2 }, { a: 2, b: 1 }, [1]]) } : {}),
      });
      const rows = () => Array.from({ length: Math.floor(rand() * 4) }, row);
      const kit = () => ({
        id: pick(['k1', 'k2', 'k3', 'k4']), name: pick(['A', 'B']), nameUpdatedAt: stamp(), createdAt: stamp(), updatedAt: stamp(), items: rows(),
        ...(rand() < 0.5 ? { nowId: pick(['k1', 'k2', 'k3', 'k4', 7]) } : {}),
        ...(rand() < 0.4 ? { deletedAt: stamp() } : {}),
        ...(rand() < 0.2 ? { place: 'elsewhere', extra: pick([1, 2]) } : {}),
      });
      for (let i = 0; i < 6; i++) {
        const message = rand() < 0.5
          ? { _sync: 'kits', ...(rand() < 0.5 ? { v: 2 } : {}), kits: Array.from({ length: 3 }, kit) }
          : { id: 'z', name: 'Home', nameUpdatedAt: 1, createdAt: 1, updatedAt: stamp(), categoryOrder: ['Other'], items: rows(), shareIdentity: { secret, createdAt: 1 } };
        // Sometimes only one of them hears it.
        const deaf = rand() < 0.5 ? pick([ana, ben]) : null;
        if (deaf) deaf.online = false;
        w.inject(secret, message, ana.app.crypto);
        await w.pass(100);
        if (deaf) deaf.back();
        await w.pass(pick([100, 2000]));
      }
      try {
        await w.pass(20_000);
        const before = w.wire.length;
        await w.pass(60_000);
        if (w.wire.length !== before) loud++;
      } catch {
        loud++;
      }
      const look = (p: Phone) => {
        const l = p.L.lists.find((x: any) => x.shareIdentity?.secret === secret);
        const rowsOf = (r: any[]) => r.filter((i) => i.deletedAt == null).map((i) => [i.id, i.name, i.quantity, i.note ?? '', i.checked ?? null].join('|')).sort();
        return JSON.stringify([rowsOf(l.items), p.liveKits().map((k) => [k.id, k.name, rowsOf(k.items)]).sort((x, y) => (x[0] < y[0] ? -1 : 1))]);
      };
      if (look(ana) !== look(ben)) {
        disagree++;
        first ||= `[${seed}]\n${look(ana)}\n${look(ben)}`;
      }
    }
    expect({ loud, disagree, first }).toEqual({ loud: 0, disagree: 0, first: '' });
  }, 1e7);
});
