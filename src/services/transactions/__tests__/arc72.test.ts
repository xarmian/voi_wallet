/**
 * ARC-72 sends ask the node, by simulating the transfer alone, whether the
 * collection's contract needs a storage payment. Everything runs through the
 * real services on a faked algod client.
 */
import algosdk from 'algosdk';
import { makeAddress } from '@/__tests__/fixtures/algorand';
import { NetworkId } from '@/types/network';
import { AccountType } from '@/types/wallet';

const mockFalconSenders = new Set<string>();
const mockWalletAccounts: { address: string; type: string }[] = [];
const mockSigningInfo = jest.fn();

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
    resolveSigningRoute: async (address: string) =>
      mockFalconSenders.has(address)
        ? { kind: 'falcon', signingAccountId: 'pq', signingAddress: address }
        : { kind: 'software', signingAddress: address },
    getSigningInfo: (...args: unknown[]) => mockSigningInfo(...args),
  },
}));
jest.mock('@/services/security/transactionTracker', () => ({
  __esModule: true,
  TransactionTracker: { validateNewTransaction: async () => [] },
}));
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: {
    getAllAccounts: async () => mockWalletAccounts,
    getCurrentWallet: async () => ({ accounts: mockWalletAccounts }),
  },
}));

import { NetworkService } from '@/services/network';
import { getNetworkConfig } from '@/services/network/config';
import {
  TransactionService,
  type TransactionParams,
  type UnsignedTransactionGroup,
} from '@/services/transactions';
import { Arc72TransactionService, type Arc72TransferParams } from '../arc72';
import { falconMinimumFee } from '../pqFees';

const SENDER = makeAddress('arc72:sender');
const FALCON = makeAddress('arc72:falcon-sender');
const RECIPIENT = makeAddress('arc72:recipient');
const AIRGAP = makeAddress('arc72:airgap-signer');
const APP_ID = 67890;
const ESCROW = algosdk.getApplicationAddress(APP_ID).toString();
const STORAGE = 28500;
const MIN_BALANCE = 100_000n;
const COST_SHORT = 'Insufficient VOI balance for ARC-72 transfer fees and MBR';
const MIN_BALANCE_ERROR =
  'Transaction would violate minimum balance requirement';

type Simulation = Record<string, unknown>;
const boxes = (name: string) => ({
  unnamedResourcesAccessed: {
    boxes: [{ app: BigInt(APP_ID), name: new TextEncoder().encode(name) }],
  },
});
const accepted = (name: string, count = 1): Simulation => ({
  txnGroups: [
    {
      txnResults: Array.from({ length: count }, () => ({ txnResult: {} })),
      ...boxes(name),
    },
  ],
});
const belowMinimum = (): Simulation => ({
  txnGroups: [
    {
      failureMessage: `account ${ESCROW} balance 645100 below min 673600 (0 assets)`,
      txnResults: [{ txnResult: {} }],
      ...boxes('unfunded'),
    },
  ],
});

/** One network's faked node. */
function fakeAlgod(id: NetworkId) {
  const service = NetworkService.getInstance(id);
  const node = {
    service,
    /** Fee per byte, as the node suggests it. */
    perByte: 0n,
    funds: 5_000_000n,
    /** Whether the contract can pay for the new holder's storage itself. */
    spare: true,
    /** Answers a simulation of `count` transactions. */
    simulate: jest.fn(async (count: number): Promise<Simulation> => {
      if (count === 2) return accepted('funded', 2);
      return node.spare ? accepted('alone') : belowMinimum();
    }),
    accountInformation: jest.fn((_address: string) => ({
      do: async () => ({
        amount: node.funds,
        minBalance: MIN_BALANCE,
        assets: [],
      }),
    })),
    getAccountBalance: jest.spyOn(service, 'getAccountBalance'),
  };
  (service as any).algodClient = {
    accountInformation: node.accountInformation,
    getTransactionParams: () => ({
      do: async () => ({
        flatFee: false,
        fee: node.perByte,
        minFee: 1000n,
        firstValid: 100n,
        lastValid: 1100n,
        genesisID: getNetworkConfig(id).genesisId,
        genesisHash: new Uint8Array(
          Buffer.from(getNetworkConfig(id).genesisHash, 'base64')
        ),
      }),
    }),
    simulateTransactions: (request: algosdk.modelsv2.SimulateRequest) => ({
      do: () => node.simulate(request.txnGroups[0].txns.length),
    }),
  };
  return node;
}

const realClients = [NetworkId.VOI_MAINNET, NetworkId.ALGORAND_MAINNET].map(
  (id) => [id, NetworkService.getInstance(id).getAlgodClient()] as const
);
let voi: ReturnType<typeof fakeAlgod>;
let algo: ReturnType<typeof fakeAlgod>;

beforeEach(() => {
  TransactionService.resetForWipe();
  mockFalconSenders.clear();
  mockFalconSenders.add(FALCON);
  mockWalletAccounts.length = 0;
  mockWalletAccounts.push(
    { address: SENDER, type: AccountType.STANDARD },
    { address: FALCON, type: AccountType.STANDARD }
  );
  mockSigningInfo.mockReset().mockImplementation(async (address: string) => ({
    canSign: true,
    signingAddress: address,
    isRekeyed: false,
    scheme: mockFalconSenders.has(address) ? 'falcon' : 'ed25519',
  }));
  voi = fakeAlgod(NetworkId.VOI_MAINNET);
  algo = fakeAlgod(NetworkId.ALGORAND_MAINNET);
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());
afterAll(() => {
  for (const [id, client] of realClients)
    (NetworkService.getInstance(id) as any).algodClient = client;
});

const transfer = (from = SENDER) => ({
  from,
  to: RECIPIENT,
  tokenId: '9',
  contractId: APP_ID,
  networkId: NetworkId.VOI_MAINNET,
});
const send = (
  overrides: Partial<TransactionParams> = {}
): TransactionParams => ({
  ...transfer(),
  amount: 0,
  assetType: 'arc72',
  ...overrides,
});
const build = (params: Arc72TransferParams = transfer()) =>
  Arc72TransactionService.buildArc72TransferGroup(params);
const estimate = (from = SENDER) =>
  Arc72TransactionService.estimateArc72TransferCost(transfer(from));
const validate = (overrides: Partial<TransactionParams> = {}) => {
  const params = send(overrides);
  return TransactionService.validateTransaction(params, {
    address: params.from,
    type: AccountType.STANDARD,
  });
};
/** What the group takes from the sender, added up here on its own. */
const costOf = (transactions: algosdk.Transaction[]) =>
  transactions.reduce(
    (sum, txn) => sum + txn.fee + (txn.payment?.amount ?? 0n),
    0n
  );
const boxNames = (txn: algosdk.Transaction) =>
  txn.applicationCall!.boxes.map((box) => new TextDecoder().decode(box.name));

describe('the storage payment', () => {
  it('is left out when the transfer simulates cleanly alone', async () => {
    const { transactions, needsMbrPayment } = await build();
    expect(transactions.map((txn) => txn.type)).toEqual(['appl']);
    expect(transactions[0].group).toBeUndefined();
    expect(boxNames(transactions[0])).toEqual(['alone']);
    expect(needsMbrPayment).toBe(false);
    expect(voi.simulate.mock.calls).toEqual([[1]]);
    await expect(estimate()).resolves.toEqual({
      fee: 1000,
      mbrAmount: 0,
      total: 1000,
      needsMbrPayment: false,
    });
  });

  it('goes first when the contract would fall below its minimum', async () => {
    voi.spare = false;
    const { transactions, txnBytes, needsMbrPayment } = await build();
    expect(needsMbrPayment).toBe(true);
    expect(transactions.map((txn) => txn.type)).toEqual(['pay', 'appl']);
    expect(transactions[0].payment?.receiver.toString()).toBe(ESCROW);
    expect(transactions[0].payment?.amount).toBe(BigInt(STORAGE));
    expect(boxNames(transactions[1])).toEqual(['funded']);

    const decoded = txnBytes.map(algosdk.decodeUnsignedTransaction);
    const ids = decoded.map((txn) => txn.group);
    decoded.forEach((txn) => (txn.group = undefined));
    const canonical = algosdk.computeGroupID(decoded);
    expect(ids).toEqual([canonical, canonical]);

    await expect(estimate()).resolves.toEqual({
      fee: 2000,
      mbrAmount: STORAGE,
      total: 2000 + STORAGE,
      needsMbrPayment: true,
    });
  });

  it('is kept when only the funded simulation answers', async () => {
    voi.simulate.mockRejectedValueOnce(new Error('503'));
    const { transactions } = await build();
    expect(transactions.map((txn) => txn.type)).toEqual(['pay', 'appl']);
    expect(boxNames(transactions[1])).toEqual(['funded']);
  });

  it('keeps the boxes of a refused transfer when the funded simulation fails', async () => {
    voi.spare = false;
    voi.simulate
      .mockResolvedValueOnce(belowMinimum())
      .mockRejectedValueOnce(new Error('503'));
    const { transactions } = await build();
    expect(transactions.map((txn) => txn.type)).toEqual(['pay', 'appl']);
    expect(boxNames(transactions[1])).toEqual(['unfunded']);
  });

  it('rejects the build when neither simulation answers', async () => {
    voi.simulate.mockRejectedValue(new Error('node unreachable'));
    await expect(build()).rejects.toThrow('node unreachable');
    await expect(estimate()).rejects.toThrow('node unreachable');
  });

  it('does not throw for a transfer the contract refuses both ways', async () => {
    voi.simulate.mockResolvedValue(belowMinimum());
    await expect(build()).resolves.toMatchObject({ needsMbrPayment: true });
  });
});

describe('the storage payment when the simulation passes', () => {
  const expectPayment = async (
    extra: { forceMbrPayment?: boolean } = {}
  ): Promise<void> => {
    const { transactions } = await build({ ...transfer(), ...extra });
    expect(transactions.map((txn) => txn.type)).toEqual(['pay', 'appl']);
    expect(transactions[0].payment?.amount).toBe(BigInt(STORAGE));
    // Only the call alone was simulated, and it passed.
    expect(voi.simulate.mock.calls).toEqual([[1]]);
  };

  it('when the caller forces it', () =>
    expectPayment({ forceMbrPayment: true }));

  it('for an air-gap account', () => {
    mockWalletAccounts[0].type = AccountType.REMOTE_SIGNER;
    return expectPayment();
  });

  it('omits the payment for an air-gap account rekeyed to a standard account in the wallet', async () => {
    const signer = makeAddress('arc72:local-signer');
    mockWalletAccounts[0].type = AccountType.REMOTE_SIGNER;
    mockWalletAccounts.push({ address: signer, type: AccountType.STANDARD });
    mockSigningInfo.mockResolvedValue({ signingAddress: signer });

    const { transactions, needsMbrPayment } = await build();
    expect(transactions.map((txn) => txn.type)).toEqual(['appl']);
    expect(needsMbrPayment).toBe(false);
    expect(voi.simulate.mock.calls).toEqual([[1]]);
  });

  it('for an account rekeyed to an air-gap signer', () => {
    mockWalletAccounts.push({
      address: AIRGAP,
      type: AccountType.REMOTE_SIGNER,
    });
    mockSigningInfo.mockResolvedValue({ signingAddress: AIRGAP });
    return expectPayment();
  });

  it('when the signer can not be read', () => {
    mockSigningInfo.mockRejectedValue(new Error('offline'));
    return expectPayment();
  });
});

describe('what an NFT send asks of the node', () => {
  it('never loads a token list, for the recipient or the sender', async () => {
    await estimate();
    await TransactionService.estimateTransactionCost(send());
    await expect(validate()).resolves.toEqual([]);
    await TransactionService.buildTransaction(send());
    expect(voi.getAccountBalance).not.toHaveBeenCalled();
    // The sender's funds, once, for the validation.
    expect(voi.accountInformation.mock.calls).toEqual([[SENDER]]);
  });

  it('is asked on the network of the request', async () => {
    // Only the request's network needs the payment.
    algo.spare = false;
    algo.funds = BigInt(2000 + STORAGE) + MIN_BALANCE - 1n;
    await expect(
      validate({ networkId: NetworkId.ALGORAND_MAINNET })
    ).resolves.toEqual([MIN_BALANCE_ERROR]);
    algo.funds += 1n;
    await expect(
      validate({ networkId: NetworkId.ALGORAND_MAINNET })
    ).resolves.toEqual([]);
    expect(voi.simulate).not.toHaveBeenCalled();
    expect(voi.accountInformation).not.toHaveBeenCalled();
  });

  it('reports a failed read of the sender and a failed estimate', async () => {
    voi.simulate.mockRejectedValue(new Error('503'));
    await expect(validate()).resolves.toEqual([
      'Failed to estimate ARC-72 transfer cost',
    ]);
    voi.accountInformation.mockReturnValue({
      do: async () => {
        throw new Error('503');
      },
    });
    await expect(validate()).resolves.toEqual([
      'Failed to validate account balance',
    ]);
  });
});

describe("the sender's minimum balance", () => {
  it.each([
    ['without the storage payment', SENDER, true, 1000n],
    ['with the storage payment', SENDER, false, 2000n + BigInt(STORAGE)],
    [
      'for a post-quantum sender, whose fee is higher',
      FALCON,
      false,
      6000n + BigInt(STORAGE),
    ],
  ])('is kept back %s', async (_label, from, spare, cost) => {
    voi.spare = spare;
    voi.funds = cost + MIN_BALANCE;
    await expect(validate({ from })).resolves.toEqual([]);
    voi.funds -= 1n;
    await expect(validate({ from })).resolves.toEqual([MIN_BALANCE_ERROR]);
    voi.funds = cost;
    await expect(validate({ from })).resolves.toEqual([MIN_BALANCE_ERROR]);
    voi.funds = cost - 1n;
    await expect(validate({ from })).resolves.toEqual([
      COST_SHORT,
      MIN_BALANCE_ERROR,
    ]);
  });
});

describe('the transaction cache', () => {
  it('never serves an ARC-72 build', async () => {
    const params = send();
    const first = (await TransactionService.buildTransaction(
      params
    )) as UnsignedTransactionGroup;
    expect(first.transactions).toHaveLength(1);
    await expect(
      TransactionService.getCachedUnsignedTransaction(params)
    ).resolves.toBeNull();
    voi.spare = false;
    const second = (await TransactionService.buildTransaction(
      params
    )) as UnsignedTransactionGroup;
    expect(second.transactions).toHaveLength(2);
  });

  it('gives a prepared group back as it is', async () => {
    const preparedGroup = await build();
    voi.simulate.mockClear();
    const params = send({ preparedGroup });
    const built = (await TransactionService.buildTransaction(
      params
    )) as UnsignedTransactionGroup;
    expect(built.transactions).toBe(preparedGroup.transactions);
    expect(built.txnBytes).toBe(preparedGroup.txnBytes);
    await expect(
      TransactionService.getCachedUnsignedTransaction(params)
    ).resolves.toBe(preparedGroup);
    expect(voi.simulate).not.toHaveBeenCalled();
  });
});

describe('a post-quantum sender on a network with a per-byte fee', () => {
  it.each([
    ['with', false, 2],
    ['without', true, 1],
  ])(
    'pays it on every member %s the payment, and the estimate says so',
    async (_label, spare, members) => {
      voi.perByte = 10n;
      voi.spare = spare;
      const { transactions, txnBytes } = await build(transfer(FALCON));
      expect(transactions).toHaveLength(members);
      txnBytes.forEach((bytes, i) => {
        // The fee is worked out on the flat-fee build, before the group id.
        const measured = algosdk.decodeUnsignedTransaction(bytes);
        measured.group = undefined;
        measured.fee = 3000n;
        const wanted = falconMinimumFee(measured, {
          minFee: 1000n,
          perByte: 10n,
        });
        expect(wanted).toBeGreaterThan(3000n);
        expect(transactions[i].fee).toBe(wanted);
      });
      const cost = await estimate(FALCON);
      expect(BigInt(cost.total)).toBe(costOf(transactions));
      expect(cost.mbrAmount).toBe(spare ? 0 : STORAGE);
      expect(cost.fee).toBe(cost.total - cost.mbrAmount);
    }
  );
});
