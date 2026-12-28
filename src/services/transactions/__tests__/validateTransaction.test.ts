/**
 * Validation of ASA and native sends, run through the real NetworkService on a
 * faked algod client. A balance list leaves out held assets whose details have
 * not loaded, so what an account holds is asked of the node itself.
 */
import { makeAddress, SUGGESTED_PARAMS } from '@/__tests__/fixtures/algorand';
import { NetworkId } from '@/types/network';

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
    resolveSigningRoute: async (address: string) => ({
      kind: 'software',
      signingAddress: address,
    }),
    getSigningInfo: async (address: string) => ({
      canSign: true,
      signingAddress: address,
      isRekeyed: false,
      scheme: 'ed25519',
    }),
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

import AlgorandPriceService from '@/services/algorand-price';
import { PeraAssetMetadataService } from '@/services/assetMetadata/pera';
import { NetworkService } from '@/services/network';
import {
  TransactionService,
  type TransactionParams,
} from '@/services/transactions';
import { Arc200TransactionService } from '@/services/transactions/arc200';

const SENDER = makeAddress('validate:sender');
const RECIPIENT = makeAddress('validate:recipient');
const ASSET_ID = 7;
const REQUEST_TIMEOUT_MS = 15_000;
// The first integer a Number can't hold.
const BIG = 9_007_199_254_740_993n;

const NOT_HELD = 'ASA not found in account';
const TOO_LITTLE = 'Insufficient ASA balance';
const FEE_SHORT = 'Insufficient VOI balance for transaction fee';
const NATIVE_SHORT = 'Insufficient VOI balance';
const MIN_BALANCE_ERROR =
  'Transaction would violate minimum balance requirement';
const SENDER_UNREAD = 'Failed to validate account balance';
const NEEDS_OPT_IN =
  'Recipient must opt-in to receive Widget (Asset ID: 7). ' +
  'The recipient needs to add this asset to their account before they can receive it.';
const NEEDS_OPT_IN_UNNAMED =
  'Recipient must opt-in to receive Asset ID 7. ' +
  'The recipient needs to add this asset to their account before they can receive it.';

const httpError = (status: number) =>
  Object.assign(new Error(`Received status ${status}`), {
    response: { status },
  });
const never = () => new Promise<never>(() => {});

interface Account {
  amount: bigint;
  minBalance: bigint;
  assets: { assetId: bigint; amount: bigint }[];
}
const account = (
  assets: Record<number, bigint> = {},
  amount = 5_000_000n
): Account => ({
  amount,
  minBalance: 100_000n,
  assets: Object.entries(assets).map(([id, held]) => ({
    assetId: BigInt(id),
    amount: held,
  })),
});

let accounts: Record<string, Account>;
/** What the node answers for asset details. */
let assetDetails: jest.Mock;
let accountInformation: jest.Mock;
let accountAssetInformation: jest.Mock;
let warn: jest.SpyInstance;
const network = NetworkService.getInstance(NetworkId.ALGORAND_MAINNET);
const realAlgod = network.getAlgodClient();

beforeEach(() => {
  jest.useFakeTimers();
  accounts = {
    [SENDER]: account({ [ASSET_ID]: 1_000n }),
    [RECIPIENT]: account({ [ASSET_ID]: 0n }),
  };
  assetDetails = jest.fn(async () => ({
    params: { decimals: 0, name: 'Widget', unitName: 'WDG' },
  }));
  accountInformation = jest.fn((address: string) => ({
    do: async () => accounts[address],
  }));
  // As algod answers: 404 unless the account holds the asset.
  accountAssetInformation = jest.fn((address: string, id: number) => ({
    do: async () => {
      const assetHolding = accounts[address].assets.find(
        (held) => held.assetId === BigInt(id)
      );
      if (!assetHolding) throw httpError(404);
      return { round: 1n, assetHolding };
    },
  }));
  (network as any).assetParamsCache.clear();
  (network as any).rekeyInfoCache.clear();
  (network as any).algodClient = {
    accountInformation,
    accountAssetInformation,
    getAssetByID: (id: number) => ({ do: () => assetDetails(id) }),
  };
  jest.spyOn(network, 'getSuggestedParams').mockResolvedValue(SUGGESTED_PARAMS);
  jest
    .spyOn(PeraAssetMetadataService.prototype, 'getVerifiedTiers')
    .mockResolvedValue(new Map());
  jest
    .spyOn(AlgorandPriceService, 'getAssetPrices')
    .mockResolvedValue(new Map());
  warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});
afterAll(() => {
  (network as any).algodClient = realAlgod;
});

/** The errors, or 'still running' when it has not settled after `ms`. */
async function validate(
  params: Partial<TransactionParams> = {},
  ms = 100,
  cost?: Promise<{ total: number | bigint }>
): Promise<string[] | 'still running'> {
  let outcome: string[] | 'still running' = 'still running';
  void TransactionService.validateTransaction(
    {
      from: SENDER,
      to: RECIPIENT,
      amount: 10n,
      assetId: ASSET_ID,
      assetType: 'asa',
      networkId: NetworkId.ALGORAND_MAINNET,
      ...params,
    },
    { address: SENDER, type: 'standard' } as never,
    cost
  ).then((errors) => {
    outcome = errors;
  });
  await jest.advanceTimersByTimeAsync(ms);
  return outcome;
}
const validateNative = (amount: bigint) =>
  validate({ amount, assetId: undefined, assetType: 'voi' });

const failRecipientRead = (answer: () => Promise<unknown>) =>
  accountAssetInformation.mockImplementation(() => ({ do: answer }));

describe('the recipient of an ASA', () => {
  it('passes at once when it holds the asset and the details never load', async () => {
    assetDetails.mockImplementation(never);
    await expect(validate()).resolves.toEqual([]);
  });

  it('is refused by name when it does not hold the asset', async () => {
    accounts[RECIPIENT] = account({ 8: 5n });
    await expect(validate()).resolves.toEqual([NEEDS_OPT_IN]);
  });

  it('is refused when it created the asset and opted out', async () => {
    accounts[RECIPIENT] = account();
    failRecipientRead(async () => ({
      round: 1n,
      createdAsset: { decimals: 0, total: 1n },
    }));
    await expect(validate()).resolves.toEqual([NEEDS_OPT_IN]);
  });

  it.each([500, 429])(
    'is left to the network when the read fails with %s',
    async (status) => {
      failRecipientRead(async () => {
        throw httpError(status);
      });
      await expect(validate()).resolves.toEqual([]);
      expect(warn).toHaveBeenCalledWith(
        'Failed to check recipient ASA opt-in status:',
        expect.anything()
      );
    }
  );

  it('is left to the network when the read times out', async () => {
    failRecipientRead(never);
    await expect(validate({}, REQUEST_TIMEOUT_MS)).resolves.toEqual([]);
    expect(warn).toHaveBeenCalledWith(
      'Failed to check recipient ASA opt-in status:',
      expect.anything()
    );
  });

  it('is refused without a name when the name lookup hangs or fails', async () => {
    accounts[RECIPIENT] = account();
    assetDetails.mockImplementation(never);
    await expect(validate({}, REQUEST_TIMEOUT_MS)).resolves.toEqual([
      NEEDS_OPT_IN_UNNAMED,
    ]);
    assetDetails.mockRejectedValue(httpError(404));
    await expect(validate()).resolves.toEqual([NEEDS_OPT_IN_UNNAMED]);
  });

  it("is asked about while the sender's read is still running", async () => {
    accountInformation.mockImplementation(() => ({ do: never }));
    await expect(validate()).resolves.toBe('still running');
    expect(accountAssetInformation).toHaveBeenCalledWith(RECIPIENT, ASSET_ID);
  });
});

describe('the sender of an ASA', () => {
  it('is held to its amount when the details never load', async () => {
    assetDetails.mockImplementation(never);
    await expect(validate({ amount: 1_000n })).resolves.toEqual([]);
    await expect(validate({ amount: 1_001n })).resolves.toEqual([TOO_LITTLE]);
  });

  it('is refused when it does not hold the asset, before the recipient', async () => {
    accounts[SENDER] = account({ 8: 5n });
    await expect(validate()).resolves.toEqual([NOT_HELD]);
    accounts[RECIPIENT] = account();
    await expect(validate()).resolves.toEqual([NOT_HELD, NEEDS_OPT_IN]);
  });

  it.each(['asa', 'voi'] as const)(
    'gives one balance error when its read fails (%s)',
    async (assetType) => {
      accounts[RECIPIENT] = account();
      accountInformation.mockImplementation(() => ({
        do: async () => {
          throw httpError(500);
        },
      }));
      await expect(
        validate({
          amount: 1_000n,
          assetType,
          assetId: assetType === 'asa' ? ASSET_ID : undefined,
        })
      ).resolves.toEqual([SENDER_UNREAD]);
    }
  );

  it('compares amounts a Number can not hold exactly', async () => {
    accounts[SENDER] = account({ [ASSET_ID]: BIG });
    await expect(validate({ amount: BIG })).resolves.toEqual([]);
    accounts[SENDER] = account({ [ASSET_ID]: BIG - 1n });
    await expect(validate({ amount: BIG })).resolves.toEqual([TOO_LITTLE]);
  });

  it.each([
    ['the fee and the reserve', 100_999n, [MIN_BALANCE_ERROR]],
    ['the fee', 999n, [FEE_SHORT, MIN_BALANCE_ERROR]],
    ['nothing', 101_000n, []],
  ])('is short of %s', async (_label, amount, expected) => {
    accounts[SENDER] = account({ [ASSET_ID]: 1_000n }, amount as bigint);
    await expect(validate()).resolves.toEqual(expected);
  });
});

describe('a native send', () => {
  it('keeps the fee and the reserve', async () => {
    const most = 5_000_000n - 1_000n - 100_000n;
    await expect(validateNative(most)).resolves.toEqual([]);
    await expect(validateNative(most + 1n)).resolves.toEqual([
      MIN_BALANCE_ERROR,
    ]);
    await expect(validateNative(5_000_000n)).resolves.toEqual([
      NATIVE_SHORT,
      MIN_BALANCE_ERROR,
    ]);
  });

  it('is refused below 1000 base units', async () => {
    await expect(validateNative(1_000n)).resolves.toEqual([]);
    await expect(validateNative(999n)).resolves.toEqual([
      'Minimum transaction amount is 0.001 VOI',
    ]);
  });
});

describe('what a send asks of the node', () => {
  // Neither account's other assets are known.
  beforeEach(() => {
    const many = Object.fromEntries(
      Array.from({ length: 200 }, (_, i) => [1_000 + i, 1n])
    );
    accounts[SENDER] = account({ ...many, [ASSET_ID]: 1_000n });
    accounts[RECIPIENT] = account({ ...many, [ASSET_ID]: 0n });
  });
  const expectNoLists = () => {
    expect(assetDetails).not.toHaveBeenCalled();
    expect(AlgorandPriceService.getAssetPrices).not.toHaveBeenCalled();
    expect(
      PeraAssetMetadataService.prototype.getVerifiedTiers
    ).not.toHaveBeenCalled();
    expect(accountInformation.mock.calls).toEqual([[SENDER]]);
  };

  it('an ASA send: one read of each account', async () => {
    await expect(validate()).resolves.toEqual([]);
    expectNoLists();
    expect(accountAssetInformation.mock.calls).toEqual([[RECIPIENT, ASSET_ID]]);
  });

  it('a native send: one read of the sender', async () => {
    await expect(validateNative(10_000n)).resolves.toEqual([]);
    expectNoLists();
    expect(accountAssetInformation).not.toHaveBeenCalled();
  });
});

it('uses the cost the caller already reads for a contract token', async () => {
  jest.spyOn(network, 'getAccountBalance').mockResolvedValue({
    address: SENDER,
    amount: 5_000_000n,
    minBalance: 100_000n,
    assets: [{ assetType: 'arc200', contractId: 9, amount: 1_000n }],
  } as never);
  const estimate = jest
    .spyOn(Arc200TransactionService, 'estimateArc200TransferCost')
    .mockResolvedValue({ total: 1_000n } as never);
  const validateToken = (cost: Promise<{ total: number | bigint }>) =>
    validate(
      { assetId: undefined, assetType: 'arc200', contractId: 9 },
      100,
      cost
    );

  await expect(
    validateToken(Promise.resolve({ total: 1_000n }))
  ).resolves.toEqual([]);
  await expect(
    validateToken(Promise.resolve({ total: 5_000_001n }))
  ).resolves.toEqual([
    'Insufficient VOI balance for ARC-200 transfer fees and MBR',
    MIN_BALANCE_ERROR,
  ]);
  const unread = Promise.reject(new Error('timeout'));
  unread.catch(() => {});
  await expect(validateToken(unread)).resolves.toEqual([
    'Failed to estimate ARC-200 transfer cost',
  ]);
  expect(estimate).not.toHaveBeenCalled();
});
