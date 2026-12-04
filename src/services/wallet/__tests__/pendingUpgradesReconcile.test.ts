/**
 * Settling post-quantum upgrade markers at launch, from chain state:
 * - the source's auth address is the signer: the rekey landed, clear it;
 * - the network is past the marker's last valid round and the auth address
 *   is not the signer: it never landed and can't, clear it;
 * - anything else, or any failed lookup: keep it.
 * The round is read before the auth address, comparisons are bigint, and
 * the reconcile never throws.
 */
import { AccountType, FalconAccountMetadata } from '@/types/wallet';
import { NetworkId } from '@/types/network';

let mockAccounts: unknown[] = [];
const mockRead = jest.fn(async () => ({ accounts: mockAccounts }));
const mockClear = jest.fn(async (_id: string, _marker: unknown) => {});
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: {
    readWalletStrict: () => mockRead(),
    clearPendingUpgrade: (id: string, marker: unknown) => mockClear(id, marker),
  },
}));
const mockRekeyInfo = jest.fn();
const mockRound = jest.fn();
jest.mock('@/services/network', () => ({
  NetworkService: {
    getInstance: (networkId: string) => ({
      getAccountRekeyInfo: (...args: unknown[]) =>
        mockRekeyInfo(networkId, ...args),
      getLastRound: () => mockRound(networkId),
    }),
  },
}));

import { reconcilePendingUpgrades } from '../pendingUpgrades';

const F = 'FALCON_ADDRESS';
const marker = (overrides: object = {}) => ({
  sourceAddress: 'SOURCE',
  networkId: NetworkId.VOI_MAINNET,
  txId: 'T1',
  lastValid: '1100',
  ...overrides,
});
const signer = (markers: object[]) =>
  ({
    id: 'pq',
    address: F,
    type: AccountType.FALCON,
    pendingUpgrades: markers,
  }) as unknown as FalconAccountMetadata;

beforeEach(() => {
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  mockAccounts = [signer([marker()])];
  mockRead.mockClear();
  mockClear.mockClear();
  mockRekeyInfo.mockReset();
  mockRekeyInfo.mockResolvedValue({ isRekeyed: false });
  mockRound.mockReset();
  mockRound.mockResolvedValue(1000n);
});

afterEach(() => jest.restoreAllMocks());

it('clears a marker whose rekey can no longer land (killed after the marker, then expiry)', async () => {
  mockRound.mockResolvedValue(1101n);
  await expect(reconcilePendingUpgrades()).resolves.toBe(1);
  expect(mockClear).toHaveBeenCalledWith('pq', marker());
});

it('clears a marker whose rekey landed', async () => {
  mockRekeyInfo.mockResolvedValue({ isRekeyed: true, authAddress: F });
  await expect(reconcilePendingUpgrades()).resolves.toBe(1);
  expect(mockClear).toHaveBeenCalledWith('pq', marker());
  expect(mockRekeyInfo).toHaveBeenCalledWith(
    NetworkId.VOI_MAINNET,
    'SOURCE',
    true,
    true
  );
});

it('keeps a marker that may still land', async () => {
  mockRound.mockResolvedValue(1100n);
  await expect(reconcilePendingUpgrades()).resolves.toBe(0);
  expect(mockClear).not.toHaveBeenCalled();
});

it('keeps a marker whose source is rekeyed elsewhere while it may still land', async () => {
  mockRekeyInfo.mockResolvedValue({ isRekeyed: true, authAddress: 'OTHER' });
  await expect(reconcilePendingUpgrades()).resolves.toBe(0);
  expect(mockClear).not.toHaveBeenCalled();
});

it.each([
  ['the round', () => mockRound.mockRejectedValue(new Error('timeout'))],
  [
    'the auth address',
    () => mockRekeyInfo.mockRejectedValue(new Error('timeout')),
  ],
  [
    'an unavailable rekey state',
    () =>
      mockRekeyInfo.mockResolvedValue({ isRekeyed: false, unavailable: true }),
  ],
])('keeps the marker when %s cannot be read', async (_label, fail) => {
  mockRound.mockResolvedValue(5000n);
  fail();
  await expect(reconcilePendingUpgrades()).resolves.toBe(0);
  expect(mockClear).not.toHaveBeenCalled();
});

it('keeps a marker whose last valid round does not parse', async () => {
  mockAccounts = [signer([marker({ lastValid: 'not-a-round' })])];
  mockRound.mockResolvedValue(5000n);
  await expect(reconcilePendingUpgrades()).resolves.toBe(0);
  expect(mockClear).not.toHaveBeenCalled();
});

it('reads the round before the auth address', async () => {
  await reconcilePendingUpgrades();
  expect(mockRound.mock.invocationCallOrder[0]).toBeLessThan(
    mockRekeyInfo.mock.invocationCallOrder[0]
  );
});

it('checks each marker on its own network and settles each on its own', async () => {
  const algo = marker({
    networkId: NetworkId.ALGORAND_MAINNET,
    txId: 'T2',
    lastValid: '9000',
  });
  mockAccounts = [signer([marker(), algo])];
  mockRound.mockImplementation(async (networkId: string) =>
    networkId === NetworkId.VOI_MAINNET ? 1101n : 10n
  );
  await expect(reconcilePendingUpgrades()).resolves.toBe(1);
  expect(mockClear).toHaveBeenCalledTimes(1);
  expect(mockClear).toHaveBeenCalledWith('pq', marker());
  expect(mockRound).toHaveBeenCalledWith(NetworkId.ALGORAND_MAINNET);
});

it('looks only at post-quantum records', async () => {
  mockAccounts = [
    {
      id: 'std',
      address: 'S',
      type: AccountType.STANDARD,
      pendingUpgrades: [marker()],
    },
  ];
  mockRound.mockResolvedValue(5000n);
  await expect(reconcilePendingUpgrades()).resolves.toBe(0);
  expect(mockRound).not.toHaveBeenCalled();
});

it('never throws', async () => {
  mockRead.mockRejectedValueOnce(new Error('keychain timeout'));
  await expect(reconcilePendingUpgrades()).resolves.toBe(0);

  mockRound.mockResolvedValue(5000n);
  mockClear.mockRejectedValueOnce(new Error('write failed'));
  await expect(reconcilePendingUpgrades()).resolves.toBe(0);
});
