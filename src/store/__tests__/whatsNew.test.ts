const mockMeta = new Map<string, string>();
jest.mock('../db', () => ({
  META_WHATS_NEW: 'whatsNew',
  getSyncMeta: async (k: string) => mockMeta.get(k) ?? null,
  setSyncMeta: async (k: string, v: string) => void mockMeta.set(k, v),
}));

import { whatsNewSeen, whatsNewToShow } from '../whatsNew';

test('shows until it was read, and then never again', async () => {
  expect(await whatsNewToShow()).toBeNull();
  mockMeta.set('whatsNew', 'several');
  expect(await whatsNewToShow()).toBe('several');
  await whatsNewSeen();
  expect(await whatsNewToShow()).toBeNull();
});
