// Home's value card shows the active account's address, middle-truncated on
// one line, with a copy button that copies the whole address. A post-quantum
// address is shown and copied only once this device's key for the record is
// checked to derive it, as on Receive; otherwise there is neither.
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';
import * as Clipboard from 'expo-clipboard';
import AccountAddressLine from '../AccountAddressLine';
import { verifyFalconRecord } from '@/services/wallet/falconRecordCheck';
import type { FalconRecordCheck } from '@/services/wallet/falconRecordCheck';

jest.mock('@/services/wallet/falconRecordCheck', () => ({
  verifyFalconRecord: jest.fn(),
}));
jest.mock('expo-clipboard', () => ({
  setStringAsync: jest.fn(async () => true),
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));

const check = jest.mocked(verifyFalconRecord);
const STD_ADDRESS = `ABCD${'M'.repeat(50)}WXYZ`;
const STANDARD = { id: 'std', address: STD_ADDRESS, type: 'standard' };
const PQ = { id: 'pq', address: `PQ${'Q'.repeat(54)}PQ`, type: 'falcon' };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

beforeEach(() => {
  check.mockReset();
  jest.mocked(Clipboard.setStringAsync).mockClear();
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

it('shows the whole address on one line, truncated in the middle', async () => {
  const view = await render(<AccountAddressLine account={STANDARD} />);
  const address = view.getByText(STD_ADDRESS);
  expect(address.props.numberOfLines).toBe(1);
  expect(address.props.ellipsizeMode).toBe('middle');
});

it('copies the full address and says so, as Receive does', async () => {
  const view = await render(<AccountAddressLine account={STANDARD} />);
  await fireEvent.press(view.getByRole('button', { name: 'Copy address' }));
  expect(Clipboard.setStringAsync).toHaveBeenCalledWith(STD_ADDRESS);
  expect(Alert.alert).toHaveBeenCalledWith(
    'Copied!',
    'Address copied to clipboard'
  );
});

it('a non-post-quantum account shows the address and the copy button, unchecked', async () => {
  const view = await render(<AccountAddressLine account={STANDARD} />);
  expect(view.getByText(STD_ADDRESS)).toBeTruthy();
  expect(view.getByRole('button', { name: 'Copy address' })).toBeTruthy();
  expect(check).not.toHaveBeenCalled();
});

it('a post-quantum account shows neither while its check runs, then both once it passes', async () => {
  const pending = deferred<FalconRecordCheck>();
  check.mockReturnValue(pending.promise);
  const view = await render(<AccountAddressLine account={PQ} />);
  expect(view.queryByText(PQ.address)).toBeNull();
  expect(view.queryByRole('button', { name: 'Copy address' })).toBeNull();
  expect(check).toHaveBeenCalledWith('pq', PQ.address);

  await act(async () => pending.resolve('ok'));
  expect(view.getByText(PQ.address)).toBeTruthy();
  await fireEvent.press(view.getByRole('button', { name: 'Copy address' }));
  expect(Clipboard.setStringAsync).toHaveBeenCalledWith(PQ.address);
});

it.each(['mismatch', 'missing', 'unreadable', 'unavailable'] as const)(
  'a post-quantum account whose check is %s shows neither, and no message',
  async (result) => {
    check.mockResolvedValue(result);
    const view = await render(<AccountAddressLine account={PQ} />);
    await act(async () => {});
    expect(check).toHaveBeenCalledWith('pq', PQ.address);
    expect(view.queryByText(PQ.address)).toBeNull();
    expect(view.queryByRole('button', { name: 'Copy address' })).toBeNull();
    expect(view.toJSON()).toBeNull();
    expect(Clipboard.setStringAsync).not.toHaveBeenCalled();
  }
);

it('shows nothing without an account', async () => {
  const view = await render(<AccountAddressLine account={null} />);
  expect(view.toJSON()).toBeNull();
});
