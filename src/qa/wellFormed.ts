/**
 * What a healthy record looks like, for tests. NOT a test file and never
 * bundled: nothing in the app imports it.
 *
 * Tests that feed the app damaged data ask one question afterwards: is
 * everything the app kept still something its screens, its merge and its
 * database can use? These helpers answer it by listing what is wrong, so a
 * failure names the field. They accept every state the app itself can produce,
 * including records from old versions that lack newer fields, and they ignore
 * fields they don't know.
 */

import { MAX_QTY } from '../data/list';
import { MAX_SKEW_MS } from '../sync/clock';

type Obj = { [k: string]: unknown };

const isObj = (v: unknown): v is Obj =>
  v !== null && typeof v === 'object' && !Array.isArray(v);

/** A list's stamps may run ahead of this phone by the clock's own allowance, plus
 *  a minute for the ticks a test itself makes. A kit's may be any date at all:
 *  they are kept as they were sent, so that every phone shows the same kit. */
const latest = (): number => Date.now() + MAX_SKEW_MS + 60_000;

function stamp(o: Obj, key: string, required: boolean, where: string, limit = latest()): string[] {
  const v = o[key];
  if (v === undefined || v === null) return required ? [`${where}.${key} is missing`] : [];
  if (typeof v !== 'number' || !Number.isFinite(v)) return [`${where}.${key} is not a number`];
  if (v < 0) return [`${where}.${key} is negative`];
  if (v > limit) return [`${where}.${key} is in the far future`];
  return [];
}

/** Ids may be blank: any text is one. */
function text(o: Obj, key: string, where: string, allowBlank = false): string[] {
  const v = o[key];
  if (typeof v !== 'string') return [`${where}.${key} is not text`];
  if (!allowBlank && !v.trim()) return [`${where}.${key} is blank`];
  return [];
}

function quantity(o: Obj, where: string): string[] {
  const q = o.quantity;
  return typeof q === 'number' && Number.isInteger(q) && q >= 1 && q <= MAX_QTY
    ? []
    : [`${where}.quantity is not a whole number from 1 to ${MAX_QTY}`];
}

function itemProblems(raw: unknown, where: string): string[] {
  if (!isObj(raw)) return [`${where} is not a record`];
  return [
    ...text(raw, 'id', where, true),
    // A deleted item's name is emptied once it is old enough.
    ...text(raw, 'name', where, raw.deletedAt != null),
    ...quantity(raw, where),
    ...text(raw, 'category', where),
    ...(raw.note === undefined || typeof raw.note === 'string' ? [] : [`${where}.note is not text`]),
    ...(typeof raw.checked === 'boolean' ? [] : [`${where}.checked is not true or false`]),
    ...stamp(raw, 'addedAt', true, where),
    ...stamp(raw, 'updatedAt', true, where),
    ...stamp(raw, 'checkedAt', false, where),
    ...stamp(raw, 'checkedUpdatedAt', false, where),
    ...stamp(raw, 'deletedAt', false, where),
  ];
}

/** Everything wrong with one list, or [] when it is fit to use. */
export function listProblems(raw: unknown): string[] {
  if (!isObj(raw)) return ['list is not a record'];
  const out = [
    ...text(raw, 'id', 'list', true),
    ...text(raw, 'name', 'list'),
    ...stamp(raw, 'nameUpdatedAt', false, 'list'),
    ...stamp(raw, 'createdAt', true, 'list'),
    ...stamp(raw, 'updatedAt', true, 'list'),
  ];
  if (!Array.isArray(raw.categoryOrder)) out.push('list.categoryOrder is not a list');
  else if (raw.categoryOrder.some((c) => typeof c !== 'string' || !c.trim()))
    out.push('list.categoryOrder holds something that is not an aisle name');
  if (!Array.isArray(raw.items)) out.push('list.items is not a list');
  else raw.items.forEach((it, i) => out.push(...itemProblems(it, `list.items[${i}]`)));
  return out;
}

function kitItemProblems(raw: unknown, where: string): string[] {
  if (!isObj(raw)) return [`${where} is not a record`];
  return [
    ...text(raw, 'id', where, true),
    ...text(raw, 'name', where, raw.deletedAt != null),
    ...quantity(raw, where),
    ...text(raw, 'category', where),
    ...stamp(raw, 'updatedAt', true, where, Infinity),
    ...stamp(raw, 'deletedAt', false, where, Infinity),
  ];
}

/** Everything wrong with one kit, or [] when it is fit to use. */
export function kitProblems(raw: unknown): string[] {
  if (!isObj(raw)) return ['kit is not a record'];
  const out = [
    ...text(raw, 'id', 'kit', true),
    ...text(raw, 'name', 'kit', raw.deletedAt != null),
    ...stamp(raw, 'nameUpdatedAt', false, 'kit', Infinity),
    ...stamp(raw, 'createdAt', true, 'kit', Infinity),
    ...stamp(raw, 'updatedAt', true, 'kit', Infinity),
    ...stamp(raw, 'deletedAt', false, 'kit', Infinity),
  ];
  if (!Array.isArray(raw.items)) out.push('kit.items is not a list');
  else raw.items.forEach((it, i) => out.push(...kitItemProblems(it, `kit.items[${i}]`)));
  return out;
}
