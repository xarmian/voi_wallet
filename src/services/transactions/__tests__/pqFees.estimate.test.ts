/**
 * The fee estimate follows the signer: a post-quantum (Falcon) sender's
 * estimate is 3x the network minimum fee, so the cost estimate, max-send and
 * the minimum-balance checks reserve it. The minimum balance itself does not
 * change, and an ed25519 sender's estimate is the same constant as before.
 */
import { makeAddress } from '@/__tests__/fixtures/algorand';
import { NetworkId } from '@/types/network';

const mockFalconSenders = new Set<string>();

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('@/store/walletStore', () => ({
  __esModule: true,
  useWalletStore: { getState: () => ({}) },
}));
jest.mock('@/services/ledger/transport', () => ({
  __esModule: true,
  ledgerTransportService: {},
}));
jest.mock('@/services/ledger/algorand', () => ({
  __esModule: true,
  ledgerAlgorandService: {},
}));
jest.mock('@/services/secure/keyManager', () => ({
  __esModule: true,
  SecureKeyManager: {
    resolveSigningRoute: jest.fn(async (address: string) =>
      mockFalconSenders.has(address)
        ? { kind: 'falcon', signingAccountId: 'pq', signingAddress: address }
        : { kind: 'software', signingAddress: address }
    ),
    getSigningInfo: jest.fn(async (sender: string) => ({
      canSign: true,
      signingAddress: sender,
      isRekeyed: false,
      scheme: mockFalconSenders.has(sender) ? 'falcon' : 'ed25519',
    })),
    getLedgerSigningInfo: jest.fn(),
  },
}));
jest.mock('@/services/security/transactionTracker', () => ({
  __esModule: true,
  TransactionTracker: { validateNewTransaction: async () => [] },
}));
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: {
    getAllAccounts: async () => [],
    getCurrentWallet: async () => ({ accounts: [] }),
  },
}));

import { NetworkService } from '@/services/network';
import { TransactionService } from '@/services/transactions';
import { SecureKeyManager } from '@/services/secure/keyManager';

const ES = makeAddress('pq-estimate:ed25519');
const FS = makeAddress('pq-estimate:falcon');
const R = makeAddress('pq-estimate:recipient');

const BALANCE = 5_000_000n;
const MIN_BALANCE = 100_000n;
const MIN_BALANCE_ERROR =
  'Transaction would violate minimum balance requirement';

let minFee: bigint;
const voi = NetworkService.getInstance(NetworkId.VOI_MAINNET);

beforeEach(() => {
  mockFalconSenders.clear();
  mockFalconSenders.add(FS);
  minFee = 1000n;
  jest.spyOn(voi, 'getSuggestedParams').mockImplementation(async () => ({
    flatFee: false,
    fee: 0n,
    minFee,
    firstValid: 1n,
    lastValid: 1001n,
  }));
  jest.spyOn(voi, 'getAccountBalance').mockImplementation(
    async (address: string) =>
      ({
        address,
        amount: BALANCE,
        minBalance: MIN_BALANCE,
        assets: [],
      }) as never
  );
});

afterEach(() => jest.restoreAllMocks());

describe('estimateTransactionFee', () => {
  it('no sender: the constant it has always been', async () => {
    await expect(voi.estimateTransactionFee()).resolves.toBe(1000);
    expect(SecureKeyManager.resolveSigningRoute).not.toHaveBeenCalled();
  });

  it('an ed25519 sender: unchanged', async () => {
    await expect(voi.estimateTransactionFee(ES)).resolves.toBe(1000);
  });

  it('a post-quantum sender: 3x the network minimum fee, resolved on this network', async () => {
    await expect(voi.estimateTransactionFee(FS)).resolves.toBe(3000);
    expect(SecureKeyManager.resolveSigningRoute).toHaveBeenCalledWith(
      FS,
      NetworkId.VOI_MAINNET
    );
    minFee = 2000n;
    await expect(voi.estimateTransactionFee(FS)).resolves.toBe(6000);
  });
});

describe('cost estimate and max-send', () => {
  const send = (from: string, amount: bigint) => ({
    from,
    to: R,
    amount,
    assetType: 'voi' as const,
    networkId: NetworkId.VOI_MAINNET,
  });

  it('the cost estimate of a post-quantum send carries the Falcon fee', async () => {
    await expect(
      TransactionService.estimateTransactionCost(send(FS, 1_000n))
    ).resolves.toEqual({ fee: 3000, total: 4_000n });
    await expect(
      TransactionService.estimateTransactionCost(send(ES, 1_000n))
    ).resolves.toEqual({ fee: 1000, total: 2_000n });
  });

  it.each([
    ['a post-quantum sender', FS, 3000n],
    ['an ed25519 sender', ES, 1000n],
  ])(
    '%s: max-send leaves exactly the minimum balance',
    async (_label, from, fee) => {
      const max = BALANCE - fee - MIN_BALANCE;
      const ok = await TransactionService.validateTransaction(send(from, max), {
        address: from,
        type: 'standard',
      } as never);
      expect(ok).toEqual([]);
      const over = await TransactionService.validateTransaction(
        send(from, max + 1n),
        { address: from, type: 'standard' } as never
      );
      expect(over).toContain(MIN_BALANCE_ERROR);
    }
  );

  it('an ASA send from a post-quantum account reserves the Falcon fee in native balance', async () => {
    jest.spyOn(voi, 'getAccountBalance').mockImplementation(
      async (address: string) =>
        ({
          address,
          amount: MIN_BALANCE + 2_999n,
          minBalance: MIN_BALANCE,
          assets: [{ assetType: 'asa', assetId: 7, amount: 100n }],
        }) as never
    );
    const errors = await TransactionService.validateTransaction(
      {
        from: FS,
        to: FS,
        amount: 10n,
        assetId: 7,
        assetType: 'asa',
        networkId: NetworkId.VOI_MAINNET,
      },
      { address: FS, type: 'standard' } as never
    );
    expect(errors).toContain(MIN_BALANCE_ERROR);
  });
});
