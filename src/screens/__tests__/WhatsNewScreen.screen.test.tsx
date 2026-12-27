/**
 * Screen test — the one-time "what changed" card: which words it shows, what
 * closes it for good, and when it opens at all.
 */

import React from 'react';
import { Linking } from 'react-native';
import { render, screen, userEvent } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

const METRICS = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};

jest.mock('expo-font', () => ({
  useFonts: () => [true, null],
  isLoaded: () => true,
  loadAsync: () => Promise.resolve(),
}));
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
const mockMeta = new Map<string, string>();
jest.mock('../../store/db', () => ({
  META_WHATS_NEW: 'whatsNew',
  getSyncMeta: jest.fn(async (k: string) => mockMeta.get(k) ?? null),
  setSyncMeta: jest.fn(async (k: string, v: string) => void mockMeta.set(k, v)),
  loadAllLists: jest.fn(async () => []),
  saveList: jest.fn(async () => {}),
}));

import WhatsNewScreen from '../WhatsNewScreen';
import { showWhatsNew } from '../../navigation/whatsNew';
import { useListsStore } from '../../store/lists';
import { makeList } from '../../data/list';
import { makeShareIdentity } from '../../sync/share';
import { PRIVACY_URL } from '../../lib/links';
import type { WhatsNew } from '../../store/whatsNew';

const shared = (name: string) => ({ ...makeList(name), shareIdentity: makeShareIdentity() });

async function renderScreen(kind: WhatsNew) {
  let leave: (e: { data: { action: { type: string } } }) => void = () => {};
  const navigation = {
    canGoBack: () => true,
    goBack: jest.fn(() => leave({ data: { action: { type: 'GO_BACK' } } })),
    addListener: jest.fn((_name: string, fn: typeof leave) => {
      leave = fn;
      return () => {};
    }),
  } as any;
  await render(
    <SafeAreaProvider initialMetrics={METRICS}>
      <WhatsNewScreen navigation={navigation} route={{ params: { kind } } as any} />
    </SafeAreaProvider>
  );
  return { navigation, leaveBy: (type: string) => leave({ data: { action: { type } } }) };
}

beforeEach(() => {
  mockMeta.clear();
  mockMeta.set('whatsNew', 'one');
  useListsStore.setState({ lists: [shared('Weekly shop')], hydrated: true });
});

describe('WhatsNewScreen', () => {
  it('names the list when there was one, and warns about older phones', async () => {
    await renderScreen('one');
    expect(screen.getByRole('header', { name: 'What changed in this update' })).toBeOnTheScreen();
    expect(screen.getByText(/yours are all on Weekly shop/)).toBeOnTheScreen();
    expect(screen.getByText(/can still pass kits on to other lists/)).toBeOnTheScreen();
  });

  it('uses the other words when there were several', async () => {
    await renderScreen('several');
    expect(screen.getByText(/Each list you share now has its own copy/)).toBeOnTheScreen();
  });

  it('opens the privacy page and stays to be read', async () => {
    const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(true as never);
    const user = userEvent.setup();
    await renderScreen('one');
    await user.press(screen.getByRole('link', { name: 'Read the privacy page' }));
    expect(open).toHaveBeenCalledWith(PRIVACY_URL);
    expect(mockMeta.get('whatsNew')).toBe('one');
  });

  it.each(['Got it', 'Close'])('closes for good with %s', async (name) => {
    const user = userEvent.setup();
    const { navigation } = await renderScreen('one');
    await user.press(screen.getByRole('button', { name, includeHiddenElements: true }));
    expect(navigation.goBack).toHaveBeenCalled();
    expect(mockMeta.get('whatsNew')).toBe('seen');
  });

  it('counts Android back as Got it, but not being replaced by an invite', async () => {
    const { leaveBy } = await renderScreen('one');
    leaveBy('RESET');
    expect(mockMeta.get('whatsNew')).toBe('one');
    leaveBy('GO_BACK');
    expect(mockMeta.get('whatsNew')).toBe('seen');
  });
});

describe('showWhatsNew', () => {
  const ref = (route = 'ListsTab') =>
    ({ isReady: () => true, getCurrentRoute: () => ({ name: route }), navigate: jest.fn() }) as any;

  it('opens over the home screen for someone who shares a list', async () => {
    const nav = ref();
    await showWhatsNew(nav);
    expect(nav.navigate).toHaveBeenCalledWith('WhatsNew', { kind: 'one' });
  });

  it('stays shut when there is nothing to tell', async () => {
    mockMeta.set('whatsNew', 'seen');
    const nav = ref();
    await showWhatsNew(nav);
    expect(nav.navigate).not.toHaveBeenCalled();
  });

  it('stays shut with no shared list', async () => {
    useListsStore.setState({ lists: [makeList('Mine')] });
    const nav = ref();
    await showWhatsNew(nav);
    expect(nav.navigate).not.toHaveBeenCalled();
  });

  it('waits for another launch when something else is open', async () => {
    const nav = ref('JoinList');
    await showWhatsNew(nav);
    expect(nav.navigate).not.toHaveBeenCalled();
    expect(mockMeta.get('whatsNew')).toBe('one');
  });
});
