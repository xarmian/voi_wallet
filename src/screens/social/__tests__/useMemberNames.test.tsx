import React from 'react';
import { MemberText } from '@/components/social/MemberText';
import { render, renderHook, waitFor } from '@testing-library/react-native';
import { makeAddress } from '@/__tests__/fixtures/algorand';
import { formatAddress } from '@/utils/address';
import { useMemberNames } from '../useMemberNames';

const address = makeAddress(1);
const other = makeAddress(2);
const mockFriends = [
  { address, envoiName: 'alice.voi', nickname: 'Mom' },
  { address: other, nickname: 'Dad' },
];
const mockAccounts: { address: string; label: string }[] = [];
const mockGetNames = jest.fn();
jest.mock('@/store/friendsStore', () => ({
  useFriendsStore: (select: (state: unknown) => unknown) =>
    select({ friends: mockFriends }),
}));
jest.mock('@/store/walletStore', () => ({
  useWalletStore: (select: (state: unknown) => unknown) =>
    select({ wallet: { accounts: mockAccounts } }),
}));
jest.mock('@/services/envoi', () => ({
  getEnvoi: () => ({ getNames: mockGetNames }),
}));

beforeEach(() => {
  mockAccounts.length = 0;
  mockGetNames.mockResolvedValue(new Map());
});
it('prefers the wallet account label over the nickname', async () => {
  mockAccounts.push({ address, label: 'Savings' });
  const { result } = await renderHook(() => useMemberNames([address]));
  expect(result.current(address)).toBe('Savings');
});
it('quotes nicknames and skips them for network labels', async () => {
  const { result } = await renderHook(() => useMemberNames([address, other]));
  expect(result.current(address)).toBe('“Mom”');
  expect(result.current(address, { network: true })).toBe('alice.voi');
  expect(result.current(other, { network: true })).toBe(formatAddress(other));
});
it('ignores curly quotes in remote and search names', async () => {
  const a = makeAddress(3),
    b = makeAddress(4);
  mockGetNames.mockResolvedValue(
    new Map([
      [a, { name: '“Mom”' }],
      [b, { name: 'real.voi' }],
    ])
  );
  const { result } = await renderHook(() => useMemberNames([a, b]));
  await waitFor(() => expect(result.current(b)).toContain('real.voi'));
  expect(result.current(a)).toBe(formatAddress(a));
  expect(result.current(a, { found: 'bad”' })).toBe(formatAddress(a));
});

it('announces each nickname in a group system line', async () => {
  const { result } = await renderHook(() => useMemberNames([address, other]));
  const line = `${result.current(address)} and ${result.current(other)} joined`;
  const view = await render(<MemberText>{line}</MemberText>);
  expect(
    view.getByText('“Mom” and “Dad” joined').props.accessibilityLabel
  ).toBe('Mom, your nickname and Dad, your nickname joined');
});
