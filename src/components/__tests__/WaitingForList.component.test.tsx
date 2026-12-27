import React from 'react';
import { act, cleanup, render, screen } from '@testing-library/react-native';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('expo-font', () => ({ useFonts: () => [true, null], isLoaded: () => true }));

import { QUIET_AFTER_MS, WaitingForList } from '../WaitingForList';
import { useSyncStatusStore } from '../../sync/status';

const connected = (yes: boolean) =>
  act(async () =>
    useSyncStatusStore.setState({
      bySecret: { s: { connected: yes, publishRejected: false, lastReceivedAt: null } as never },
    })
  );

beforeEach(() => jest.useFakeTimers());
afterEach(async () => {
  await cleanup();
  jest.useRealTimers();
});

it('waits for a connection as long as it takes, then says what helps', async () => {
  await connected(false);
  await render(<WaitingForList secret="s" />);
  await act(async () => jest.advanceTimersByTime(QUIET_AFTER_MS * 10));
  expect(screen.getByText(/You've joined/)).toBeOnTheScreen();

  await connected(true);
  await act(async () => jest.advanceTimersByTime(QUIET_AFTER_MS - 1));
  expect(screen.getByText(/You've joined/)).toBeOnTheScreen();
  await act(async () => jest.advanceTimersByTime(1));
  expect(screen.getByText(/open the list once/)).toBeOnTheScreen();
});
