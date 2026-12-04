// Post-quantum signing through SecureKeyManager.signTransaction: the opt-in,
// the fee floor and the network check all refuse before any key read; the
// output is checked against the RECORD (salt, address, sgnr); every entropy
// buffer read is zeroed on success and on each failure; and the transaction
// service never retries a Falcon refusal.
//
// Real Falcon: the jest mock of the native module runs falcon-wasm. Every
// entropy and address here is a public test vector (never fund them).

const mockGetCurrentWallet = jest.fn();
const mockGetPrivateKey = jest.fn();
const mockGetAccountRekeyInfo = jest.fn();
const mockGetSuggestedParams = jest.fn();
const mockSubmit = jest.fn();

jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: {
    getCurrentWallet: () => mockGetCurrentWallet(),
  },
}));
jest.mock('@/services/secure/AccountSecureStorage', () => ({
  AccountSecureStorage: {
    getPrivateKey: (...args: unknown[]) => mockGetPrivateKey(...args),
    probeSecretPresenceStrict: async () => false,
  },
}));
jest.mock('@/services/network', () => {
  const instance = (networkId?: string) => ({
    getAccountRekeyInfo: (...args: unknown[]) =>
      mockGetAccountRekeyInfo(...args),
    getSuggestedParams: () => mockGetSuggestedParams(networkId),
    getCurrentNetworkId: () => networkId ?? 'voi-mainnet',
    submitTransaction: (...args: unknown[]) => mockSubmit(...args),
  });
  return {
    NetworkService: { getInstance: instance },
    networkService: instance(),
  };
});
jest.mock('@/store/walletStore', () => ({
  getRekeyStateStrict: async (address: string) => {
    const { deriveRekeyState } = require('@/services/wallet/rekeyState');
    const info = await mockGetAccountRekeyInfo(address, true);
    const wallet = await mockGetCurrentWallet();
    return deriveRekeyState(address, info, wallet?.accounts ?? []);
  },
  useWalletStore: { getState: () => ({}) },
}));
jest.mock('@/services/secure/falcon/falconReady', () => ({
  whenFalconReady: async () => true,
}));
jest.mock('@/services/ledger/simpleLedgerSigner', () => ({
  simpleLedgerSigner: {},
}));
jest.mock('@/services/ledger/algorand', () => ({ ledgerAlgorandService: {} }));
jest.mock('@/services/ledger/transport', () => ({
  ledgerTransportService: {
    getConnectedDevice: () => null,
    getDevices: () => [],
  },
}));
jest.mock('@/services/security/transactionTracker', () => ({
  TransactionTracker: { recordTransaction: async () => {} },
}));

import algosdk from 'algosdk';
import * as falconNative from '@algorandfoundation/react-native-falcon';
import { SecureKeyManager } from '../keyManager';
import { TransactionService } from '@/services/transactions';
import {
  FalconFeeTooLowError,
  FalconSigningCheckError,
  POST_QUANTUM_REKEY_COPY,
  POST_QUANTUM_UNSUPPORTED_COPY,
  PostQuantumUnsupportedError,
} from '../falcon/postQuantum';
import {
  FalconEntropyLengthError,
  FalconSelfCheckError,
} from '../falcon/falconKeys';
import { runFalconSelfTest } from '../falcon/selfTest';
import { entropyOf, kat, paymentTxn } from '../falcon/__tests__/falconFixtures';
import { AccountType } from '@/types/wallet';
import { NetworkId } from '@/types/network';

const [v1, v2] = kat.vectors;
const F = v2.falconAddress; // salt 5
const A = v2.ed25519Address; // rekeyed to F on chain
const OTHER_F = v1.falconAddress;
const VOI_GH = v2.txn.genesisHash;

const falconRecord = (over: Record<string, unknown> = {}) => ({
  id: 'pq-1',
  address: F,
  publicKey: '',
  type: AccountType.FALCON,
  scheme: 'f1',
  salt: 5,
  isHidden: false,
  createdAt: '',
  lastUsed: '',
  ...over,
});
const standardA = {
  id: 'std-1',
  address: A,
  publicKey: '',
  type: AccountType.STANDARD,
  isHidden: false,
  createdAt: '',
  lastUsed: '',
};

/** Every buffer getPrivateKey handed out, in order. */
let reads: Uint8Array[];
let entropy: Uint8Array;

function txnFrom(
  sender: string,
  fee: number,
  genesisHashB64: string = VOI_GH
): algosdk.Transaction {
  return paymentTxn({
    sender,
    receiver: sender,
    amount: 0,
    fee,
    firstValid: 1000,
    lastValid: 2000,
    genesisID: 'voimain-v1.0',
    genesisHashB64,
  });
}

const allZero = (b: Uint8Array) => b.every((x) => x === 0);

const sign = (
  txn: algosdk.Transaction,
  sender: string,
  opts?: { allowPostQuantum?: true },
  networkId: NetworkId = NetworkId.VOI_MAINNET
) =>
  SecureKeyManager.signTransaction(
    txn,
    sender,
    '1234',
    networkId,
    undefined,
    opts
  );

const OPT_IN = { allowPostQuantum: true } as const;

beforeAll(async () => {
  await expect(runFalconSelfTest()).resolves.toMatchObject({ ok: true });
});

beforeEach(() => {
  reads = [];
  entropy = entropyOf(v2);
  mockGetCurrentWallet.mockReset();
  mockGetCurrentWallet.mockResolvedValue({
    accounts: [falconRecord(), standardA],
  });
  mockGetPrivateKey.mockReset();
  mockGetPrivateKey.mockImplementation(async () => {
    const copy = entropy.slice();
    reads.push(copy);
    return copy;
  });
  mockGetAccountRekeyInfo.mockReset();
  mockGetAccountRekeyInfo.mockImplementation(async (addr: string) =>
    addr === A ? { isRekeyed: true, authAddress: F } : { isRekeyed: false }
  );
  mockSubmit.mockReset();
  mockSubmit.mockResolvedValue({ txId: 'TXID', confirmed: true });
  mockGetSuggestedParams.mockReset();
  mockGetSuggestedParams.mockResolvedValue({
    flatFee: false,
    fee: 0n,
    minFee: 1000n,
    firstValid: 1000n,
    lastValid: 2000n,
    genesisID: 'voimain-v1.0',
    genesisHash: new Uint8Array(32),
  });
});

describe('refusals before any key read', () => {
  it('no opt-in: PostQuantumUnsupportedError with the default copy, no key read', async () => {
    const error = await sign(txnFrom(F, 3000), F).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PostQuantumUnsupportedError);
    expect((error as Error).message).toBe(POST_QUANTUM_UNSUPPORTED_COPY);
    expect(POST_QUANTUM_UNSUPPORTED_COPY).toBe(
      "This action isn't available for post-quantum accounts"
    );
    expect(mockGetPrivateKey).not.toHaveBeenCalled();
    expect(mockGetSuggestedParams).not.toHaveBeenCalled();
  });

  it('a fee one below 3x the minimum fee: FalconFeeTooLowError, no key read', async () => {
    await expect(sign(txnFrom(F, 2999), F, OPT_IN)).rejects.toBeInstanceOf(
      FalconFeeTooLowError
    );
    expect(mockGetPrivateKey).not.toHaveBeenCalled();
  });

  it('the floor follows the network minimum fee', async () => {
    mockGetSuggestedParams.mockResolvedValue({
      flatFee: false,
      fee: 0n,
      minFee: 2000n,
      firstValid: 1n,
      lastValid: 2n,
    });
    await expect(sign(txnFrom(F, 5999), F, OPT_IN)).rejects.toBeInstanceOf(
      FalconFeeTooLowError
    );
    expect(mockGetPrivateKey).not.toHaveBeenCalled();
  });

  it.each([
    ['the lookup fails', () => Promise.reject(new Error('node down'))],
    [
      'the minimum fee is zero',
      () =>
        Promise.resolve({
          flatFee: false,
          fee: 0n,
          minFee: 0n,
          firstValid: 1n,
        }),
    ],
  ])('minimum fee unknown (%s): refused, no key read', async (_label, impl) => {
    mockGetSuggestedParams.mockImplementation(impl);
    await expect(sign(txnFrom(F, 3000), F, OPT_IN)).rejects.toThrow(
      "Couldn't check the network fee"
    );
    expect(mockGetPrivateKey).not.toHaveBeenCalled();
  });

  it('a transaction for another network than the queried one: refused, no key read', async () => {
    await expect(
      sign(txnFrom(F, 3000), F, OPT_IN, NetworkId.ALGORAND_MAINNET)
    ).rejects.toThrow(/network/i);
    expect(mockGetPrivateKey).not.toHaveBeenCalled();
  });
});

describe('signing', () => {
  it('a fee of exactly 3x the minimum fee signs as the post-quantum account', async () => {
    const stxn = algosdk.decodeSignedTransaction(
      await sign(txnFrom(F, 3000), F, OPT_IN)
    );
    expect(stxn.pqsig).toBeDefined();
    expect(stxn.sig).toBeUndefined();
    expect(stxn.pqsig!.slt).toBe(5);
    expect(
      algosdk
        .addressFromPQKey(algosdk.FALCON_1024_SCHEME, stxn.pqsig!.pk)
        .address.toString()
    ).toBe(F);
    expect(stxn.sgnr).toBeUndefined();
    expect(mockGetPrivateKey).toHaveBeenCalledTimes(1);
    expect(mockGetPrivateKey).toHaveBeenCalledWith('pq-1', '1234');
  });

  it('an account rekeyed to the post-quantum record signs with sgnr = F', async () => {
    const stxn = algosdk.decodeSignedTransaction(
      await sign(txnFrom(A, 3000), A, OPT_IN)
    );
    expect(stxn.txn.sender.toString()).toBe(A);
    expect(stxn.pqsig!.slt).toBe(5);
    expect(stxn.sgnr?.toString()).toBe(F);
    expect(mockGetPrivateKey).toHaveBeenCalledWith('pq-1', '1234');
  });

  it('a signature costs two Falcon keygens: the entropy check and the signer', async () => {
    // Recorded for the device pass: an ARC-200 group with its MBR payment is
    // two signatures, so four keygens.
    const keygen = jest.spyOn(falconNative.falcon1024, 'generateKey');
    try {
      await sign(txnFrom(F, 3000), F, OPT_IN);
      expect(keygen).toHaveBeenCalledTimes(2);
    } finally {
      keygen.mockRestore();
    }
  });

  it('every entropy buffer read is zeroed after a signature', async () => {
    await sign(txnFrom(F, 3000), F, OPT_IN);
    await sign(txnFrom(A, 3000), A, OPT_IN);
    expect(reads).toHaveLength(2);
    expect(reads.every(allZero)).toBe(true);
  });
});

describe('self-check against the record', () => {
  it('a record whose stored salt differs from the derived one: FalconSelfCheckError, zeroed', async () => {
    mockGetCurrentWallet.mockResolvedValue({
      accounts: [falconRecord({ salt: 4 }), standardA],
    });
    await expect(sign(txnFrom(F, 3000), F, OPT_IN)).rejects.toBeInstanceOf(
      FalconSelfCheckError
    );
    expect(reads).toHaveLength(1);
    expect(reads.every(allZero)).toBe(true);
  });

  it("a record whose address isn't the entropy's: FalconSelfCheckError, zeroed", async () => {
    mockGetCurrentWallet.mockResolvedValue({
      accounts: [falconRecord({ address: OTHER_F, salt: 0 })],
    });
    await expect(
      sign(txnFrom(OTHER_F, 3000), OTHER_F, OPT_IN)
    ).rejects.toBeInstanceOf(FalconSelfCheckError);
    expect(reads).toHaveLength(1);
    expect(reads.every(allZero)).toBe(true);
  });

  it('entropy of the wrong length: refused and zeroed', async () => {
    entropy = new Uint8Array(31).fill(9);
    await expect(sign(txnFrom(F, 3000), F, OPT_IN)).rejects.toBeInstanceOf(
      FalconEntropyLengthError
    );
    expect(reads).toHaveLength(1);
    expect(reads.every(allZero)).toBe(true);
  });
});

describe('the transaction service and Falcon refusals', () => {
  it('a Falcon self-check failure is not retried or relabelled', async () => {
    mockGetCurrentWallet.mockResolvedValue({
      accounts: [falconRecord({ salt: 4 }), standardA],
    });
    const txn = txnFrom(F, 3000);
    const error = await (
      TransactionService as unknown as {
        signTransactionWithRecovery: (...args: unknown[]) => Promise<unknown>;
      }
    )
      .signTransactionWithRecovery(
        { txn, txnBytes: algosdk.encodeUnsignedTransaction(txn) },
        { address: F },
        '1234',
        2,
        undefined,
        NetworkId.VOI_MAINNET,
        undefined,
        OPT_IN
      )
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(FalconSelfCheckError);
    expect((error as Error).message).not.toMatch(/Attempt/);
    expect(mockGetPrivateKey).toHaveBeenCalledTimes(1);
    expect(reads.every(allZero)).toBe(true);
  });

  it('a low fee is not retried either', async () => {
    const txn = txnFrom(F, 1000);
    const error = await (
      TransactionService as unknown as {
        signTransactionWithRecovery: (...args: unknown[]) => Promise<unknown>;
      }
    )
      .signTransactionWithRecovery(
        { txn, txnBytes: algosdk.encodeUnsignedTransaction(txn) },
        { address: F },
        '1234',
        2,
        undefined,
        NetworkId.VOI_MAINNET,
        undefined,
        OPT_IN
      )
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(FalconFeeTooLowError);
    expect(mockGetPrivateKey).not.toHaveBeenCalled();
    expect(mockGetSuggestedParams).toHaveBeenCalledTimes(1);
  });

  const recover = (txn: algosdk.Transaction, networkId: NetworkId) =>
    (
      TransactionService as unknown as {
        signTransactionWithRecovery: (...args: unknown[]) => Promise<unknown>;
      }
    )
      .signTransactionWithRecovery(
        { txn, txnBytes: algosdk.encodeUnsignedTransaction(txn) },
        { address: F },
        '1234',
        2,
        undefined,
        networkId,
        undefined,
        OPT_IN
      )
      .catch((e: unknown) => e);

  it('a failed fee lookup is not retried or relabelled', async () => {
    mockGetSuggestedParams.mockRejectedValue(new Error('node down'));
    const error = await recover(txnFrom(F, 3000), NetworkId.VOI_MAINNET);
    expect(error).toBeInstanceOf(FalconSigningCheckError);
    expect((error as Error).message).toBe(
      "Couldn't check the network fee. Try again."
    );
    expect(mockGetSuggestedParams).toHaveBeenCalledTimes(1);
    expect(mockGetPrivateKey).not.toHaveBeenCalled();
  });

  it('a transaction for another network is not retried or relabelled', async () => {
    const error = await recover(txnFrom(F, 3000), NetworkId.ALGORAND_MAINNET);
    expect(error).toBeInstanceOf(FalconSigningCheckError);
    expect((error as Error).message).not.toMatch(/Attempt/);
    expect(mockGetPrivateKey).not.toHaveBeenCalled();
  });

  it('a signing account gone from the wallet is not retried or relabelled', async () => {
    // The route resolved to the record; the signer's re-read finds it gone.
    const route = jest
      .spyOn(SecureKeyManager, 'resolveSigningRoute')
      .mockResolvedValue({
        kind: 'falcon',
        signingAccountId: falconRecord().id,
        signingAddress: F,
      });
    mockGetCurrentWallet.mockResolvedValue({ accounts: [] });
    const error = await recover(txnFrom(F, 3000), NetworkId.VOI_MAINNET);
    route.mockRestore();
    expect(error).toBeInstanceOf(FalconSigningCheckError);
    expect((error as Error).message).toBe(
      'The post-quantum signing account is no longer here'
    );
    expect(mockGetPrivateKey).not.toHaveBeenCalled();
  });
});

// This version never rekeys a post-quantum record: once F is rekeyed on chain
// its route reads unavailable, so the app could never sign for F again, undo
// included. The signer refuses F's own rekey whatever the caller or the UI.
describe('a post-quantum record never signs its own rekey', () => {
  const T = v1.ed25519Address; // a standard account the rekey would target
  const standardT = { ...standardA, id: 'std-t', address: T };

  function rekeyTxnFrom(
    sender: string,
    rekeyTo: string,
    fee = 3000
  ): algosdk.Transaction {
    return algosdk.makePaymentTxnWithSuggestedParamsFromObject({
      sender,
      receiver: sender,
      amount: 0,
      rekeyTo,
      suggestedParams: {
        flatFee: true,
        fee,
        minFee: 1000,
        firstValid: 1000,
        lastValid: 2000,
        genesisID: 'voimain-v1.0',
        genesisHash: new Uint8Array(Buffer.from(VOI_GH, 'base64')),
      },
    });
  }

  beforeEach(() => {
    mockGetCurrentWallet.mockResolvedValue({
      accounts: [falconRecord(), standardA, standardT],
    });
    // The real network's parameters, so a rekey that isn't refused would
    // build, sign and submit.
    mockGetSuggestedParams.mockResolvedValue({
      flatFee: false,
      fee: 0n,
      minFee: 1000n,
      firstValid: 1000n,
      lastValid: 2000n,
      genesisID: 'voimain-v1.0',
      genesisHash: new Uint8Array(Buffer.from(VOI_GH, 'base64')),
    });
  });

  it.each([
    ['to another account', () => T],
    ['back to itself', () => F],
  ])(
    "F's rekey %s, opted in: refused with the rekey copy before the fee lookup and any key read",
    async (_label, target) => {
      const error = await sign(rekeyTxnFrom(F, target()), F, OPT_IN).catch(
        (e: unknown) => e
      );
      expect(error).toBeInstanceOf(PostQuantumUnsupportedError);
      expect((error as Error).message).toBe(POST_QUANTUM_REKEY_COPY);
      expect(mockGetPrivateKey).not.toHaveBeenCalled();
      expect(mockGetSuggestedParams).not.toHaveBeenCalled();
    }
  );

  it("F's ordinary payment still signs", async () => {
    const stxn = algosdk.decodeSignedTransaction(
      await sign(txnFrom(F, 3000), F, OPT_IN)
    );
    expect(stxn.pqsig).toBeDefined();
    expect(stxn.txn.rekeyTo).toBeUndefined();
  });

  it('an account rekeyed to F still signs its own rekey through F (unchanged)', async () => {
    const stxn = algosdk.decodeSignedTransaction(
      await sign(rekeyTxnFrom(A, A), A, OPT_IN)
    );
    expect(stxn.txn.sender.toString()).toBe(A);
    expect(stxn.txn.rekeyTo?.toString()).toBe(A);
    expect(stxn.sgnr?.toString()).toBe(F);
    expect(stxn.pqsig!.slt).toBe(5);
    expect(mockGetPrivateKey).toHaveBeenCalledWith('pq-1', '1234');
  });

  it("the service's rekey for F, opted in as the unified signer does: refused, no key read, nothing submitted, not retried", async () => {
    const signer = jest.spyOn(SecureKeyManager, 'signTransaction');
    try {
      const error = await TransactionService.sendRekeyTransaction(
        {
          fromAddress: F,
          rekeyToAddress: T,
          networkId: NetworkId.VOI_MAINNET,
        },
        { address: F },
        '1234',
        undefined,
        { allowPostQuantum: true }
      ).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toContain(POST_QUANTUM_REKEY_COPY);
      expect((error as Error).message).not.toMatch(/Attempt/);
      expect(signer).toHaveBeenCalledTimes(1);
      expect(mockGetPrivateKey).not.toHaveBeenCalled();
      expect(mockSubmit).not.toHaveBeenCalled();
    } finally {
      signer.mockRestore();
    }
  });

  it("the service's reverse rekey for F, opted in: refused, no key read, nothing submitted, not retried", async () => {
    const signer = jest.spyOn(SecureKeyManager, 'signTransaction');
    try {
      const error = await TransactionService.sendRekeyReverseTransaction(
        { fromAddress: F, networkId: NetworkId.VOI_MAINNET },
        { address: F },
        '1234',
        undefined,
        { allowPostQuantum: true }
      ).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).not.toMatch(/Attempt/);
      // The builder refuses first (F holds no ed25519 key to take authority
      // back); the signer's refusal above is the backstop if it ever doesn't.
      expect(signer).not.toHaveBeenCalled();
      expect(mockGetPrivateKey).not.toHaveBeenCalled();
      expect(mockSubmit).not.toHaveBeenCalled();
    } finally {
      signer.mockRestore();
    }
  });

  it('an account rekeyed to F still undoes its rekey through the service (unchanged)', async () => {
    // The balance refresh it schedules isn't under test.
    jest
      .spyOn(
        TransactionService as unknown as {
          notifyTransactionSuccess: () => void;
        },
        'notifyTransactionSuccess'
      )
      .mockImplementation(() => {});
    const result = await TransactionService.sendRekeyReverseTransaction(
      { fromAddress: A, networkId: NetworkId.VOI_MAINNET },
      { address: A },
      '1234',
      undefined,
      { allowPostQuantum: true }
    );
    expect(result).toEqual({ txId: 'TXID', confirmed: true });
    expect(mockSubmit).toHaveBeenCalledTimes(1);
    const stxn = algosdk.decodeSignedTransaction(mockSubmit.mock.calls[0][0]);
    expect(stxn.txn.sender.toString()).toBe(A);
    expect(stxn.txn.rekeyTo?.toString()).toBe(A);
    expect(stxn.sgnr?.toString()).toBe(F);
    expect(reads.every(allZero)).toBe(true);
  });

  afterEach(() => jest.restoreAllMocks());
});
