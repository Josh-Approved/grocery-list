import { MAX_NOTE, addLine, datedNote, kitLine, mergeNote, noteDate, noteMark, withNote, withoutKitLines } from '../note';
import { makeItem, makeList, type GroceryItem } from '../list';
import { mergeList } from '../../sync/merge';
import { mergeRecordSet } from '../../sync/mergeRecordSet';
import { mergeList as mergeList1015 } from '../../../qa/compat/phone-1.0.15/sync/merge';

const row = (over: Partial<GroceryItem>): GroceryItem => ({ ...makeItem('Flour'), id: 'i1', addedAt: 1, checkedUpdatedAt: 1, ...over });
const merge = (a: GroceryItem, b: GroceryItem) => mergeRecordSet([a], [b], mergeNote)[0];
/** What 1.0.15 does: one date for the whole item. */
const oldMerge = (a: GroceryItem, b: GroceryItem) => mergeRecordSet([a], [b])[0];

describe('a note has a date of its own', () => {
  const base = row({ note: 'white', updatedAt: 100 });
  const renoted = { ...withNote(base, 'wholemeal', 200), updatedAt: 200 };
  const recounted = { ...datedNote(base), quantity: 3, updatedAt: 300 };

  test('a number changed elsewhere, even later, does not undo it', () => {
    for (const merged of [merge(renoted, recounted), merge(recounted, renoted)]) {
      expect(merged).toMatchObject({ note: 'wholemeal', quantity: 3, updatedAt: 301 });
      expect(noteDate(merged)).toBe(200);
    }
  });

  test('a phone on 1.0.15 ends up with the same item', () => {
    const merged = merge(renoted, recounted);
    expect(oldMerge(recounted, merged)).toEqual(merged);
    expect(oldMerge(renoted, merged)).toEqual(merged);
    expect(merge(merged, recounted)).toBe(merged);
  });

  test('the same between whole lists, one of them on 1.0.15', () => {
    const shared = { ...makeList('Weekly'), id: 'l', shareIdentity: { secret: 'k', createdAt: 1 } };
    const listOf = (it: GroceryItem) => ({ ...shared, items: [it], updatedAt: it.updatedAt });
    // It changes the number and passes on the date of the note it had.
    const theirs = listOf({ ...withNote(base, 'white', 100), quantity: 3, updatedAt: 300 });
    const mine = mergeList(listOf(renoted), theirs);
    expect(mine.items[0]).toMatchObject({ note: 'wholemeal', quantity: 3 });
    expect(mergeList1015(theirs, mine).items[0]).toEqual(mine.items[0]);
  });

  test('clearing one counts as writing it', () => {
    const cleared = { ...withNote(base, '', 200), updatedAt: 200 };
    expect(merge(cleared, recounted).note).toBeUndefined();
    expect(merge(cleared, recounted).quantity).toBe(3);
  });

  test('words changed or cleared on 1.0.15 count from the item date', () => {
    const typedThere = { ...renoted, note: 'spelt', updatedAt: 250 };
    expect(noteDate(typedThere)).toBe(250);
    expect(merge(typedThere, recounted)).toMatchObject({ note: 'spelt', quantity: 3 });
    const { note: _note, ...rest } = renoted;
    expect(merge({ ...rest, updatedAt: 250 } as GroceryItem, recounted).note).toBeUndefined();
  });

  test('an item that never had a note does not clear one', () => {
    const never = row({ updatedAt: 500, quantity: 2 });
    expect(merge(never, renoted)).toMatchObject({ note: 'wholemeal', quantity: 2 });
  });

  test('between two copies without a date for the note, the later item decides, as before', () => {
    expect(merge(row({ updatedAt: 9 }), base).note).toBe('white');
    const later = row({ updatedAt: 900 });
    expect(merge(later, base)).toBe(later);
  });

  test('a deleted item is left alone, and the date of a deletion is not one for its note', () => {
    const gone = { ...recounted, deletedAt: 400, updatedAt: 400 };
    expect(merge(gone, renoted)).toBe(gone);
    const back = { ...renoted, updatedAt: 600 };
    expect(merge(row({ note: 'white', updatedAt: 500, deletedAt: 500 }), back)).toBe(back);
  });

  test('a date that runs ahead of the item counts no further than the item', () => {
    expect(noteDate({ ...withNote(base, 'x', 9e12), updatedAt: 150 })).toBe(150);
  });
});

test('three copies met in any order end up the same once all have met', () => {
  let seed = 7;
  const rand = (n: number) => (seed = (seed * 16807) % 2147483647) % n;
  for (let run = 0; run < 3000; run++) {
    const copies = [0, 1, 2].map(() => {
      const at = 1 + rand(6);
      const r = row({ note: ['a', 'b', undefined][rand(3)], quantity: 1 + rand(2), updatedAt: at });
      const dated = rand(2) ? datedNote({ ...r, updatedAt: 1 + rand(at) }) : r;
      return { ...dated, updatedAt: at, ...(rand(6) === 0 ? { deletedAt: at } : {}) };
    });
    let phones = [...copies];
    for (let round = 0; round < 6; round++) {
      const order = [rand(3), rand(3), rand(3)];
      phones = phones.map((p) => order.reduce((acc, i) => merge(acc, phones[i]), p));
    }
    for (let round = 0; round < 4; round++) {
      phones = phones.map((p) => phones.reduce(merge, p));
    }
    const text = phones.map((p) => JSON.stringify([p.note ?? '', p.quantity, p.updatedAt, p.deletedAt ?? 0]));
    expect(new Set(text).size).toBe(1);
  }
});

test('changed in the same instant here and on 1.0.15: meeting the same copy again changes nothing', () => {
  const old = row({ quantity: 2, updatedAt: 9 });
  const ours = { ...datedNote(row({ quantity: 3, updatedAt: 1 })), updatedAt: 9 };
  for (const met of [merge(old, ours), merge(ours, old)]) {
    expect(met.quantity).toBe(2);
    for (const again of [merge(met, ours), merge(ours, met), merge(met, old), oldMerge(old, met), oldMerge(ours, met)]) expect(again).toEqual(met);
  }
});

describe('the lines a kit brings', () => {
  test('a line names its kit, and only when there is something to say', () => {
    expect(kitLine('500 g', 'Lasagna')).toBe('500 g · Lasagna');
    expect(kitLine('big\n one ', 'Lasagna')).toBe('big one · Lasagna');
    expect(kitLine('  ', 'Lasagna')).toBeUndefined();
  });

  test('lines join, the same one once, and nothing there is ever cut', () => {
    expect(addLine('for Ana', '500 g · Lasagna')).toBe('for Ana\n500 g · Lasagna');
    expect(addLine('500 g · Lasagna', '500 g · Lasagna')).toBe('500 g · Lasagna');
    const long = 'x'.repeat(MAX_NOTE - 3);
    expect(addLine(long, 'more')).toBe(long);
    const longer = 'x'.repeat(MAX_NOTE * 2);
    expect(addLine(longer, 'more')).toBe(longer);
  });

  test('taking them out leaves what a person wrote', () => {
    expect(withoutKitLines('for Ana\n500 g · Lasagna\n2 · Tacos', ['Lasagna', 'Tacos'])).toBe('for Ana');
    expect(withoutKitLines('500 g · Lasagna', ['Lasagna'])).toBeUndefined();
  });
});

test('the mark tells words apart and says nothing is nothing', () => {
  expect(noteMark(undefined)).toBe('');
  expect(noteMark('')).toBe('');
  expect(new Set(['a', 'b', 'ab', 'ba', 'a ', '500 g', '600 g'].map(noteMark)).size).toBe(7);
});
