/**
 * Post-quantum fees, one row per builder: a transaction whose signer is a
 * post-quantum (Falcon) key pays a flat 3x the network minimum fee (or the
 * per-byte base plus the surcharge when the per-byte fee is above 0); an
 * ed25519 signer's fee is unchanged. In a group every Falcon-signed member pays
 * its own surcharge. Also the unsigned-transaction caches: the network and the
 * signer scheme are part of both cache keys.
 *
 * Only the network, the signing route and storage are mocked; every builder
 * and every encoding is real.
 */
import algosdk from 'algosdk';
import { makeAddress } from '@/__tests__/fixtures/algorand';
import { AccountType } from '@/types/wallet';
import { NetworkId } from '@/types/network';
import { NetworkService } from '@/services/network';

const mockPerByte = { value: 0n };
const mockMinFee = { value: 1000n };
const mockFalconSenders = new Set<string>();
const mockSubmit = jest.fn(async () => ({ txId: 'TXID', confirmed: true }));
const mockAccountInfo = jest.fn();
const mockCreator = () => makeAddress('pq:creator');

jest.mock('@/services/network', () => {
  const svc = (networkId?: string) => ({
    getSuggestedParams: async () => ({
      flatFee: false,
      fee: mockPerByte.value,
      minFee: mockMinFee.value,
      firstValid: 100n,
      lastValid: 1100n,
      genesisID: networkId === 'algorand-mainnet' ? 'mainnet-v1.0' : 'voi',
      genesisHash: new Uint8Array(32).fill(
        networkId === 'algorand-mainnet' ? 2 : 1
      ),
    }),
    getAlgodClient: () => ({
      simulateTransactions: () => ({
        do: async () => ({ txnGroups: [{ txnResults: [{ txnResult: {} }] }] }),
      }),
      getAssetByID: () => ({
        do: async () => ({ params: { creator: mockCreator() } }),
      }),
      accountInformation: (addr: string) => ({
        do: async () => mockAccountInfo(addr),
      }),
    }),
    submitTransaction: (...args: unknown[]) => mockSubmit(...(args as [])),
    estimateTransactionFee: async () => 1000,
  });
  return {
    __esModule: true,
    networkService: svc(),
    NetworkService: { getInstance: (id?: string) => svc(id) },
  };
});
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
const mockSignTransaction = jest.fn();
jest.mock('@/services/secure/keyManager', () => ({
  __esModule: true,
  SecureKeyManager: {
    resolveSigningRoute: jest.fn(async (address: string) =>
      mockFalconSenders.has(address)
        ? { kind: 'falcon', signingAccountId: 'pq', signingAddress: address }
        : { kind: 'software', signingAddress: address }
    ),
    getSigningInfo: jest.fn(async (sender: string) => ({
      signingAddress: sender,
    })),
    getLedgerSigningInfo: jest.fn(),
    signTransaction: (...args: unknown[]) => mockSignTransaction(...args),
  },
}));
jest.mock('@/services/security/transactionTracker', () => ({
  __esModule: true,
  TransactionTracker: { validateNewTransaction: async () => [] },
}));
const mockWalletAccounts: { id: string; address: string; type: string }[] = [];
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: {
    getAllAccounts: async () => mockWalletAccounts,
    getCurrentWallet: async () => ({ accounts: mockWalletAccounts }),
  },
}));
jest.mock('@/services/secure/AccountSecureStorage', () => ({
  AccountSecureStorage: {
    probeSecretPresenceStrict: async () => false,
    getPrivateKey: async () => {
      throw new Error('no key');
    },
    clearPrivateKeyCache: () => {},
  },
}));
jest.mock('@/services/remoteSigner/signingRouter', () => ({
  checkRemoteSigningRequired: () => ({ needsRemoteSigning: false }),
}));

import { TransactionService } from '@/services/transactions';
import { buildAsaOptInTransaction, buildAsaOptOutTransaction } from '../asa';
import { Arc200TransactionService } from '../arc200';
import { Arc72TransactionService } from '../arc72';
import { UnifiedTransactionSigner } from '../unifiedSigner';
import { FALCON_FEE_MULTIPLIER } from '@/services/secure/falcon/postQuantum';
import { falconFeeWithSurcharge, falconMinimumFee } from '../pqFees';
import { buildApplTransaction, buildKeyregTransaction } from '../keyregAppl';
import { isNetworkFeeRaised } from '../reviewedFee';

const ES = makeAddress('pq:ed25519-sender');
const FS = makeAddress('pq:falcon-sender');
const R = makeAddress('pq:recipient');
const OWNER = makeAddress('pq:owner');
const ASSET_ID = 12345;
const APP_ID = 67890;
const APP_ID_2 = 67891;

function standard(id: string, address: string) {
  return { id, address, type: AccountType.STANDARD as string };
}

/** The transaction keyreg/appl handed to the signer. */
async function signedViaUnified(
  request: Record<string, unknown>
): Promise<algosdk.Transaction[]> {
  const seen: algosdk.Transaction[] = [];
  mockSignTransaction.mockImplementation(async (txn: algosdk.Transaction) => {
    seen.push(txn);
    return new Uint8Array([1]);
  });
  const result = await new UnifiedTransactionSigner().signTransaction(
    request as never
  );
  expect(result.success).toBe(true);
  return seen;
}

type Row = [string, (sender: string) => Promise<algosdk.Transaction[]>];

const builders: Row[] = [
  [
    'transactions/index.ts buildVoiTransaction',
    async (sender) => [
      (
        await TransactionService.buildVoiTransaction({
          from: sender,
          to: R,
          amount: 1,
          networkId: NetworkId.VOI_MAINNET,
        })
      ).txn,
    ],
  ],
  [
    'transactions/index.ts buildAsaTransaction',
    async (sender) => [
      (
        await TransactionService.buildAsaTransaction({
          from: sender,
          to: R,
          amount: 1,
          assetId: ASSET_ID,
          networkId: NetworkId.VOI_MAINNET,
        })
      ).txn,
    ],
  ],
  [
    'transactions/index.ts buildRekeyTransaction',
    async (sender) => [
      (
        await TransactionService.buildRekeyTransaction({
          fromAddress: sender,
          rekeyToAddress: R,
          networkId: NetworkId.VOI_MAINNET,
        })
      ).txn,
    ],
  ],
  [
    'transactions/index.ts buildRekeyReverseTransaction',
    async (sender) => [
      (
        await TransactionService.buildRekeyReverseTransaction({
          fromAddress: sender,
          networkId: NetworkId.VOI_MAINNET,
        })
      ).txn,
    ],
  ],
  [
    'asa.ts buildAsaOptInTransaction',
    async (sender) => [
      await buildAsaOptInTransaction({
        assetId: ASSET_ID,
        from: sender,
        networkId: NetworkId.VOI_MAINNET,
      }),
    ],
  ],
  [
    'asa.ts buildAsaOptOutTransaction',
    async (sender) => [
      await buildAsaOptOutTransaction({
        assetId: ASSET_ID,
        from: sender,
        networkId: NetworkId.VOI_MAINNET,
      }),
    ],
  ],
  [
    'arc200.ts buildArc200TransferGroup (MBR payment + app call)',
    async (sender) =>
      (
        await Arc200TransactionService.buildArc200TransferGroup({
          from: sender,
          to: R,
          amount: 1n,
          contractId: APP_ID,
          networkId: NetworkId.VOI_MAINNET,
          forceMbrPayment: true,
        } as never)
      ).transactions,
  ],
  [
    'arc200.ts buildArc200TransferFromGroup (MBR payment + app call)',
    async (sender) =>
      (
        await Arc200TransactionService.buildArc200TransferFromGroup({
          contractId: APP_ID,
          from: OWNER,
          to: R,
          amount: 1n,
          sender,
          networkId: NetworkId.VOI_MAINNET,
          forceMbrPayment: true,
        } as never)
      ).transactions,
  ],
  [
    'arc200.ts buildBatchClaimTransactionGroup',
    async (sender) =>
      (
        await Arc200TransactionService.buildBatchClaimTransactionGroup(
          [{ contractId: APP_ID, from: OWNER, to: R, amount: 1n, sender }],
          NetworkId.VOI_MAINNET,
          true
        )
      ).transactions,
  ],
  [
    'arc72.ts buildArc72TransferGroup (MBR payment + app call)',
    async (sender) =>
      (
        await Arc72TransactionService.buildArc72TransferGroup({
          from: sender,
          to: R,
          tokenId: '1',
          contractId: APP_ID,
          networkId: NetworkId.VOI_MAINNET,
          forceMbrPayment: true,
        })
      ).transactions,
  ],
  [
    'unifiedSigner.ts signKeyregTransaction',
    (sender) =>
      signedViaUnified({
        type: 'keyreg',
        account: { address: sender, type: AccountType.STANDARD },
        keyregParams: {
          address: sender,
          goOffline: true,
          networkId: NetworkId.VOI_MAINNET,
        },
      }),
  ],
  [
    'unifiedSigner.ts signApplTransaction',
    (sender) =>
      signedViaUnified({
        type: 'appl',
        account: { address: sender, type: AccountType.STANDARD },
        applParams: {
          senderAddress: sender,
          appId: APP_ID,
          networkId: NetworkId.VOI_MAINNET,
        },
      }),
  ],
];

/** The group id recomputed over the members as they are now. */
function canonicalGroup(txns: algosdk.Transaction[]): string {
  const copies = txns.map((t) => {
    const c = algosdk.decodeUnsignedTransaction(
      algosdk.encodeUnsignedTransaction(t)
    );
    c.group = undefined;
    return c;
  });
  return Buffer.from(algosdk.computeGroupID(copies)).toString('hex');
}

beforeEach(() => {
  TransactionService.resetForWipe();
  mockPerByte.value = 0n;
  mockMinFee.value = 1000n;
  mockFalconSenders.clear();
  mockFalconSenders.add(FS);
  mockWalletAccounts.length = 0;
  mockWalletAccounts.push(
    standard('es', ES),
    standard('fs', FS),
    standard('r', R)
  );
  mockAccountInfo.mockImplementation(async () => ({
    assets: [{ assetId: BigInt(ASSET_ID), amount: 0n }],
  }));
  mockSignTransaction.mockReset();
});

describe('every builder: the signer scheme decides the fee', () => {
  it('the multiplier is a single constant of 3', () => {
    expect(FALCON_FEE_MULTIPLIER).toBe(3n);
  });

  it.each(builders)(
    '%s: a post-quantum signer pays 3x the minimum fee on every member',
    async (_name, build) => {
      const txns = await build(FS);
      expect(txns.length).toBeGreaterThan(0);
      for (const txn of txns) {
        expect(txn.sender.toString()).toBe(FS);
        expect(txn.fee).toBe(3000n);
      }
      if (txns.length > 1) {
        const group = Buffer.from(txns[0].group!).toString('hex');
        expect(group).toBe(canonicalGroup(txns));
      }
    }
  );

  it.each(builders)(
    '%s: an ed25519 signer pays what it paid before',
    async (_name, build) => {
      const txns = await build(ES);
      for (const txn of txns) {
        expect(txn.fee).toBe(1000n);
      }
    }
  );

  it.each(builders)(
    '%s: the surcharge follows the network minimum fee',
    async (_name, build) => {
      mockMinFee.value = 2000n;
      for (const txn of await build(FS)) {
        expect(txn.fee).toBe(6000n);
      }
    }
  );
});

describe('per-byte fees', () => {
  it('a per-byte fee above 0: the Falcon size-based base plus the surcharge', async () => {
    mockPerByte.value = 10n;
    const { txn } = await TransactionService.buildVoiTransaction({
      from: FS,
      to: R,
      amount: 1,
      networkId: NetworkId.VOI_MAINNET,
    });
    // The size is measured on the transaction as built with the flat fee.
    const measured = algosdk.decodeUnsignedTransaction(
      algosdk.encodeUnsignedTransaction(txn)
    );
    measured.fee = 3000n;
    const size = BigInt(measured.toByte().length);
    const base = 10n * (size + 1793n + 1423n + 64n);
    expect(base).toBeGreaterThan(1000n);
    expect(txn.fee).toBe(base + 2000n);
  });

  it('a per-byte fee above 0 leaves an ed25519 signer on the algosdk estimate', async () => {
    mockPerByte.value = 10n;
    const { txn } = await TransactionService.buildVoiTransaction({
      from: ES,
      to: R,
      amount: 1,
      networkId: NetworkId.VOI_MAINNET,
    });
    const expected = algosdk.makePaymentTxnWithSuggestedParamsFromObject({
      sender: ES,
      receiver: R,
      amount: 1,
      suggestedParams: {
        flatFee: false,
        fee: 10n,
        minFee: 1000n,
        firstValid: 100n,
        lastValid: 1100n,
        genesisID: 'voi',
        genesisHash: new Uint8Array(32).fill(1),
      },
    });
    expect(txn.fee).toBe(expected.fee);
  });

  it('falconMinimumFee parity with applyFalconPerByteFee (flat and per-byte)', async () => {
    for (const perByte of [0n, 10n]) {
      TransactionService.resetForWipe();
      mockPerByte.value = perByte;
      const { txn } = await TransactionService.buildVoiTransaction({
        from: FS,
        to: R,
        amount: 1,
        networkId: NetworkId.VOI_MAINNET,
      });
      // The builder's fee is the flat fee, raised by applyFalconPerByteFee
      // when the per-byte fee is above 0; measured on the flat-fee build.
      const measured = algosdk.decodeUnsignedTransaction(
        algosdk.encodeUnsignedTransaction(txn)
      );
      measured.fee = 3000n;
      expect(
        falconMinimumFee(measured, { minFee: mockMinFee.value, perByte })
      ).toBe(txn.fee);
    }
  });
});

describe('falconFeeWithSurcharge: a fee the request already fixed', () => {
  const withFee = (fee: bigint) =>
    algosdk.makePaymentTxnWithSuggestedParamsFromObject({
      sender: FS,
      receiver: R,
      amount: 1,
      suggestedParams: {
        flatFee: true,
        fee,
        minFee: 1000,
        firstValid: 100,
        lastValid: 1100,
        genesisID: 'voi',
        genesisHash: new Uint8Array(32).fill(1),
      },
    });

  it('flat: the fee plus 2 x minFee, never below 3 x minFee', () => {
    const quote = { minFee: 1000n, perByte: 0n };
    expect(falconFeeWithSurcharge(withFee(0n), quote)).toBe(3000n);
    expect(falconFeeWithSurcharge(withFee(1000n), quote)).toBe(3000n);
    expect(falconFeeWithSurcharge(withFee(3000n), quote)).toBe(5000n);
    expect(falconFeeWithSurcharge(withFee(12345n), quote)).toBe(14345n);
  });

  it('per-byte: the fee plus the surcharge, raised to falconMinimumFee of the transaction carrying it', () => {
    const quote = { minFee: 1000n, perByte: 10n };
    const low = withFee(1000n);
    const surcharged = withFee(3000n);
    const floor = falconMinimumFee(surcharged, quote);
    expect(floor).toBeGreaterThan(3000n);
    expect(falconFeeWithSurcharge(low, quote)).toBe(floor);
    // A fee whose surcharged value is above the floor keeps it.
    const high = withFee(floor);
    expect(falconFeeWithSurcharge(high, quote)).toBe(floor + 2000n);
    // The input is not modified.
    expect(low.fee).toBe(1000n);
  });

  it('beyond a uint64: returned as it is, for the caller to refuse', () => {
    const fee = 0xffff_ffff_ffff_ffffn - 1000n;
    expect(
      falconFeeWithSurcharge(withFee(fee), { minFee: 1000n, perByte: 10n })
    ).toBe(fee + 2000n);
  });
});

describe('groups', () => {
  it('a batch claim with mixed signers: each Falcon-signed member pays its own surcharge', async () => {
    const group =
      await Arc200TransactionService.buildBatchClaimTransactionGroup(
        [
          { contractId: APP_ID, from: OWNER, to: R, amount: 1n, sender: FS },
          { contractId: APP_ID_2, from: OWNER, to: R, amount: 1n, sender: ES },
        ],
        NetworkId.VOI_MAINNET,
        true
      );
    const fees = group.transactions.map((t) => [t.sender.toString(), t.fee]);
    expect(fees).toEqual([
      [FS, 3000n],
      [FS, 3000n],
      [ES, 1000n],
      [ES, 1000n],
    ]);
    expect(Buffer.from(group.transactions[0].group!).toString('hex')).toBe(
      canonicalGroup(group.transactions)
    );
  });
});

describe('a fee the request names (keyreg, appl)', () => {
  it.each([
    ['keyreg', 'keyregParams'],
    ['appl', 'applParams'],
  ])(
    '%s: a post-quantum signer adds the surcharge to the requested fee; ed25519 keeps it',
    async (type, key) => {
      const request = (sender: string) => ({
        type,
        account: { address: sender, type: AccountType.STANDARD },
        [key]:
          type === 'keyreg'
            ? {
                address: sender,
                goOffline: true,
                fee: 5000,
                networkId: NetworkId.VOI_MAINNET,
              }
            : {
                senderAddress: sender,
                appId: APP_ID,
                fee: 5000,
                networkId: NetworkId.VOI_MAINNET,
              },
      });
      const [falcon] = await signedViaUnified(request(FS));
      expect(falcon.fee).toBe(7000n);
      const [ed] = await signedViaUnified(request(ES));
      expect(ed.fee).toBe(5000n);
    }
  );

  it('keyreg and appl pass the post-quantum opt-in to the signer', async () => {
    await signedViaUnified({
      type: 'keyreg',
      account: { address: FS, type: AccountType.STANDARD },
      keyregParams: {
        address: FS,
        goOffline: true,
        networkId: NetworkId.VOI_MAINNET,
      },
    });
    expect(mockSignTransaction.mock.calls[0][5]).toEqual({
      allowPostQuantum: true,
    });
    mockSignTransaction.mockClear();
    await signedViaUnified({
      type: 'appl',
      account: { address: FS, type: AccountType.STANDARD },
      applParams: {
        senderAddress: FS,
        appId: APP_ID,
        networkId: NetworkId.VOI_MAINNET,
      },
    });
    expect(mockSignTransaction.mock.calls[0][5]).toEqual({
      allowPostQuantum: true,
    });
  });
});

describe('the fee the person reviewed (keyreg, appl)', () => {
  const keyregParams = {
    address: FS,
    goOffline: true,
    fee: 1000,
    networkId: NetworkId.VOI_MAINNET,
  };
  const applParams = {
    senderAddress: FS,
    appId: APP_ID,
    fee: 1000,
    networkId: NetworkId.VOI_MAINNET,
  };
  const network = NetworkService.getInstance(NetworkId.VOI_MAINNET);
  const rows = [
    {
      type: 'keyreg',
      build: () =>
        buildKeyregTransaction(keyregParams, network, NetworkId.VOI_MAINNET),
      request: (reviewedFee: number) => ({
        type: 'keyreg',
        account: { address: FS, type: AccountType.STANDARD },
        keyregParams: { ...keyregParams, reviewedFee },
      }),
    },
    {
      type: 'appl',
      build: () =>
        buildApplTransaction(applParams, network, NetworkId.VOI_MAINNET),
      request: (reviewedFee: number) => ({
        type: 'appl',
        account: { address: FS, type: AccountType.STANDARD },
        applParams: { ...applParams, reviewedFee },
      }),
    },
  ];

  beforeEach(() => {
    mockPerByte.value = 1n;
  });

  it.each(rows)(
    '$type: a network fee above it stops before the key is used',
    async ({ request }) => {
      mockSubmit.mockClear();
      mockSignTransaction.mockResolvedValue(new Uint8Array([1]));
      const result = await new UnifiedTransactionSigner().signTransaction(
        request(3000) as never
      );
      expect(result.success).toBe(false);
      expect(isNetworkFeeRaised(result.error)).toBe(true);
      expect(mockSignTransaction).not.toHaveBeenCalled();
      expect(mockSubmit).not.toHaveBeenCalled();
    }
  );

  it.each(rows)(
    '$type: the fee the builder returns is the fee that is signed',
    async ({ build, request }) => {
      const { fee } = await build();
      expect(fee).toBeGreaterThan(3000n);
      const [signed] = await signedViaUnified(request(Number(fee)));
      expect(signed.fee).toBe(fee);
    }
  );
});

describe('unsigned-transaction caches', () => {
  it('the rekey cache key includes the network', async () => {
    const voi = await TransactionService.buildRekeyTransaction({
      fromAddress: ES,
      rekeyToAddress: R,
      networkId: NetworkId.VOI_MAINNET,
    });
    const algo = await TransactionService.buildRekeyTransaction({
      fromAddress: ES,
      rekeyToAddress: R,
      networkId: NetworkId.ALGORAND_MAINNET,
    });
    expect(voi).not.toBe(algo);
    expect(algo.txn.genesisID).toBe('mainnet-v1.0');
  });

  it('the rekey cache key includes the signer scheme', async () => {
    const before = await TransactionService.buildRekeyReverseTransaction({
      fromAddress: ES,
      networkId: NetworkId.VOI_MAINNET,
    });
    expect(before.txn.fee).toBe(1000n);
    mockFalconSenders.add(ES);
    const after = await TransactionService.buildRekeyReverseTransaction({
      fromAddress: ES,
      networkId: NetworkId.VOI_MAINNET,
    });
    expect(after).not.toBe(before);
    expect(after.txn.fee).toBe(3000n);
  });

  it('the same rekey on the same network and scheme is still served from the cache', async () => {
    const params = {
      fromAddress: ES,
      rekeyToAddress: R,
      networkId: NetworkId.VOI_MAINNET,
    };
    const first = await TransactionService.buildRekeyTransaction(params);
    await expect(
      TransactionService.buildRekeyTransaction(params)
    ).resolves.toBe(first);
  });

  it('the transaction cache key includes the network and the signer scheme', async () => {
    const params = {
      from: ES,
      to: R,
      amount: 1,
      assetType: 'voi' as const,
      networkId: NetworkId.VOI_MAINNET,
    };
    const voi = await TransactionService.buildTransaction(params);
    const algo = await TransactionService.buildTransaction({
      ...params,
      networkId: NetworkId.ALGORAND_MAINNET,
    });
    expect(algo).not.toBe(voi);
    expect(await TransactionService.buildTransaction(params)).toBe(voi);

    mockFalconSenders.add(ES);
    const falcon = await TransactionService.buildTransaction(params);
    expect(falcon).not.toBe(voi);
    expect((falcon as { txn: algosdk.Transaction }).txn.fee).toBe(3000n);
  });
});
