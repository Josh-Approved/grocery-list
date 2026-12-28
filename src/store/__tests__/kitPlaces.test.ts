/**
 * A kit lives in one place: one shared list, or just this person.
 *
 * What arrives on a list, and what is done to a kit, reaches the kits in that
 * place and no others.
 */

jest.mock('../db', () => ({
  loadAllLists: async () => [],
  loadAllKits: async () => [],
  saveList: async () => {},
  deleteListFromDb: async () => {},
  putTombstone: async () => {},
  saveKit: async () => {},
  saveKits: async () => {},
  removeKitRow: async () => {},
  getSyncMeta: async () => null,
  setSyncMeta: async () => {},
}));

import { useKitsStore } from '../kits';
import { useListsStore } from '../lists';
import { JUST_YOU, kitsByPlace, kitsForList, placeOf, sameKitKey } from '../kitPlaces';
import { kitKey, makeKit, makeKitItem, visibleKitItems, visibleKits, type Kit } from '../../data/kit';
import { makeList, type GroceryList } from '../../data/list';
import { mergeKits } from '../../sync/mergeKits';
import { MAX_EXTRA_CHARS } from '../../sync/mergeExtra';
import { makeShareIdentity } from '../../sync/share';

const K = () => useKitsStore.getState();
const L = () => useListsStore.getState();
const at = Date.now() - 1000;
const list = (id: string, shared = true): GroceryList => ({
  ...makeList(id),
  id,
  shareIdentity: shared ? makeShareIdentity() : undefined,
});
function kit(id: string, place?: string, over: Partial<Kit> = {}): Kit {
  return {
    ...makeKit(`Kit ${id}`),
    id,
    ...(place ? { place } : {}),
    items: [{ ...makeKitItem('Salsa', 'en', 'Pantry'), id: 'salsa', updatedAt: at }],
    createdAt: at,
    nameUpdatedAt: at,
    updatedAt: at,
    ...over,
  };
}
/** What another phone would have: the same without this phone's note of where. */
const sent = ({ place: _place, ...k }: Kit): Kit => JSON.parse(JSON.stringify(k)) as Kit;
const live = (place: string) => visibleKits(K().kits).filter((k) => placeOf(k, L().lists) === place);
const names = (place: string) => live(place).map((k) => k.name).sort();

let A: GroceryList;
let B: GroceryList;
beforeEach(() => {
  A = list('A');
  B = list('B');
  useListsStore.setState({ lists: [A, B, list('party', false)], hydrated: true });
  useKitsStore.setState({ kits: [], hydrated: true, home: '' });
});

describe('what arrives on a list', () => {
  test('touches that list’s copy and no other, whatever the message says about places', () => {
    const others = [kit('k', 'B'), kit('k'), kit('mine')];
    useKitsStore.setState({ kits: [kit('k', 'A'), ...others] });
    const now = Date.now();
    for (const claim of [undefined, 'B', '', 5]) {
      K().mergeRemoteKits('A', [
        { ...kit('k'), name: 'Theirs', nameUpdatedAt: now, updatedAt: now, deletedAt: now, items: [], place: claim } as Kit,
        { ...kit('mine'), name: 'Theirs too', nameUpdatedAt: now, updatedAt: now, place: claim } as Kit,
      ]);
      expect(K().kits.filter((k) => k.place !== 'A')).toEqual(others);
    }
    expect(K().getKit('A/k')!.deletedAt).toBe(now);
    expect(K().getKit('A/mine')!.name).toBe('Theirs too');
  });

  test('is dropped when that list is not shared here, or is gone', () => {
    K().mergeRemoteKits('party', [kit('k')]);
    K().mergeRemoteKits('nowhere', [kit('k')]);
    K().mergeRemoteKits('', [kit('k')]);
    expect(K().kits).toEqual([]);
  });

  test('a copy with nothing new changes nothing', () => {
    K().mergeRemoteKits('A', [kit('k')]);
    const before = K().kits;
    K().mergeRemoteKits('A', [sent(before[0])]);
    expect(K().kits[0]).toBe(before[0]);
  });
});

describe('deleting', () => {
  test('one list’s kit leaves the copies on the others, and the just-you one', () => {
    useKitsStore.setState({ kits: [kit('k', 'A'), kit('k', 'B'), kit('k')] });
    K().deleteKit('A/k');
    expect(live('A')).toEqual([]);
    expect(names('B')).toEqual(['Kit k']);
    expect(names(JUST_YOU)).toEqual(['Kit k']);
  });

  test('the other list’s copy goes on under a new id, so a phone with one pile of kits cannot delete it', () => {
    useKitsStore.setState({ kits: [kit('k', 'A'), kit('k', 'B')] });
    K().deleteKit('A/k');
    // Someone on 1.0.15 passes A's deletion on to B.
    K().mergeRemoteKits('B', [sent(K().getKit('A/k')!)]);
    expect(names('B')).toEqual(['Kit k']);
  });

  test('two phones doing that at the same time end up with one kit on the other list', () => {
    const start = [kit('k', 'A'), kit('k', 'B')];
    const there = () => K().kits.filter((k) => k.place === 'B').map(sent);
    useKitsStore.setState({ kits: start });
    K().deleteKit('A/k');
    const mine = there();
    useKitsStore.setState({ kits: start });
    K().deleteKit('A/k');
    K().mergeRemoteKits('B', mine);
    expect(live('B')).toHaveLength(1);
  });

  test('a change someone made to the other copy meanwhile is not lost', () => {
    useKitsStore.setState({ kits: [kit('k', 'A'), kit('k', 'B')] });
    const now = Date.now();
    const theirs = sent(kit('k', 'B', { updatedAt: now - 1, nameUpdatedAt: now - 1, name: 'Fish tacos' }));
    theirs.items = [
      { ...theirs.items[0], quantity: 5, updatedAt: now - 1 },
      { ...makeKitItem('Lime', 'en', 'Produce'), updatedAt: now - 1 },
    ];
    K().deleteKit('A/k');
    K().mergeRemoteKits('B', [theirs]);
    const [k] = live('B');
    expect(live('B')).toHaveLength(1);
    expect(k.name).toBe('Fish tacos');
    expect(visibleKitItems(k).map((it) => `${it.quantity} ${it.name}`).sort()).toEqual(['1 Lime', '5 Salsa']);
  });

  // This expected two kits until December 2026. The new id can be told to belong to
  // the old one, so what 1.0.15 brings back is the same kit, and now stays one.
  test('a kit that 1.0.15 brings back under its old id is still one kit where it has a new one', () => {
    useKitsStore.setState({ kits: [kit('k', 'A'), kit('k', 'B')] });
    K().deleteKit('A/k');
    const later = Date.now() + 5000;
    const back = kit('k', undefined, { updatedAt: later, nameUpdatedAt: later, name: 'Back' });
    K().mergeRemoteKits('A', [back]);
    K().mergeRemoteKits('B', [back]);
    expect(names('A')).toEqual(['Back']);
    expect(names('B')).toEqual(['Back']);
    K().deleteKit('A/k');
    expect(live('A')).toEqual([]);
    expect(names('B')).toEqual(['Back']);
  });

  test('two kits that are there under both ids stay two', () => {
    useKitsStore.setState({ kits: [kit('k', 'A'), kit('k', 'B')] });
    K().deleteKit('A/k');
    useKitsStore.setState({ kits: [kit('k', 'A'), kit('k', 'B'), ...live('B')] });
    expect(live('B')).toHaveLength(2);
    K().deleteKit('A/k');
    expect(live('B')).toHaveLength(2);
    expect(live('B').map((k) => k.id)).not.toContain('k');
  });
});

describe('moving', () => {
  test('to a list: a new kit there with everything in it, and the old one is gone', () => {
    useKitsStore.setState({ kits: [kit('k', undefined, { later: 1 } as object)] });
    const key = K().moveKit('k', 'A')!;
    const moved = K().getKit(key)!;
    expect(moved.place).toBe('A');
    expect(moved.id).not.toBe('k');
    expect(moved).toMatchObject({ name: 'Kit k', later: 1 });
    expect(visibleKitItems(moved)).toHaveLength(1);
    expect(live(JUST_YOU)).toEqual([]);
  });

  test('to just you: you keep it, and the list loses it', () => {
    useKitsStore.setState({ kits: [kit('k', 'A'), kit('k', 'B')] });
    const key = K().moveKit('A/k', JUST_YOU)!;
    expect(K().getKit(key)!.place).toBeUndefined();
    expect(names(JUST_YOU)).toEqual(['Kit k']);
    expect(live('A')).toEqual([]);
    expect(K().getKit('A/k')!.deletedAt).toBeDefined();
    expect(names('B')).toEqual(['Kit k']);
  });

  test('to a list that already has the same kit: still one there', () => {
    useKitsStore.setState({ kits: [kit('k', 'A'), kit('k', 'B')] });
    const key = K().moveKit('A/k', 'B')!;
    expect(live('A')).toEqual([]);
    expect(live('B')).toHaveLength(1);
    expect(K().getKit(key)!.deletedAt).toBeUndefined();
  });

  test('to the place it is in, or to a list that is not shared, does nothing', () => {
    useKitsStore.setState({ kits: [kit('k', 'A')] });
    const before = K().kits;
    expect(K().moveKit('A/k', 'A')).toBe('A/k');
    expect(K().moveKit('A/k', 'party')).toBeNull();
    expect(K().moveKit('A/k', 'nowhere')).toBeNull();
    expect(K().kits).toBe(before);
  });
});

describe('copies and new kits', () => {
  test('a copy of a just-you kit is just yours, even when new kits start on the list', () => {
    useListsStore.setState({ lists: [A] });
    useKitsStore.setState({ kits: [kit('mine'), kit('ours', 'A')], home: 'A' });
    expect(K().getKit(K().duplicateKit('mine')!)!.place).toBeUndefined();
    expect(K().getKit(K().duplicateKit('A/ours')!)!.place).toBe('A');
  });

  test('imported kits are just yours', () => {
    useListsStore.setState({ lists: [A] });
    useKitsStore.setState({ home: 'A' });
    K().importKits([kit('k', 'A')]);
    expect(live(JUST_YOU)).toHaveLength(1);
    expect(live('A')).toEqual([]);
  });
});

describe('when a list leaves', () => {
  test('a kit that was on it can still be opened, changed and deleted', () => {
    useKitsStore.setState({ kits: [kit('k', 'A'), kit('k', 'B'), kit('m', 'B')] });
    L().deleteList('B');
    expect(names(JUST_YOU)).toEqual(['Kit k', 'Kit m']);
    K().renameKit('B/m', 'Mine now');
    expect(names(JUST_YOU)).toEqual(['Mine now']);
    K().deleteKit('B/m');
    expect(live(JUST_YOU)).toEqual([]);
    expect(names('A')).toEqual(['Kit k']);
  });
});

test('Add items shows this list’s kits first, then the others, without identical copies', () => {
  const kits = [kit('k', 'A'), kit('k', 'B'), kit('b', 'B'), kit('mine'), kit('gone', 'A', { deletedAt: at })];
  const { here, others } = kitsForList(kits, L().lists, 'A');
  expect(here.map(kitKey)).toEqual(['A/k']);
  expect(others.map(kitKey)).toEqual(['B/b', 'mine']);
});

describe('fields this version does not know', () => {
  test('both copies’ are kept, and both phones agree where they differ', () => {
    const x = { ...kit('k'), one: 1, both: 'x' } as Kit;
    const y = { ...kit('k'), two: { deep: [2] }, both: 'y' } as Kit;
    const [ab] = mergeKits([x], [y]);
    const [ba] = mergeKits([y], [x]);
    expect(ab).toMatchObject({ one: 1, two: { deep: [2] } });
    expect(ab).toEqual(ba);
    const [late] = mergeKits([{ ...x, updatedAt: at + 1 }], [y]);
    expect(late).toMatchObject({ both: 'x' });
  });

  test('they cannot grow without end', () => {
    const big = { ...kit('k'), blob: 'x'.repeat(MAX_EXTRA_CHARS + 1), a: 1 } as Kit;
    expect(mergeKits([kit('k')], [big])[0]).not.toHaveProperty('blob');
    expect(mergeKits([], [big])[0]).not.toHaveProperty('blob');
    expect(mergeKits([], [big])[0]).toMatchObject({ a: 1 });
  });
});

test('the same kit is the same whatever order its items are in', () => {
  const items = [makeKitItem('Salsa', 'en', 'Pantry'), makeKitItem('Beef', 'en', 'Deli')];
  expect(sameKitKey(kit('k', 'A', { items }))).toBe(sameKitKey(kit('k', 'B', { items: [...items].reverse() })));
});

test('a note makes it another kit, an empty one does not', () => {
  const withNote = (note?: string) => sameKitKey(kit('k', 'A', { items: [{ ...makeKitItem('Salsa', 'en', 'Pantry'), note }] }));
  expect(withNote('hot')).not.toBe(withNote());
  expect(withNote('')).toBe(withNote());
});

test('the Kits screen shows just-you kits first, then each list that has any', () => {
  const kits = [kit('b', 'B'), kit('mine'), kit('gone', 'A', { deletedAt: at })];
  const groups = kitsByPlace(kits, L().lists);
  expect(groups.map((g) => [g.place, g.list?.id, g.kits.map(kitKey)])).toEqual([
    [JUST_YOU, undefined, ['mine']],
    ['B', 'B', ['B/b']],
  ]);
});

test('a kit left over from a deleted list shows as just yours, unless the same one is still somewhere', () => {
  const kits = [kit('k', 'A'), kit('k', 'left'), kit('own', 'left')];
  const groups = kitsByPlace(kits, L().lists);
  expect(groups.map((g) => [g.place, g.kits.map(kitKey)])).toEqual([
    [JUST_YOU, ['left/own']],
    ['A', ['A/k']],
  ]);
});

describe('bringing a deleted kit back', () => {
  test('it is back for everyone on the list, whoever deleted it', () => {
    const theirs = kit('k', 'A', { deletedAt: at + 5, updatedAt: at + 5 });
    useKitsStore.setState({ kits: [theirs] });
    expect(K().restoreKit('A/k')).toBe(true);
    expect(names('A')).toEqual(['Kit k']);
    expect(visibleKits(mergeKits([theirs], K().kits))).toHaveLength(1);
    expect(visibleKits(mergeKits(K().kits, [theirs]))).toHaveLength(1);
  });

  test('also when the deletion is dated ahead of this phone', () => {
    const ahead = Date.now() + 60_000;
    const theirs = kit('k', 'A', { deletedAt: ahead });
    useKitsStore.setState({ kits: [theirs] });
    K().restoreKit('A/k');
    expect(visibleKits(mergeKits(K().kits, [theirs]))).toHaveLength(1);
  });

  test('not one that is still there, unknown, or only went on under a new id', () => {
    useKitsStore.setState({ kits: [kit('k', 'A'), kit('old', 'A', { deletedAt: at, nowId: 'new' })] });
    expect(['A/k', 'A/none', 'A/old'].map((key) => K().restoreKit(key))).toEqual([false, false, false]);
  });
});

describe('doing something with a kit that went on under a new id in the meantime', () => {
  // The kit on B gets a new id when its copy on A goes, on this phone or another.
  const both = () =>
    useKitsStore.setState({ kits: ['A', 'B'].map((place) => kit('k', place)), hydrated: true });
  const kitOnB = () => {
    expect(names('B')).toHaveLength(1);
    return live('B')[0];
  };

  test('Undo for an item puts it back in the kit there is now', () => {
    both();
    const item = K().getKit('B/k')!.items[0];
    K().deleteKitItem('B/k', item.id);
    K().deleteKit('A/k');
    expect(kitOnB().id).not.toBe('k');
    K().restoreKitItems('B/k', [item]);
    expect(visibleKitItems(kitOnB()).map((it) => it.name)).toEqual(['Salsa']);
  });

  test('so does what was typed in a sheet that was open', () => {
    both();
    K().moveKit('A/k', JUST_YOU);
    K().setKitItemNote('B/k', 'salsa', 'the hot one');
    K().setKitItemName('B/k', 'salsa', 'Salsa verde');
    K().setKitItemQuantity('B/k', 'salsa', 3);
    K().addKitItem('B/k', 'Chips');
    K().renameKit('B/k', 'Taco night');
    expect(kitOnB()).toMatchObject({
      name: 'Taco night',
      items: [{ name: 'Salsa verde', quantity: 3, note: 'the hot one' }, { name: 'Chips' }],
    });
    expect(K().getKit('B/k')).toBe(kitOnB());
  });

  test('and deleting it deletes the one there is now', () => {
    both();
    K().deleteKit('A/k');
    K().deleteKit('B/k');
    expect(names('B')).toEqual([]);
  });
});

test('Undo for an item leaves alone what somebody else did with it since', () => {
  const theirs = kit('k', 'A');
  useKitsStore.setState({ kits: [theirs], hydrated: true });
  const item = K().getKit('A/k')!.items[0];
  K().deleteKitItem('A/k', item.id);
  // Someone who hadn't heard of that wrote a note a little later: it is back.
  const later = K().getKit('A/k')!.items[0].deletedAt! + 5000;
  const noted = { ...item, quantity: 4, note: 'the hot one', noteAt: later, updatedAt: later };
  K().mergeRemoteKits('A', [sent({ ...theirs, items: [noted], updatedAt: later })]);
  K().restoreKitItems('A/k', [item]);
  expect(K().getKit('A/k')!.items).toMatchObject([{ name: 'Salsa', quantity: 4, note: 'the hot one' }]);
  expect(K().getKit('A/k')!.items[0].deletedAt).toBeUndefined();
});

test('moved to a list that has the same kit: that one stays, also when somebody deleted it there just before', () => {
  for (const id of ['k', 'other']) {
    useKitsStore.setState({ kits: [kit('k', 'A'), kit(id, 'B', { name: 'Kit k' })], hydrated: true });
    const theirs = sent(kit(id, 'B', { deletedAt: Date.now() - 500, updatedAt: Date.now() - 500, name: 'Kit k' }));
    const key = K().moveKit('A/k', 'B')!;
    expect(live('B').map(kitKey)).toEqual([key]);
    K().mergeRemoteKits('B', [theirs]);
    expect(live('B').map(kitKey)).toEqual([key]);
    expect(live('A')).toEqual([]);
  }
});

test('moved to a list that has the same kit and one that differs: it opens the same one', () => {
  const differs = kit('k', 'B', { name: 'Kit k, changed' });
  useKitsStore.setState({ kits: [kit('k', 'A'), differs, kit('other', 'B', { name: 'Kit k' })], hydrated: true });
  expect(K().getKit(K().moveKit('A/k', 'B')!)!.name).toBe('Kit k');
  expect(names('B')).toEqual(['Kit k', 'Kit k, changed']);
});

test('a kit that is moved keeps its name, items, amounts and notes', () => {
  useKitsStore.setState({ kits: [kit('k', 'A')], hydrated: true });
  K().setKitItemQuantity('A/k', 'salsa', 7);
  K().setKitItemNote('A/k', 'salsa', 'the hot one');
  K().addKitItem('A/k', 'Chips', 'en', 'Snacks');
  for (const place of ['B', JUST_YOU, 'A']) {
    const key = K().moveKit(kitKey(visibleKits(K().kits)[0]), place)!;
    expect(visibleKits(K().kits)).toHaveLength(1);
    expect(K().getKit(key)).toMatchObject({
      name: 'Kit k',
      items: [{ name: 'Salsa', quantity: 7, note: 'the hot one', category: 'Pantry' }, { name: 'Chips', quantity: 1, category: 'Snacks' }],
    });
  }
});

test('Undo for an item, or typing, in a kit that somebody just deleted does not delete it anew', () => {
  const before = kit('k', 'A');
  useKitsStore.setState({ kits: [before], hydrated: true });
  const item = K().getKit('A/k')!.items[0];
  K().deleteKitItem('A/k', item.id);
  const gone = K().getKit('A/k')!.updatedAt + 100;
  K().mergeRemoteKits('A', [sent({ ...before, deletedAt: gone, updatedAt: gone })]);
  K().restoreKitItems('A/k', [item]);
  K().renameKit('A/k', 'Renamed');
  K().addKitItem('A/k', 'Chips');
  expect(names('A')).toEqual([]);
  // They undo it: the kit is back here too.
  K().mergeRemoteKits('A', [sent({ ...before, updatedAt: gone + 1 })]);
  expect(names('A')).toEqual(['Renamed']);
  expect(visibleKitItems(live('A')[0]).map((it) => it.name)).toEqual(['Salsa', 'Chips']);
});
