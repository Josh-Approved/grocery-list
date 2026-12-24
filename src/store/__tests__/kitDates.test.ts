/**
 * Kits dated ahead of time by a phone whose clock is wrong.
 *
 * Two phones show the same kit only if both keep the dates they were sent, so a
 * received or saved date is never changed. What a person does to such a kit is
 * dated just after it instead, which makes it win on every phone.
 */

jest.mock('../db', () => ({
  loadAllKits: jest.fn(async () => []),
  saveKit: jest.fn(async () => {}),
}));

import { useKitsStore } from '../kits';
import { loadAllKits, saveKit } from '../db';
import { mergeKits } from '../../sync/mergeKits';
import { _resetForTest as resetClock } from '../../sync/clock';
import { makeKit, makeKitItem, visibleKitItems, type Kit } from '../../data/kit';

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
const AHEAD: [string, number][] = [
  ['hours', 5 * HOUR],
  ['a day and a half', 1.5 * DAY],
  ['three days', 3 * DAY],
  ['ten years', 3650 * DAY],
];

const copy = (k: Kit): Kit => JSON.parse(JSON.stringify(k)) as Kit;
const K = () => useKitsStore.getState();
const mine = () => K().getKit('k1')!;
/** What a person sees of it, deleted or not. */
const seen = (k: Kit) =>
  k.deletedAt != null
    ? 'deleted'
    : [k.name, ...visibleKitItems(k).map((it) => `${it.quantity} ${it.name} (${it.category})`).sort()];

function dated(at: number, over: Partial<Kit> = {}): Kit {
  return {
    ...makeKit('Tacos'),
    id: 'k1',
    createdAt: at,
    nameUpdatedAt: at,
    updatedAt: at,
    items: ['Salsa', 'Beef'].map((name) => ({ ...makeKitItem(name, 'en', 'Pantry'), id: name, updatedAt: at })),
    ...over,
  };
}

/** A launch: the store starts empty and reads the disk. */
async function openWith(...saved: Kit[]): Promise<void> {
  resetClock();
  useKitsStore.setState({ kits: [], hydrated: false });
  (loadAllKits as jest.Mock).mockResolvedValueOnce(saved);
  await K().hydrate();
}

beforeEach(() => {
  resetClock();
  useKitsStore.setState({ kits: [], hydrated: true });
  (saveKit as jest.Mock).mockClear();
});

describe.each(AHEAD)('a kit dated %s ahead', (_label, ahead) => {
  const theirs = () => dated(Date.now() + ahead);

  test('arrives as it was sent, and is saved that way', () => {
    const sent = theirs();
    K().mergeRemoteKits([copy(sent)]);
    expect(mine()).toEqual(copy(sent));
    expect(saveKit).toHaveBeenLastCalledWith(copy(sent));
  });

  test('replaces an earlier copy, as it does on the phone that sent it', () => {
    K().mergeRemoteKits([dated(Date.now())]);
    const sent = { ...theirs(), name: 'Fish tacos' };
    sent.items[1].deletedAt = sent.updatedAt;
    K().mergeRemoteKits([copy(sent)]);
    expect(seen(mine())).toEqual(['Fish tacos', '1 Salsa (Pantry)']);
    K().mergeRemoteKits([{ ...copy(sent), deletedAt: sent.updatedAt }]);
    expect(seen(mine())).toBe('deleted');
  });

  test('opens as it was saved, and nothing is written back', async () => {
    const saved = copy(theirs());
    await openWith(saved);
    expect(mine()).toBe(saved);
    expect(saveKit).not.toHaveBeenCalled();
  });

  test.each<[string, () => void, unknown]>([
    ['renaming it', () => K().renameKit('k1', 'My tacos'), ['My tacos', '1 Beef (Pantry)', '1 Salsa (Pantry)']],
    ['an amount', () => K().setKitItemQuantity('k1', 'Salsa', 4), ['Tacos', '1 Beef (Pantry)', '4 Salsa (Pantry)']],
    ['adding one it has', () => K().addKitItem('k1', 'Salsa'), ['Tacos', '1 Beef (Pantry)', '2 Salsa (Pantry)']],
    ['adding a new one', () => K().addKitItem('k1', 'Lime', 'en', 'Produce'), ['Tacos', '1 Beef (Pantry)', '1 Lime (Produce)', '1 Salsa (Pantry)']],
    ['renaming an item', () => K().setKitItemName('k1', 'Beef', 'Tofu'), ['Tacos', '1 Salsa (Pantry)', '1 Tofu (Pantry)']],
    ['moving an item', () => K().recategorizeKitItem('k1', 'Beef', 'Deli'), ['Tacos', '1 Beef (Deli)', '1 Salsa (Pantry)']],
    ['deleting an item', () => K().deleteKitItem('k1', 'Beef'), ['Tacos', '1 Salsa (Pantry)']],
    [
      'undoing that',
      () => {
        const before = mine().items.filter((it) => it.id === 'Beef');
        K().deleteKitItem('k1', 'Beef');
        K().restoreKitItems('k1', before);
      },
      ['Tacos', '1 Beef (Pantry)', '1 Salsa (Pantry)'],
    ],
    ['deleting it', () => K().deleteKit('k1'), 'deleted'],
  ])('what is done to it here stays done, on both phones: %s', async (_what, edit, expected) => {
    const sent = theirs();
    for (const arrive of [() => K().mergeRemoteKits([copy(sent)]), () => openWith(copy(sent))]) {
      await arrive();
      edit();
      expect(seen(mine())).toEqual(expected);
      const [there] = mergeKits([copy(sent)], [copy(mine())]);
      K().mergeRemoteKits([copy(sent)]);
      expect(seen(mine())).toEqual(expected);
      expect(seen(there)).toEqual(expected);
      useKitsStore.setState({ kits: [] });
    }
  });
});

test('undoing a deletion wins even when the deletion was dated ahead', () => {
  const at = Date.now();
  K().mergeRemoteKits([dated(at)]);
  const before = mine().items.filter((it) => it.id === 'Beef');
  const sent = dated(at);
  sent.items[1].deletedAt = at + 30 * DAY;
  K().mergeRemoteKits([copy(sent)]);
  K().restoreKitItems('k1', before);
  K().mergeRemoteKits([copy(sent)]);
  expect(seen(mine())).toEqual(['Tacos', '1 Beef (Pantry)', '1 Salsa (Pantry)']);
});

test('a kit from before names had their own date can be renamed', () => {
  const { nameUpdatedAt: _none, ...old } = dated(Date.now() + 30 * DAY);
  K().mergeRemoteKits([copy(old as Kit)]);
  K().renameKit('k1', 'My tacos');
  K().mergeRemoteKits([copy(old as Kit)]);
  expect(mine().name).toBe('My tacos');
});

test('a date that is ahead stays where it was: what is healthy beside it keeps ordinary dates', () => {
  const now = Date.now();
  const k = dated(now);
  k.items[1].updatedAt = now + 3650 * DAY;
  K().mergeRemoteKits([k]);
  K().setKitItemQuantity('k1', 'Beef', 3);
  K().setKitItemQuantity('k1', 'Salsa', 3);
  K().renameKit('k1', 'My tacos');
  const [salsa, beef] = mine().items;
  expect(beef.updatedAt).toBe(now + 3650 * DAY + 1);
  for (const at of [salsa.updatedAt, mine().updatedAt, mine().nameUpdatedAt]) {
    expect(at).toBeLessThanOrEqual(now + DAY + 60_000);
  }
});

test('after a kit arrives from a slightly fast phone, whatever is made here is dated after it', () => {
  const at = Date.now() + 5 * HOUR;
  K().mergeRemoteKits([dated(at)]);
  expect(K().getKit(K().createKit('Curry'))!.updatedAt).toBeGreaterThan(at);
});

test('an edit to a kit with an ordinary date is dated now, so it beats an earlier edit on another phone', () => {
  const start = Date.now();
  K().mergeRemoteKits([dated(start - HOUR)]);
  K().renameKit('k1', 'My tacos');
  K().setKitItemQuantity('k1', 'Salsa', 3);
  const salsa = mine().items.find((it) => it.id === 'Salsa')!;
  for (const at of [salsa.updatedAt, mine().updatedAt, mine().nameUpdatedAt]) {
    expect(at).toBeGreaterThanOrEqual(start);
  }
});
