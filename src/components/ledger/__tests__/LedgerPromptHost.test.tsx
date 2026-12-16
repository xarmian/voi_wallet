import React from 'react';
import { Text as MockText } from 'react-native';
import { act, render } from '@testing-library/react-native';
import {
  withLedgerActivity,
  getLedgerActivity,
} from '@/services/ledger/activity';
import LedgerPromptHost from '../LedgerPromptHost';
import type { SigningPromptProps } from '../SigningPrompt';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
let mockFocused = true;
jest.mock('@react-navigation/native', () => ({
  useIsFocused: () => mockFocused,
}));
jest.mock('@/services/ledger/transport', () => ({
  ledgerTransportService: {
    getConnectedDevice: () => null,
    on: () => () => {},
  },
}));
jest.mock('../ConnectionModal', () => () => null);
jest.mock(
  '../SigningPrompt',
  () =>
    function MockSigningPrompt({
      title,
      message,
      visible,
      showConnectDeviceButton,
    }: SigningPromptProps) {
      return visible ? (
        <MockText>
          {title} {message} {showConnectDeviceButton ? 'Connect' : ''}
        </MockText>
      ) : null;
    }
);
it.each([
  [
    'chat-key',
    'Confirm chat key on Ledger',
    'Your Ledger shows a request from voi-wallet:chat-key for this account. Approve it only if the account on the device matches.',
  ],
  [
    'sign',
    'Confirm on Ledger',
    'Review the transaction on your Ledger and approve it to continue.',
  ],
] as const)(
  'shows %s only while focused and active',
  async (kind, title, message) => {
    mockFocused = true;
    const v = await render(<LedgerPromptHost />);
    let finish!: () => void;
    let task!: Promise<void>;
    await act(async () => {
      task = withLedgerActivity(
        kind,
        'dev',
        () =>
          new Promise<void>((resolve) => {
            finish = resolve;
          })
      );
    });
    const copy = title + ' ' + message + ' Connect';
    expect(v.getByText(copy)).toBeTruthy();
    mockFocused = false;
    await v.rerender(<LedgerPromptHost />);
    expect(v.queryByText(copy)).toBeNull();
    mockFocused = true;
    await v.rerender(<LedgerPromptHost />);
    await act(async () => {
      finish();
      await task;
    });
    expect(v.queryByText(copy)).toBeNull();
    expect(getLedgerActivity()).toBeNull();
  }
);
it('keeps a newer activity when an older one finishes', async () => {
  let finish!: () => void;
  const older = withLedgerActivity(
    'sign',
    'one',
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      })
  );
  await withLedgerActivity('chat-key', 'two', async () => {
    finish();
    await older;
    expect(getLedgerActivity()?.deviceId).toBe('two');
  });
  expect(getLedgerActivity()).toBeNull();
});
