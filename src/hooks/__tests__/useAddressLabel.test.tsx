import { renderHook } from '@testing-library/react-native';
import { makeAddress } from '@/__tests__/fixtures/algorand';
import { useAddressLabel } from '../useAddressLabel';

let mockNetwork = 'voi-mainnet';
jest.mock('@/store/networkStore', () => ({
  useCurrentNetwork: () => mockNetwork,
}));
const address = makeAddress(1);
const mockFriends = [{ address, envoiName: 'alice.voi', nickname: 'Mom' }];
const mockAccounts: { address: string; label?: string }[] = [];
jest.mock('@/store/friendsStore', () => ({
  findFriendByAddress: (friends: { address: string }[], a: string) =>
    friends.find((f) => f.address === a),
  useFriendsStore: (select: (state: unknown) => unknown) =>
    select({
      friends: mockFriends,
      isInitialized: true,
      initialize: jest.fn(),
    }),
}));
jest.mock('@/store/walletStore', () => ({
  useWalletStore: (select: (state: unknown) => unknown) =>
    select({ wallet: { accounts: mockAccounts } }),
}));

beforeEach(() => {
  mockAccounts.length = 0;
  mockNetwork = 'voi-mainnet';
});

it('shows the nickname for a friend who is not one of the wallet accounts', async () => {
  const { result } = await renderHook(() => useAddressLabel(address));
  expect(result.current).toMatchObject({ kind: 'nickname', text: 'Mom' });
});

it('lets a labeled wallet account win over a nickname on the same address', async () => {
  mockAccounts.push({ address, label: 'Savings' });
  const { result } = await renderHook(() => useAddressLabel(address));
  expect(result.current.kind).not.toBe('nickname');
  expect(result.current.text).toBe('alice.voi');
});

it('keeps the nickname for a wallet account with no label', async () => {
  mockAccounts.push({ address });
  const { result } = await renderHook(() => useAddressLabel(address));
  expect(result.current).toMatchObject({ kind: 'nickname', text: 'Mom' });
});

it('keeps the nickname and removes the Envoi name on a switch to Algorand', async () => {
  const { result, rerender } = await renderHook(() => useAddressLabel(address));
  expect(result.current.envoiName).toBe('alice.voi');
  mockNetwork = 'algorand-mainnet';
  await rerender({});
  expect(result.current.text).toBe('Mom');
  expect(result.current.envoiName).toBeUndefined();
});

it('labels for the network it is given, not the active one', async () => {
  mockNetwork = 'algorand-mainnet';
  const { result } = await renderHook(() =>
    useAddressLabel(address, 'voi-mainnet')
  );
  expect(result.current.envoiName).toBe('alice.voi');
});
