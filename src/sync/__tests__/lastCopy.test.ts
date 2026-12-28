/** What may still go out for a list that was deleted on this phone (lastCopy.ts). */
import { makeItem, makeList, MAX_TOMBSTONES, visibleItems, type GroceryItem, type GroceryList } from '../../data/list';
import { lastCopy } from '../lastCopy';

const DAY = 24 * 3600 * 1000;
const now = 1_766_800_000_000;
const item = (id: string, days: number, more: Partial<GroceryItem> = {}): GroceryItem => ({
  ...makeItem(id, 'en', 'Other'), id, addedAt: now - days * DAY, updatedAt: now - days * DAY, ...more,
});
const list = (...items: GroceryItem[]): GroceryList => ({
  ...makeList('Home'), createdAt: now - 90 * DAY, updatedAt: now - 90 * DAY, items, shareIdentity: { secret: 's', createdAt: 0 },
});
const names = (l: GroceryList | null) => l && visibleItems(l).map((it) => it.name).sort();

test('what the others have, and what was added here since', () => {
  const ours = list(item('Milk', 40), item('Rice', 40, { quantity: 4, updatedAt: now - DAY }), item('Eggs', 1));
  const theirs = list(item('Rice', 40), item('Bread', 2));
  const last = lastCopy(ours, [theirs], now);
  expect(names(last)).toEqual(['Bread', 'Eggs', 'Rice']);
  expect(last!.items.find((it) => it.id === 'Rice')!.quantity).toBe(4);
  expect(last!.id).toBe(ours.id);
});

test('what anyone deleted stays deleted, however late it was changed here', () => {
  const gone = item('Milk', 40, { deletedAt: now - 5 * DAY, updatedAt: now - 5 * DAY });
  const ours = list(item('Milk', 40, { quantity: 2, updatedAt: now }));
  expect(names(lastCopy(ours, [list(gone), list(item('Milk', 40))], now))).toEqual([]);
});

test('what was deleted here is said', () => {
  const ours = list(item('Milk', 40, { deletedAt: now - DAY, updatedAt: now - DAY }));
  expect(names(lastCopy(ours, [list(item('Milk', 40))], now))).toEqual([]);
});

test('with more deleted than a phone remembers, only what is newer than those', () => {
  const dead = Array.from({ length: MAX_TOMBSTONES }, (_, i) => item(`d${i}`, 9, { deletedAt: now - 3 * DAY, updatedAt: now - 3 * DAY }));
  const ours = list(item('Milk', 5), item('Eggs', 2));
  expect(names(lastCopy(ours, [list()], now))).toEqual(['Eggs', 'Milk']);
  expect(names(lastCopy(ours, [list(...dead)], now))).toEqual(['Eggs']);
});

test('nothing without a copy from anyone', () => {
  expect(lastCopy(list(item('Milk', 1)), [], now)).toBeNull();
});
