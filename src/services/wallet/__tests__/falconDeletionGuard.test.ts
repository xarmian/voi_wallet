/**
 * Deleting a post-quantum record is refused while it may control an account:
 * - it carries a pending upgrade marker;
 * - any wallet account's fresh auth address on Voi or Algorand is its address;
 * - the indexer finds any account (in the wallet or not) rekeyed to it, on
 *   either network;
 * - any of those lookups fails (fail closed, with copy that says the network
 *   couldn't be checked).
 * The refusal names the accounts it controls. Nothing else is refused.
 */
import { makeAddress } from '@/__tests__/fixtures/algorand';
import { AccountMetadata, AccountType } from '@/types/wallet';
import { NetworkId } from '@/types/network';

let mockAccounts: AccountMetadata[] = [];
const mockRead = jest.fn(async () => ({ accounts: mockAccounts }));
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: {
    readWalletStrict: () => mockRead(),
  },
}));
const mockRekeyInfo = jest.fn();
jest.mock('@/services/network', () => ({
  NetworkService: {
    getInstance: (networkId: string) => ({
      getAccountRekeyInfo: (...args: unknown[]) =>
        mockRekeyInfo(networkId, ...args),
    }),
  },
}));
const mockDiscover = jest.fn();
jest.mock('@/services/auth-account-discovery', () => ({
  __esModule: true,
  default: {
    discoverAuthAccounts: (...args: unknown[]) => mockDiscover(...args),
  },
}));

import {
  FALCON_DELETION_UNCHECKED_COPY,
  falconDeletionRefusal,
} from '../falconDeletionGuard';

const F = makeAddress('pq-delete:falcon');
const SAVINGS = makeAddress('pq-delete:savings');
const SPENDING = makeAddress('pq-delete:spending');
const OUTSIDE = makeAddress('pq-delete:outside');
const short = (a: string) => `${a.slice(0, 6)}...${a.slice(-4)}`;

const falcon = (overrides: object = {}) =>
  ({
    id: 'pq',
    address: F,
    type: AccountType.FALCON,
    label: 'Savings · post-quantum key',
    ...overrides,
  }) as AccountMetadata;
const savings = {
  id: 'sav',
  address: SAVINGS,
  type: AccountType.STANDARD,
  label: 'Savings',
} as AccountMetadata;
const spending = {
  id: 'spd',
  address: SPENDING,
  type: AccountType.WATCH,
  label: 'Spending',
} as AccountMetadata;

const noneFound = {
  authAccounts: [],
  ledgerAddresses: [F],
  searchedNetworks: [NetworkId.VOI_MAINNET, NetworkId.ALGORAND_MAINNET],
  totalFound: 0,
  voiAccounts: [],
  algorandAccounts: [],
};

beforeEach(() => {
  mockAccounts = [falcon(), savings, spending];
  mockRead.mockClear();
  mockRekeyInfo.mockReset();
  mockRekeyInfo.mockResolvedValue({ isRekeyed: false });
  mockDiscover.mockReset();
  mockDiscover.mockResolvedValue(noneFound);
});

it('allows deleting a post-quantum key that controls nothing, after checking both networks and the indexer', async () => {
  await expect(falconDeletionRefusal(falcon())).resolves.toBeNull();

  for (const network of [NetworkId.VOI_MAINNET, NetworkId.ALGORAND_MAINNET]) {
    for (const address of [SAVINGS, SPENDING]) {
      expect(mockRekeyInfo).toHaveBeenCalledWith(network, address, true, true);
    }
  }
  expect(mockDiscover).toHaveBeenCalledWith({
    ledgerAddresses: [F],
    networks: [NetworkId.VOI_MAINNET, NetworkId.ALGORAND_MAINNET],
    includeExisting: true,
    strict: true,
  });
});

it('is not asked for any other kind of account', async () => {
  await expect(falconDeletionRefusal(savings)).resolves.toBeNull();
  expect(mockRead).not.toHaveBeenCalled();
  expect(mockRekeyInfo).not.toHaveBeenCalled();
  expect(mockDiscover).not.toHaveBeenCalled();
});

it('refuses while an upgrade to it is pending, naming the account', async () => {
  mockAccounts = [
    falcon({
      pendingUpgrades: [
        {
          sourceAddress: SAVINGS,
          networkId: NetworkId.VOI_MAINNET,
          txId: 'T1',
          lastValid: '1100',
        },
      ],
    }),
    savings,
  ];
  const refusal = await falconDeletionRefusal(falcon());
  expect(refusal?.message).toContain('Savings');
  expect(refusal?.message).toContain('pending');
  expect(refusal?.controlled).toEqual([`Savings (${short(SAVINGS)})`]);
});

it.each([
  [NetworkId.VOI_MAINNET, 'Voi'],
  [NetworkId.ALGORAND_MAINNET, 'Algorand'],
])(
  "refuses when a wallet account's fresh auth address on %s is this key",
  async (network, name) => {
    mockRekeyInfo.mockImplementation(
      async (networkId: string, address: string) =>
        networkId === network && address === SAVINGS
          ? { isRekeyed: true, authAddress: F }
          : { isRekeyed: false }
    );
    const refusal = await falconDeletionRefusal(falcon());
    expect(refusal).not.toBeNull();
    expect(refusal?.controlled).toEqual([`Savings (${short(SAVINGS)})`]);
    expect(refusal?.message).toContain(`Savings (${short(SAVINGS)})`);
    expect(refusal?.message).toContain(name);
  }
);

it('refuses when the indexer finds an account outside the wallet rekeyed to it', async () => {
  mockDiscover.mockResolvedValue({
    ...noneFound,
    authAccounts: [
      {
        address: OUTSIDE,
        authAddress: F,
        networkId: NetworkId.ALGORAND_MAINNET,
        networkName: 'Algorand',
        existsInWallet: false,
      },
    ],
    totalFound: 1,
  });
  const refusal = await falconDeletionRefusal(falcon());
  expect(refusal?.controlled).toEqual([short(OUTSIDE)]);
  expect(refusal?.message).toContain(short(OUTSIDE));
});

it('names each controlled account once, however it was found', async () => {
  mockRekeyInfo.mockImplementation(async (_n: string, address: string) =>
    address === SAVINGS
      ? { isRekeyed: true, authAddress: F }
      : { isRekeyed: false }
  );
  mockDiscover.mockResolvedValue({
    ...noneFound,
    authAccounts: [
      {
        address: SAVINGS,
        authAddress: F,
        networkId: NetworkId.VOI_MAINNET,
        networkName: 'Voi',
        existsInWallet: true,
        accountId: 'sav',
      },
      {
        address: OUTSIDE,
        authAddress: F,
        networkId: NetworkId.VOI_MAINNET,
        networkName: 'Voi',
        existsInWallet: false,
      },
    ],
    totalFound: 2,
  });
  const refusal = await falconDeletionRefusal(falcon());
  expect(refusal?.controlled).toEqual([
    `Savings (${short(SAVINGS)})`,
    short(OUTSIDE),
  ]);
});

it.each([
  ['the wallet read', () => mockRead.mockRejectedValueOnce(new Error('x'))],
  [
    "a wallet account's rekey state",
    () => mockRekeyInfo.mockRejectedValue(new Error('timeout')),
  ],
  [
    'an unavailable rekey state',
    () =>
      mockRekeyInfo.mockResolvedValue({ isRekeyed: false, unavailable: true }),
  ],
  [
    'the indexer search',
    () => mockDiscover.mockRejectedValue(new Error('rate limited')),
  ],
  [
    'one network of the indexer search',
    () =>
      mockDiscover.mockResolvedValue({
        ...noneFound,
        errors: [
          {
            networkId: NetworkId.ALGORAND_MAINNET,
            ledgerAddress: F,
            error: 'timeout',
          },
        ],
      }),
  ],
])(
  'refuses, saying the network could not be checked, when %s fails',
  async (_label, fail) => {
    fail();
    const refusal = await falconDeletionRefusal(falcon());
    expect(refusal?.message).toBe(FALCON_DELETION_UNCHECKED_COPY);
    expect(refusal?.controlled).toEqual([]);
  }
);
