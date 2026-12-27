/**
 * More lists and kits than a single function call can be handed. Nobody has
 * this many; if a phone ever does, they must still open and still sync.
 */

const mockSaved: { lists: unknown[]; kits: unknown[] } = { lists: [], kits: [] };
jest.mock('../db', () => ({
  loadAllLists: async () => mockSaved.lists,
  loadAllKits: async () => mockSaved.kits,
  saveList: async () => {},
  saveKit: async () => {},
  saveKits: async () => {},
  getSyncMeta: async () => null,
  setSyncMeta: async () => {},
}));

import { useListsStore } from '../lists';
import { useKitsStore } from '../kits';
import { newSecret } from '../../sync/crypto';

const MANY = 200_000;
const AT = Date.now();
const record = (i: number) => ({
  id: `r${i}`,
  name: 'x',
  nameUpdatedAt: AT,
  items: [],
  createdAt: AT,
  updatedAt: AT,
});
const many = Array.from({ length: MANY }, (_, i) => record(i));

test('that many really are too many for one call', () => {
  expect(() => Math.max(...many.map((r) => r.updatedAt))).toThrow();
});

test('lists and kits open', async () => {
  mockSaved.lists = many.map((r) => ({ ...r, categoryOrder: ['Other'] }));
  mockSaved.kits = many;
  await useListsStore.getState().hydrate();
  await useKitsStore.getState().hydrate();
  expect(useListsStore.getState().lists.length).toBe(MANY);
  expect(useKitsStore.getState().kits.length).toBe(MANY);
});

test('kits arrive', () => {
  useListsStore.setState({ lists: [], hydrated: true });
  const listId = useListsStore.getState().joinShared(newSecret())!;
  useKitsStore.setState({ kits: [], hydrated: true });
  useKitsStore.getState().mergeRemoteKits(listId, many);
  expect(useKitsStore.getState().kits.length).toBe(MANY);
});
