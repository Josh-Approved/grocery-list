/**
 * The rules for what a usable list, item, kit and kit item is (../validate.ts).
 *
 * What a bad message or a bad saved row does to the APP is covered by
 * hostileInput.test.ts and hydrateRepair.test.tsx. This file covers what makes
 * the rules safe to apply on every phone: they leave alone whatever the app
 * made, they depend on nothing but the record, a repair never beats a healthy
 * copy, and phones that meet the same bad record still end up agreeing.
 *
 * The sync simulations (syncSim, intentFuzz) also pass every message they
 * exchange through receivedList and fail if it comes back changed.
 */

import { readFileSync } from 'fs';
import { join } from 'path';
import {
  MAX_RECORDS,
  receivedKits,
  receivedList,
  usableItem,
  usableKit,
  usableKitItem,
  usableList,
} from '../validate';
import { mergeList } from '../merge';
import { mergeKits } from '../mergeKits';
import { makeItem, makeList, type GroceryItem, type GroceryList } from '../../data/list';
import { makeKit, makeKitItem, type Kit } from '../../data/kit';

const KEY = 'Q'.repeat(43) + '='; // 32 bytes in base64, like every real one
const AT = 1_790_000_000_000;

const json = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
function item(over: object = {}): GroceryItem {
  return { ...makeItem('Milk'), id: 'i1', addedAt: AT, updatedAt: AT, checkedUpdatedAt: AT, ...over };
}
function list(over: object = {}): GroceryList {
  return {
    ...makeList('Weekly shop'),
    id: 'l1',
    nameUpdatedAt: AT,
    createdAt: AT,
    updatedAt: AT,
    items: [item()],
    shareIdentity: { secret: KEY, createdAt: AT },
    ...over,
  };
}
function kit(over: object = {}): Kit {
  return {
    ...makeKit('Tacos'),
    id: 'k1',
    nameUpdatedAt: AT,
    createdAt: AT,
    updatedAt: AT,
    items: [{ ...makeKitItem('Salsa'), id: 'ki1', updatedAt: AT }],
    ...over,
  };
}

describe('what the app makes is left exactly alone', () => {
  const states = JSON.parse(
    readFileSync(join(__dirname, '../../../qa/compat/states-1.0.15.json'), 'utf8')
  ) as { lists: GroceryList[]; kits: Kit[][] };

  test('lists made by 1.0.15', () => {
    expect(states.lists.length).toBeGreaterThan(20);
    for (const l of states.lists) {
      const before = json(l);
      expect(usableList(l)).toBe(l);
      expect(receivedList(l)).toBe(l);
      expect(l).toEqual(before);
    }
  });

  test('kits made by 1.0.15', () => {
    expect(states.kits.length).toBeGreaterThan(3);
    for (const kits of states.kits) {
      const before = json(kits);
      expect(receivedKits(kits)).toBe(kits);
      expect(kits).toEqual(before);
    }
  });

  test('records from before the newer dates existed', () => {
    const { checkedUpdatedAt: _c, ...oldItem } = item();
    const { nameUpdatedAt: _n, ...oldList } = list({ items: [oldItem] });
    expect(usableList(oldList)).toBe(oldList);
  });

  test('fields a later version adds, on any record', () => {
    const later = { later: { deep: ['kept', 1, null] } };
    const l = { ...list({ items: [{ ...item(), ...later }] }), ...later };
    const k = { ...kit({ items: [{ ...makeKitItem('Salsa'), ...later }] }), ...later };
    expect(usableList(l)).toBe(l);
    expect(usableKit(k)).toBe(k);
  });
});

/** One bad thing at a time, on a record that is otherwise fine. */
const BAD_ITEMS: [string, object][] = [
  ['a category that is not text', { category: 7 }],
  ['a blank category', { category: ' ' }],
  ['no quantity', { quantity: undefined }],
  ['a quantity that is text', { quantity: '3' }],
  ['a note that is a record', { note: { a: 1 } }],
  ['a last change that is text', { updatedAt: 'today' }],
  ['a negative last change', { updatedAt: -5 }],
  ['a deletion date that is text', { deletedAt: 'yes' }],
  ['no id', { id: undefined }],
  ['a field nested past any sense', { extra: JSON.parse('['.repeat(200) + ']'.repeat(200)) }],
];

describe('a repair', () => {
  test.each(BAD_ITEMS)('keeps the item, and is itself fine: %s', (_label, bad) => {
    const raw = item(bad);
    const before = json(raw);
    const fixed = usableItem(raw)!;
    expect(fixed).not.toBe(raw);
    expect(fixed.name).toBe('Milk');
    expect(usableItem(fixed)).toBe(fixed);
    expect(json(raw)).toEqual(before); // what was handed in is not touched
    expect(usableItem(item(bad))).toEqual(fixed); // and the answer never varies
  });

  test.each(BAD_ITEMS.filter(([label]) => !/no id|nested/.test(label)))(
    'never replaces a healthy copy, whichever comes first: %s',
    (_label, bad) => {
      const healthy = list({ items: [item({ note: 'the blue one', updatedAt: AT - 1000 })] });
      const damaged = usableList(list({ items: [item(bad)] }))!;
      expect(mergeList(healthy, damaged).items).toEqual(healthy.items);
      expect(mergeList(damaged, healthy).items).toEqual(healthy.items);
    }
  );

  test('brings an amount into range without losing its date', () => {
    expect(usableItem(item({ quantity: 5000 }))).toEqual(item({ quantity: 99 }));
    expect(usableItem(item({ quantity: 0 }))).toEqual(item({ quantity: 1 }));
    expect(usableItem(item({ quantity: 2.4 }))).toEqual(item({ quantity: 2 }));
  });

  test('of a check mark costs only the check mark', () => {
    const fixed = usableItem(item({ checked: 'yes', checkedAt: AT, quantity: 3 }))!;
    expect(fixed).toEqual({
      ...item({ quantity: 3 }),
      checked: false,
      checkedAt: undefined,
      checkedUpdatedAt: undefined,
    });
  });

  test('of a deletion is still a deletion, with its date', () => {
    const gone = usableItem(item({ name: null, category: null, note: 5, deletedAt: AT, updatedAt: AT }))!;
    expect(gone).toMatchObject({ id: 'i1', name: '', deletedAt: AT, updatedAt: AT });
    const here = list({ items: [item({ updatedAt: AT - 1000 })] });
    expect(mergeList(here, list({ items: [gone] })).items[0].deletedAt).toBe(AT);
  });

  test('gives rows without an id the same id on every phone, and different rows different ones', () => {
    const rows = ['Milk', 'Eggs'].map((name) => ({ ...item({ name }), id: undefined }));
    const [a, b] = [usableList(list({ items: rows }))!, usableList(json(list({ items: rows })))!];
    expect(a.items.map((it) => it.id)).toEqual(b.items.map((it) => it.id));
    expect(new Set(a.items.map((it) => it.id)).size).toBe(2);
  });

  test('of a name keeps the list, and never renames the other phone', () => {
    for (const name of [undefined, 5, '', '  ']) {
      const fixed = usableList(list({ name }))!;
      expect(fixed.name).toBe('Groceries');
      expect(mergeList(list(), fixed).name).toBe('Weekly shop');
      expect(mergeList(fixed, list()).name).toBe('Weekly shop');
      expect(mergeKits([kit()], [usableKit(kit({ name }))!])[0].name).toBe('Tacos');
    }
  });

  test('of an aisle order never replaces a healthy one', () => {
    const healthy = list({ categoryOrder: ['Deli', 'Produce'], updatedAt: AT - 1000 });
    for (const categoryOrder of [undefined, 'Deli', [null, 'Deli', '']]) {
      const fixed = usableList(list({ categoryOrder }))!;
      expect(mergeList(healthy, fixed).categoryOrder).toEqual(['Deli', 'Produce']);
      expect(mergeList(fixed, healthy).categoryOrder).toEqual(['Deli', 'Produce']);
    }
    expect(usableList(list({ categoryOrder: [null, 'Deli', ''] }))!.categoryOrder).toEqual(['Deli']);
  });

  test('of a deletion date brings nothing back and deletes nothing', () => {
    const fixed = usableKit(kit({ deletedAt: 'soon' }))!;
    expect(fixed.deletedAt).toBeUndefined();
    const gone = kit({ deletedAt: AT + 1, updatedAt: AT + 1 });
    expect(mergeKits([gone], [fixed])[0].deletedAt).toBe(AT + 1);
    expect(mergeKits([kit()], [fixed])[0].deletedAt).toBeUndefined();
  });

  test('of a creation date does not make the record look older than it is', () => {
    expect(mergeList(list(), usableList(list({ createdAt: 'x' }))!).createdAt).toBe(AT);
  });
});

describe('a field nested past any sense is left out, whatever it is called', () => {
  const deep = '['.repeat(20_000) + ']'.repeat(20_000);
  const parsed = <T>(record: object, name: string): T =>
    JSON.parse(JSON.stringify({ ...record, '@@': 0 }).replace('"@@":0', `"${name}":${deep}`)) as T;
  const names = ['later', 'constructor', 'toString', 'hasOwnProperty', '__proto__'];

  test.each([...names, 'items'])('on an item or a kit item: %s', (name) => {
    for (const fixed of [usableItem(parsed(item(), name)), usableKitItem(parsed(item(), name))]) {
      expect(Object.keys(fixed!)).not.toContain(name);
      expect(() => JSON.stringify(fixed)).not.toThrow();
      expect(fixed).toMatchObject({ id: 'i1', name: 'Milk', updatedAt: AT });
    }
  });

  test.each(names)('on a list or a kit: %s', (name) => {
    for (const fixed of [usableList(parsed(list(), name)), usableKit(parsed(kit(), name))]) {
      expect(Object.keys(fixed!)).not.toContain(name);
      expect(() => JSON.stringify(fixed)).not.toThrow();
      expect(fixed!.items).toHaveLength(1);
    }
  });

  test('and one that is not too deep stays, even under those names', () => {
    for (const name of [...names, 'items']) {
      const it0 = JSON.parse(JSON.stringify({ ...item(), '@@': 0 }).replace('"@@":0', `"${name}":[[1]]`));
      expect(usableItem(it0)).toBe(it0);
    }
    // As deep as a field may be, on an item inside a list: the list's own check must not remove its items.
    const just = item({ later: JSON.parse('['.repeat(50) + ']'.repeat(50)) });
    const l = list({ items: [just] });
    expect(usableList(l)).toBe(l);
  });
});

describe('what is left out', () => {
  test.each<[string, unknown]>([
    ['nothing', null],
    ['text', 'Milk'],
    ['a list', []],
    ['a row with no name', item({ name: undefined })],
    ['a deletion that does not say of what', item({ id: undefined, deletedAt: AT })],
  ])('a row that is %s', (_label, row) => {
    expect(usableItem(row)).toBeNull();
    expect(usableKitItem(row)).toBeNull();
    const kept = usableList(list({ items: [row, item()] }))!;
    expect(kept.items).toEqual([item()]);
  });

  test.each<[string, object]>([
    ['no items', { items: undefined }],
    ['items that are null', { items: null }],
    ['items that are a record', { items: {} }],
    ['no id', { id: undefined }],
  ])('a list or kit with %s, rather than calling it empty', (_label, bad) => {
    expect(usableList(list(bad))).toBeNull();
    expect(usableKit(kit(bad))).toBeNull();
    expect(receivedKits([kit(bad), kit()])).toEqual([kit()]);
  });

  test('comes to no harm when a phone that kept it sends it later', () => {
    const good = list({ items: [item(), item({ id: 'i2', name: 'Eggs' })] });
    const partly = usableList(list({ items: [item(), null] }))!;
    expect(mergeList(partly, good).items).toEqual(good.items);
    expect(mergeList(good, partly).items).toEqual(good.items);
  });
});

describe('two phones that meet the same bad records', () => {
  test('agree, in whatever order things reach them', () => {
    const bad = BAD_ITEMS.map(([, over], i) =>
      list({ items: [item({ id: `i${i}`, name: `Item ${i}`, ...over })], updatedAt: AT + i })
    );
    const healthy = list({
      items: BAD_ITEMS.map((_, i) => item({ id: `i${i}`, name: `Item ${i}`, quantity: 2 })),
    });
    const messages = [...bad, healthy];
    const afterwards = (order: GroceryList[]) => {
      const end = order.map((m) => receivedList(json(m))!).reduce(mergeList, list({ items: [] }));
      return [...end.items].sort((a, b) => a.id.localeCompare(b.id));
    };
    const forwards = afterwards(messages);
    expect(afterwards([...messages].reverse())).toEqual(forwards);
    expect(afterwards([...messages, ...messages])).toEqual(forwards);
    for (const it of healthy.items) {
      expect(forwards.find((x) => x.id === it.id)).toBeDefined();
    }
  });
});

describe('any text is an id, and stays the id it is', () => {
  test.each([['a space', ' '], ['nothing at all', ''], ['spaces around it', ' i1 '], ['a word', 'constructor']])(
    'on every kind of record: %s',
    (_label, id) => {
      const [i, ki] = [item({ id }), { ...makeKitItem('Salsa'), id }];
      const [l, k] = [list({ id, items: [i] }), kit({ id, items: [ki] })];
      expect(usableItem(i)).toBe(i);
      expect(usableKitItem(ki)).toBe(ki);
      expect(usableList(l)).toBe(l);
      expect(usableKit(k)).toBe(k);
      const gone = item({ id, deletedAt: AT });
      expect(usableItem(gone)).toBe(gone);
    }
  );
});

describe('sharing keys', () => {
  test('one that is in use stays, whatever its length', () => {
    for (const bytes of [1, 12, 30, 31, 32, 33, 64]) {
      const l = list({ shareIdentity: { secret: Buffer.alloc(bytes, 7).toString('base64'), createdAt: AT } });
      expect(usableList(l)).toBe(l);
      expect(receivedList(l)).toBe(l);
    }
  });

  test('one that cannot work is dropped, and the list stays', () => {
    for (const shareIdentity of ['x', 5, null, {}, { secret: 'short', createdAt: AT }]) {
      const fixed = usableList(list({ shareIdentity }))!;
      expect(fixed).not.toHaveProperty('shareIdentity');
      expect(fixed.items).toEqual([item()]);
      expect(fixed.updatedAt).toBe(AT);
    }
  });

  test('a good one with a bad date stays usable', () => {
    const fixed = usableList(list({ shareIdentity: { secret: KEY, createdAt: 'x' } }))!;
    expect(fixed.shareIdentity).toEqual({ secret: KEY, createdAt: 0 });
  });
});

describe('how much is accepted', () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => item({ id: `i${i}` }));

  test('a full message is, one more is not', () => {
    const full = list({ items: many(MAX_RECORDS) });
    expect(receivedList(full)).toBe(full);
    expect(receivedList(list({ items: many(MAX_RECORDS + 1) }))).toBeNull();
    expect(receivedKits(Array.from({ length: MAX_RECORDS + 1 }, () => kit()))).toBeNull();
    expect(receivedKits([kit({ items: many(MAX_RECORDS + 1) }), kit()])).toEqual([kit()]);
  });

  test('never applies to what is already saved on the phone', () => {
    const big = list({ items: many(MAX_RECORDS + 1) });
    expect(usableList(big)).toBe(big);
  });
});

test.each([
  ['list', usableList],
  ['kit', usableKit],
])('a %s whose date is missing counts as oldest, so it never beats a healthy copy', (_what, usable) => {
  for (const updatedAt of [undefined, 'yesterday', -1]) {
    const repaired = usable({ id: 'x', name: 'Weekly', items: [], createdAt: 5, updatedAt });
    expect(repaired?.updatedAt).toBe(0);
  }
});

describe('the date of a note', () => {
  test.each([
    ['an item', usableItem, item],
    ['a kit item', usableKitItem, () => kit().items[0]],
  ])('%s: a good one stays, a bad one is dropped and the words stay', (_what, usable, make) => {
    const good = { ...make(), note: 'the red one', noteAt: AT, noteOf: 'mark' };
    expect(usable(good)).toBe(good);
    for (const bad of [{ noteAt: 'x' }, { noteAt: -1 }, { noteOf: 7 }]) {
      const fixed = usable({ ...good, ...bad })!;
      expect(fixed).toMatchObject({ note: 'the red one', updatedAt: AT });
      expect(fixed.noteAt).toBeUndefined();
      expect(fixed.noteOf).toBeUndefined();
    }
  });

  test('a kit item whose note is not text loses it, and counts as oldest', () => {
    const fixed = usableKitItem({ ...kit().items[0], note: { a: 1 } })!;
    expect(fixed.note).toBeUndefined();
    expect(fixed.updatedAt).toBe(0);
  });
});
