/**
 * "Join this list?" in a real navigator: nothing is joined, saved or sent
 * before the yes, a no changes nothing and the link still works, and a list
 * this phone is on opens without a question.
 */

import React from 'react';
import { Text } from 'react-native';
import { act, cleanup, render, screen, userEvent } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { NavigationContainer, createNavigationContainerRef } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';

jest.mock('expo-font', () => ({
  useFonts: () => [true, null],
  isLoaded: () => true,
  loadAsync: () => Promise.resolve(),
}));
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
const mockSaved: unknown[] = [];
jest.mock('../../store/db', () => ({
  loadAllLists: jest.fn(async () => []),
  saveList: jest.fn(async (l: unknown) => void mockSaved.push(l)),
  getSyncMeta: jest.fn(async () => null),
  setSyncMeta: jest.fn(async () => {}),
}));

import JoinListScreen from '../JoinListScreen';
import { askAbout, askToJoin, inviteTarget } from '../../navigation/invites';
import { useListsStore } from '../../store/lists';
import { makeList } from '../../data/list';
import { newSecret } from '../../sync/crypto';

const Stack = createNativeStackNavigator();
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const nav = createNavigationContainerRef<any>();
const lists = () => useListsStore.getState().lists;
const secret = newSecret();
const mine = makeList('Mine');

async function ask(): Promise<void> {
  await render(
    <SafeAreaProvider
      initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } }}
    >
      <NavigationContainer ref={nav}>
        <Stack.Navigator>
          <Stack.Screen name="Tabs">{() => <Text>home</Text>}</Stack.Screen>
          <Stack.Screen name="Share">{() => <Text>sharing</Text>}</Stack.Screen>
          <Stack.Screen name="ListDetail">{() => <Text>a list</Text>}</Stack.Screen>
          {/* eslint-disable-next-line @typescript-eslint/no-explicit-any */}
          <Stack.Screen name="JoinList" component={JoinListScreen as any} />
        </Stack.Navigator>
      </NavigationContainer>
    </SafeAreaProvider>
  );
  await act(async () => nav.navigate('Share'));
  await act(async () => nav.dispatch(askToJoin(secret)));
}

beforeEach(() => {
  mockSaved.length = 0;
  useListsStore.setState({ lists: [mine], hydrated: true });
});
afterEach(cleanup);

it('asks, and has changed nothing by asking', async () => {
  await ask();
  expect(screen.getByRole('header', { name: 'Join this list?' })).toBeOnTheScreen();
  expect(screen.getByText('Only join if you know who sent it.')).toBeOnTheScreen();
  expect(lists()).toEqual([mine]);
  expect(mockSaved).toEqual([]);
});

it.each(['Not now', 'Close'])('%s changes nothing, and the link still works after', async (name) => {
  await ask();
  await userEvent.setup().press(screen.getByRole('button', { name }));
  expect(nav.getCurrentRoute()?.name).toBe('Share');
  expect(lists()).toEqual([mine]);
  expect(mockSaved).toEqual([]);
  expect(askAbout(inviteTarget(secret, lists())!)).toBe(secret);
});

it('joins and opens the list on yes, with home behind it', async () => {
  await ask();
  await userEvent.setup().press(screen.getByRole('button', { name: 'Join' }));
  expect(lists()).toHaveLength(2);
  const joined = lists().find((l) => l.shareIdentity?.secret === secret)!;
  expect(nav.getCurrentRoute()).toMatchObject({ name: 'ListDetail', params: { listId: joined.id } });
  await act(async () => nav.goBack());
  expect(nav.getCurrentRoute()?.name).toBe('Tabs');
  // This phone is on it now: the same link opens it, no question.
  expect(inviteTarget(secret, lists())).toBe(joined.id);
});

describe('a second invite while the first is still being asked about', () => {
  const other = newSecret();
  const asked = () => (nav.getRootState()?.routes ?? []).filter((r) => r.name === 'JoinList').map((r) => (r.params as { secret: string }).secret);
  const press = (name: string) => userEvent.setup().press(screen.getAllByRole('button', { name }).at(-1)!);
  const joined = (key: string) => lists().find((l) => l.shareIdentity?.secret === key);

  it('leaves the first one there: each gets its own answer', async () => {
    await ask();
    await act(async () => nav.dispatch(askToJoin(other)));
    expect(asked()).toEqual([secret, other]);
    await press('Not now');
    expect(asked()).toEqual([secret]);
    await press('Join');
    expect(joined(secret)).toBeDefined();
    expect(joined(other)).toBeUndefined();
  });

  it('a yes to one opens that list with the other question still on it', async () => {
    await ask();
    await act(async () => nav.dispatch(askToJoin(other)));
    await press('Join');
    expect(joined(other)).toBeDefined();
    expect(joined(secret)).toBeUndefined();
    expect(asked()).toEqual([secret]);
    expect(nav.getCurrentRoute()?.name).toBe('JoinList');
    await press('Not now');
    expect(nav.getCurrentRoute()).toMatchObject({ name: 'ListDetail', params: { listId: joined(other)!.id } });
  });

  it('the same one twice is asked once', async () => {
    await ask();
    await act(async () => nav.dispatch(askToJoin(secret)));
    expect(asked()).toEqual([secret]);
    await act(async () => nav.dispatch(askToJoin(other)));
    await act(async () => nav.dispatch(askToJoin(secret)));
    expect(asked()).toEqual([other, secret]);
  });
});

it('has no question for a key that cannot work', () => {
  expect(inviteTarget('nonsense', lists())).toBeNull();
  expect(askAbout('l_123')).toBeNull();
});
