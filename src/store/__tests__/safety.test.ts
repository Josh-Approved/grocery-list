/**
 * One failure stays one failure (../safety.ts): a listener that throws must not
 * stop a store from saving or keep the other listeners from hearing, and one
 * unreadable record must not hide the rest.
 */

jest.mock('../db', () => ({
  loadAllLists: jest.fn(async () => []),
  saveList: jest.fn(async () => {}),
  deleteListFromDb: jest.fn(async () => {}),
  putTombstone: jest.fn(async () => {}),
  removeTombstone: jest.fn(async () => {}),
  getSyncMeta: jest.fn(async () => null),
  setSyncMeta: jest.fn(async () => {}),
  loadAllKits: jest.fn(async () => []),
  saveKit: jest.fn(async () => {}),
}));

import { useListsStore } from '../lists';
import { useKitsStore } from '../kits';
import { readSaved } from '../safety';
import { saveKit, saveList } from '../db';
import { clear as clearLog, serializeCurrent } from '../../feedback/log';

const PRIVATE = 'private words';

beforeEach(() => {
  jest.clearAllMocks();
  clearLog();
});

test('a listener that throws does not stop a list from being saved', () => {
  const heard = jest.fn();
  const stop = [
    useListsStore.subscribe(() => {
      throw new Error(PRIVATE);
    }),
    useListsStore.subscribe(heard),
  ];
  const id = useListsStore.getState().createList('Weekly shop');
  useListsStore.getState().addItem(id, 'Milk');
  stop.forEach((s) => s());

  expect(heard).toHaveBeenCalledTimes(2);
  const saved = (saveList as jest.Mock).mock.calls.at(-1)![0];
  expect(saved.items.map((it: { name: string }) => it.name)).toEqual(['Milk']);
  expect(serializeCurrent()).not.toContain(PRIVATE);
});

test('a listener that throws does not stop a kit from being saved', () => {
  const heard = jest.fn();
  const stop = [
    useKitsStore.subscribe(() => {
      throw new Error(PRIVATE);
    }),
    useKitsStore.subscribe(heard),
  ];
  useKitsStore.getState().createKit('Tacos');
  stop.forEach((s) => s());

  expect(heard).toHaveBeenCalledTimes(1);
  expect(saveKit).toHaveBeenCalledWith(expect.objectContaining({ name: 'Tacos' }));
});

test('a listener that has stopped listening hears nothing more', () => {
  const heard = jest.fn();
  useListsStore.subscribe(heard)();
  useListsStore.getState().createList('Party');
  expect(heard).not.toHaveBeenCalled();
});

describe('reading saved records', () => {
  test('sorts out what is fine, what was repaired and what cannot be read', () => {
    const fine = { n: 1 };
    const repaired = { n: 2 };
    const { records, changed } = readSaved<{ n: number }>('test', [fine, 'repair', 'no', 'throw'], (raw) => {
      if (raw === 'throw') throw new Error(PRIVATE);
      if (raw === 'no') return null;
      return raw === 'repair' ? repaired : (raw as { n: number });
    });
    expect(records).toEqual([fine, repaired]);
    expect(changed).toEqual([repaired]);
    expect(serializeCurrent()).toContain('count=2');
    expect(serializeCurrent()).not.toContain(PRIVATE);
  });
});
