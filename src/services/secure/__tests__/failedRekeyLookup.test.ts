// A failed rekey lookup never signs: when the node returns an error or never
// answers, there is no signing route, no signature and no key read, for every
// kind of account. The network service, the key manager and the wallet store's
// strict rekey read are the real ones; only the node, the key storage and the
// wallet are fake.

const mockGetCurrentWallet = jest.fn();
const mockGetPrivateKey = jest.fn();

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: {
    getCurrentWallet: () => mockGetCurrentWallet(),
  },
}));
jest.mock('@/services/secure/AccountSecureStorage', () => ({
  AccountSecureStorage: {
    getPrivateKey: (...args: unknown[]) => mockGetPrivateKey(...args),
    probeSecretPresenceStrict: async () => true,
  },
}));
jest.mock('@/services/ledger/algorand', () => ({ ledgerAlgorandService: {} }));
jest.mock('@/services/ledger/transport', () => ({
  ledgerTransportService: {
    getConnectedDevice: () => null,
    getDevices: () => [],
    on: () => () => {},
    off: () => {},
  },
}));

import { makeAccount, paymentTxn } from '@/__tests__/fixtures/algorand';
import { NetworkService } from '@/services/network';
import { useWalletStore } from '@/store/walletStore';
import { NetworkId } from '@/types/network';
import { AccountType } from '@/types/wallet';
import { SecureKeyManager } from '../keyManager';

const NET = NetworkId.VOI_MAINNET;
const LOOKUP_FAILED = 'Failed to check rekey status';
const TYPES = [
  AccountType.STANDARD,
  AccountType.REKEYED,
  AccountType.LEDGER,
  AccountType.WATCH,
  AccountType.REMOTE_SIGNER,
  AccountType.FALCON,
];

/** The node's account read. */
let readAccount: jest.Mock;

/** A wallet with one account of this type, not looked up before. */
function setup(type: AccountType): string {
  const { addr } = makeAccount(`failed-rekey-lookup:${type}`);
  const accounts = [
    {
      id: 'a',
      address: addr,
      type,
      label: 'a',
      deviceId: 'known-device',
      derivationIndex: 0,
      ...(type === AccountType.FALCON && { scheme: 'f1', salt: 0 }),
    },
  ];
  mockGetCurrentWallet.mockResolvedValue({ accounts });
  useWalletStore.setState({ wallet: { accounts } as never });

  const network = NetworkService.getInstance(NET) as unknown as {
    rekeyInfoCache: Map<string, unknown>;
    algodClient: unknown;
  };
  network.rekeyInfoCache.clear();
  readAccount = jest.fn();
  network.algodClient = {
    accountInformation: () => ({
      do: readAccount,
      exclude: () => ({ do: readAccount }),
    }),
  };
  return addr;
}

beforeEach(() => {
  mockGetPrivateKey.mockReset();
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

test.each(TYPES)(
  '%s: a node error gives no route, no signature and no key read',
  async (type) => {
    const addr = setup(type);
    readAccount.mockRejectedValue(new Error('Network request failed'));

    await expect(
      SecureKeyManager.resolveSigningRoute(addr, NET)
    ).rejects.toThrow(LOOKUP_FAILED);
    await expect(SecureKeyManager.getSigningInfo(addr, NET)).rejects.toThrow(
      LOOKUP_FAILED
    );
    // With the post-quantum opt-in, so the lookup is what refuses.
    await expect(
      SecureKeyManager.signTransaction(
        paymentTxn(addr),
        addr,
        '123456',
        NET,
        undefined,
        type === AccountType.FALCON ? { allowPostQuantum: true } : undefined
      )
    ).rejects.toThrow(LOOKUP_FAILED);

    expect(readAccount).toHaveBeenCalledTimes(3);
    expect(mockGetPrivateKey).not.toHaveBeenCalled();
  }
);

test('a node that never answers gives no signature and no key read', async () => {
  const addr = setup(AccountType.STANDARD);
  jest.useFakeTimers();
  readAccount.mockReturnValue(new Promise(() => {}));

  const outcomes = Promise.allSettled([
    SecureKeyManager.resolveSigningRoute(addr, NET),
    SecureKeyManager.signTransaction(paymentTxn(addr), addr, '123456', NET),
  ]);
  await jest.advanceTimersByTimeAsync(120_000);

  for (const outcome of await outcomes) {
    expect(outcome).toMatchObject({
      status: 'rejected',
      reason: { message: expect.stringContaining(LOOKUP_FAILED) },
    });
  }
  expect(mockGetPrivateKey).not.toHaveBeenCalled();
});

test('a node that answers "not rekeyed" gives the software route', async () => {
  const addr = setup(AccountType.STANDARD);
  readAccount.mockResolvedValue({});

  await expect(
    SecureKeyManager.resolveSigningRoute(addr, NET)
  ).resolves.toMatchObject({ kind: 'software', signingAddress: addr });
});
