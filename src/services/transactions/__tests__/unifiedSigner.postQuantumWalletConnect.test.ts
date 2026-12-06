/**
 * WalletConnect batches signed with post-quantum (Falcon) keys. The signer
 * recomputes the fee plan from the dApp's own bytes, the sign-time routes and
 * a fresh fee quote, and signs only when the reviewed bytes equal that plan
 * byte for byte; every refusal comes before any key is read. ed25519-only
 * requests stay byte-identical and fetch no quote.
 *
 * Real Falcon: the jest mock of the native module runs falcon-wasm. Every
 * entropy and address here is a public test vector (never fund them).
 */
import { chainIdFor, NETWORK_CONFIGURATIONS } from '@/services/network/config';
import algosdk from 'algosdk';

const mockGetCurrentWallet = jest.fn();
const mockGetPrivateKey = jest.fn();
const mockGetAccountRekeyInfo = jest.fn();
const mockGetSuggestedParams = jest.fn();
const mockLiveApproved = jest.fn<string[], [string, string]>();
const mockFalconReady = { value: true };

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: {
    getCurrentWallet: () => mockGetCurrentWallet(),
    getAllAccounts: async () => (await mockGetCurrentWallet()).accounts,
  },
}));
jest.mock('@/services/secure/AccountSecureStorage', () => ({
  AccountSecureStorage: {
    getPrivateKey: (...args: unknown[]) => mockGetPrivateKey(...args),
    probeSecretPresenceStrict: async () => false,
    clearPrivateKeyCache: () => {},
  },
}));
jest.mock('@/services/network', () => {
  const svc = (networkId?: string) => ({
    getAccountRekeyInfo: (...args: unknown[]) =>
      mockGetAccountRekeyInfo(...args),
    getSuggestedParams: () => mockGetSuggestedParams(networkId),
    getCurrentNetworkId: () => networkId ?? 'voi-mainnet',
  });
  return {
    __esModule: true,
    NetworkService: { getInstance: svc },
    networkService: svc(),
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
  whenFalconReady: async () => mockFalconReady.value,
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
  TransactionTracker: {
    validateNewTransaction: async () => [],
    recordTransaction: async () => {},
  },
}));
jest.mock('@/services/walletconnect', () => ({
  WalletConnectService: {
    getInstance: () => ({
      getApprovedAccountsForChain: (topic: string, chain: string) =>
        mockLiveApproved(topic, chain),
    }),
  },
}));
jest.mock('@/services/supabase', () => ({ getSupabaseClient: () => null }));

import { UnifiedTransactionSigner } from '../unifiedSigner';
import { planPostQuantumFees, type FeePlanSlot } from '../pqGroupFees';
import { SecureKeyManager } from '@/services/secure/keyManager';
import {
  FalconFeeTooLowError,
  POST_QUANTUM_FEE_ALERT_TITLE,
  POST_QUANTUM_SIGNER_CHANGED_COPY,
  PostQuantumDappFeeError,
  PostQuantumFeeChangedError,
  PostQuantumSignerChangedError,
  PostQuantumUnsupportedError,
  postQuantumFeeAlert,
} from '@/services/secure/falcon/postQuantum';
import { runFalconSelfTest } from '@/services/secure/falcon/selfTest';
import { AccountType } from '@/types/wallet';
import type { AccountMetadata } from '@/types/wallet';
import { NetworkId } from '@/types/network';
import type { WalletTransaction } from '@/services/walletconnect/types';
import {
  entropyOf,
  kat,
} from '@/services/secure/falcon/__tests__/falconFixtures';

const VOI = NETWORK_CONFIGURATIONS[NetworkId.VOI_MAINNET];
const VOI_GH = new Uint8Array(Buffer.from(VOI.genesisHash, 'base64'));
const CHAIN = chainIdFor(VOI);

const v2 = kat.vectors[1];
const F = v2.falconAddress;
const entropy = entropyOf(v2);
const e1 = algosdk.generateAccount();
const e2 = algosdk.generateAccount();
const E1 = e1.addr.toString();
const E2 = e2.addr.toString();
const X = algosdk.encodeAddress(new Uint8Array(32).fill(77));

const base = { publicKey: '', isHidden: false, createdAt: '', lastUsed: '' };
const accounts = [
  {
    ...base,
    id: 'pq-1',
    address: F,
    type: AccountType.FALCON,
    scheme: 'f1',
    salt: v2.salt,
  },
  { ...base, id: 'e1', address: E1, type: AccountType.STANDARD },
  { ...base, id: 'e2', address: E2, type: AccountType.STANDARD },
] as unknown as AccountMetadata[];

const suggested = (minFee: bigint) => ({
  flatFee: false,
  fee: 0n,
  minFee,
  firstValid: 1n,
  lastValid: 1001n,
  genesisID: VOI.genesisId,
  genesisHash: VOI_GH,
});

function pay(sender: string, fee: number, amount = 1) {
  return algosdk.makePaymentTxnWithSuggestedParamsFromObject({
    sender,
    receiver: sender,
    amount,
    suggestedParams: {
      flatFee: true,
      fee,
      minFee: 1000,
      firstValid: 1000,
      lastValid: 2000,
      genesisID: VOI.genesisId,
      genesisHash: VOI_GH,
    },
  });
}
const b64 = (t: algosdk.Transaction) =>
  Buffer.from(algosdk.encodeUnsignedTransaction(t)).toString('base64');

const binding = (...senders: string[]) => ({
  topic: 'topic-1',
  chainId: CHAIN,
  networkId: NetworkId.VOI_MAINNET,
  approvedAccounts: senders.map((s) => `${CHAIN}:${s}`),
});

function request(p: {
  transactions: WalletTransaction[];
  dappTransactions?: WalletTransaction[];
  signers: string[];
  /** The senders the review showed as signing with a Falcon key. */
  pq?: string[];
  approved?: string[];
  bound?: boolean;
}) {
  return {
    type: 'walletconnect_batch' as const,
    account: { address: p.signers[0], type: AccountType.STANDARD } as never,
    pin: '1234',
    networkId: NetworkId.VOI_MAINNET,
    walletConnectParams: {
      transactions: p.transactions,
      ...(p.dappTransactions ? { dappTransactions: p.dappTransactions } : {}),
      reviewedSigners: p.signers,
      ...(p.pq ? { reviewedPostQuantumSigners: p.pq } : {}),
      sessionBinding:
        p.bound === false ? null : binding(...(p.approved ?? p.signers)),
    },
  };
}

/** The review screen's plan for a request at minFee 1000. */
function reviewed(entries: WalletTransaction[], slots: FeePlanSlot[]) {
  const plan = planPostQuantumFees({
    transactions: entries,
    slots,
    quote: { minFee: 1000n, perByte: 0n },
  });
  if (plan.kind !== 'adjusted') throw new Error(`plan is ${plan.kind}`);
  return plan.transactions;
}

const SF: FeePlanSlot = { signs: true, falcon: true };
const SE: FeePlanSlot = { signs: true, falcon: false };

const signedTxnOf = (value: string | null) =>
  algosdk.decodeSignedTransaction(Buffer.from(value!, 'base64'));
const noKeyRead = () => expect(mockGetPrivateKey).not.toHaveBeenCalled();

beforeAll(async () => {
  await expect(runFalconSelfTest()).resolves.toMatchObject({ ok: true });
});

beforeEach(() => {
  mockFalconReady.value = true;
  mockGetCurrentWallet.mockReset();
  mockGetCurrentWallet.mockResolvedValue({ accounts });
  mockGetPrivateKey.mockReset();
  mockGetPrivateKey.mockImplementation(async (id: string) =>
    id === 'pq-1'
      ? entropy.slice()
      : id === 'e1'
        ? e1.sk.slice()
        : e2.sk.slice()
  );
  mockGetAccountRekeyInfo.mockReset();
  mockGetAccountRekeyInfo.mockResolvedValue({ isRekeyed: false });
  mockGetSuggestedParams.mockReset();
  mockGetSuggestedParams.mockResolvedValue(suggested(1000n));
  mockLiveApproved.mockReset();
  mockLiveApproved.mockImplementation(() =>
    [F, E1, E2, X].map((s) => `${CHAIN}:${s}`)
  );
});

afterEach(() => jest.restoreAllMocks());

const signer = new UnifiedTransactionSigner();

describe('post-quantum WalletConnect batches', () => {
  it('ed25519 bound group is byte-identical', async () => {
    const group = algosdk.assignGroupID([pay(E1, 1000), pay(E2, 1000)]);
    const entries = group.map((t) => ({ txn: b64(t) }));
    const req = request({ transactions: entries, signers: [E1, E2] });

    await signer.planBatch(req);
    expect(mockGetSuggestedParams).not.toHaveBeenCalled();

    const result = await signer.signTransaction(req);
    expect(result.success).toBe(true);
    const signed = result.signedTransactions as string[];
    signed.forEach((value, i) => {
      expect(
        Buffer.from(
          algosdk.encodeUnsignedTransaction(signedTxnOf(value).txn)
        ).toString('base64')
      ).toBe(entries[i].txn);
    });
    expect(mockGetSuggestedParams).not.toHaveBeenCalled();
  });

  it('falcon single adjusted → pqsig, fee 3000n', async () => {
    const dapp = [{ txn: b64(pay(F, 1000)) }];
    const result = await signer.signTransaction(
      request({
        transactions: reviewed(dapp, [SF]),
        dappTransactions: dapp,
        signers: [F],
        pq: [F],
      })
    );
    expect(result.error).toBeUndefined();
    const stxn = signedTxnOf((result.signedTransactions as string[])[0]);
    expect(stxn.pqsig).toBeDefined();
    expect(stxn.txn.fee).toBe(3000n);
  });

  it('a dApp fee already at 3000 is adjusted to 5000 and signed', async () => {
    const dapp = [{ txn: b64(pay(F, 3000)) }];
    const result = await signer.signTransaction(
      request({
        transactions: reviewed(dapp, [SF]),
        dappTransactions: dapp,
        signers: [F],
        pq: [F],
      })
    );
    expect(result.error).toBeUndefined();
    const stxn = signedTxnOf((result.signedTransactions as string[])[0]);
    expect(stxn.pqsig).toBeDefined();
    expect(stxn.txn.fee).toBe(5000n);
  });

  it('a dApp fee of 3000 sent as it is → PostQuantumFeeChangedError, no key read', async () => {
    const result = await signer.signTransaction(
      request({
        transactions: [{ txn: b64(pay(F, 3000)) }],
        signers: [F],
        pq: [F],
      })
    );
    expect(result.error).toBeInstanceOf(PostQuantumFeeChangedError);
    noKeyRead();
  });

  it('F+E adjusted group → both signed, same new grp', async () => {
    const group = algosdk.assignGroupID([pay(F, 1000), pay(E1, 1000)]);
    const dapp = group.map((t) => ({ txn: b64(t) }));
    const result = await signer.signTransaction(
      request({
        transactions: reviewed(dapp, [SF, SE]),
        dappTransactions: dapp,
        signers: [F, E1],
        pq: [F],
      })
    );
    expect(result.error).toBeUndefined();
    const [f, e] = (result.signedTransactions as string[]).map(signedTxnOf);
    expect(f.pqsig).toBeDefined();
    expect(e.sig).toBeDefined();
    expect(f.txn.fee).toBe(3000n);
    expect(e.txn.fee).toBe(1000n);
    expect(Buffer.from(f.txn.group!).equals(Buffer.from(e.txn.group!))).toBe(
      true
    );
    expect(Buffer.from(f.txn.group!).equals(Buffer.from(group[0].group!))).toBe(
      false
    );
  });

  it('reviewed fee 4000 ≠ plan → PostQuantumFeeChangedError, no getPrivateKey', async () => {
    const dapp = [{ txn: b64(pay(F, 1000)) }];
    const result = await signer.signTransaction(
      request({
        transactions: [{ txn: b64(pay(F, 4000)) }],
        dappTransactions: dapp,
        signers: [F],
        pq: [F],
      })
    );
    expect(result.error).toBeInstanceOf(PostQuantumFeeChangedError);
    noKeyRead();
  });

  it('minFee 1000 at review, 2000 at sign → PostQuantumFeeChangedError, no key read', async () => {
    const dapp = [{ txn: b64(pay(F, 1000)) }];
    mockGetSuggestedParams.mockResolvedValue(suggested(2000n));
    const result = await signer.signTransaction(
      request({
        transactions: reviewed(dapp, [SF]),
        dappTransactions: dapp,
        signers: [F],
        pq: [F],
      })
    );
    expect(result.error).toBeInstanceOf(PostQuantumFeeChangedError);
    noKeyRead();
  });

  it('reviewed amount changed → PostQuantumFeeChangedError', async () => {
    const dapp = [{ txn: b64(pay(F, 1000)) }];
    const result = await signer.signTransaction(
      request({
        transactions: [{ txn: b64(pay(F, 3000, 2)) }],
        dappTransactions: dapp,
        signers: [F],
        pq: [F],
      })
    );
    expect(result.error).toBeInstanceOf(PostQuantumFeeChangedError);
    noKeyRead();
  });

  it('declined slot + falcon 1000 → PostQuantumDappFeeError, no key read', async () => {
    const group = algosdk.assignGroupID([pay(F, 1000), pay(X, 1000)]);
    const dapp = group.map((t) => ({ txn: b64(t) }));
    const result = await signer.signTransaction(
      request({ transactions: dapp, signers: [F], pq: [F], approved: [F, X] })
    );
    expect(result.error).toBeInstanceOf(PostQuantumDappFeeError);
    expect((result.error as PostQuantumDappFeeError).reason).toBe(
      'other-signer'
    );
    noKeyRead();
  });

  it('declined slot + falcon 3000 → falcon signed, null slot, grp unchanged', async () => {
    const group = algosdk.assignGroupID([pay(F, 3000), pay(X, 1000)]);
    const dapp = group.map((t) => ({ txn: b64(t) }));
    const result = await signer.signTransaction(
      request({ transactions: dapp, signers: [F], pq: [F], approved: [F, X] })
    );
    expect(result.error).toBeUndefined();
    const [f, x] = result.signedTransactions as (string | null)[];
    expect(x).toBeNull();
    const stxn = signedTxnOf(f);
    expect(stxn.pqsig).toBeDefined();
    expect(
      Buffer.from(algosdk.encodeUnsignedTransaction(stxn.txn)).toString(
        'base64'
      )
    ).toBe(dapp[0].txn);
  });

  it('Falcon unavailable → slot null, declined', async () => {
    mockFalconReady.value = false;
    const dapp = [{ txn: b64(pay(F, 1000)) }, { txn: b64(pay(E1, 1000)) }];
    const result = await signer.signTransaction(
      request({ transactions: dapp, signers: [F, E1] })
    );
    expect(result.error).toBeUndefined();
    const [f, e] = result.signedTransactions as (string | null)[];
    expect(f).toBeNull();
    expect(signedTxnOf(e).sig).toBeDefined();
    expect(mockGetPrivateKey).not.toHaveBeenCalledWith(
      'pq-1',
      expect.anything()
    );
  });

  it('no opt-in for an ed25519 entry, bound or not', async () => {
    const spy = jest.spyOn(SecureKeyManager, 'signTransaction');
    await signer.signTransaction(
      request({ transactions: [{ txn: b64(pay(E1, 1000)) }], signers: [E1] })
    );
    await signer.signTransaction(
      request({
        transactions: [{ txn: b64(pay(E1, 1000)) }],
        signers: [E1],
        bound: false,
      })
    );
    expect(spy).toHaveBeenCalledTimes(2);
    expect(spy.mock.calls[0][5]).toBeUndefined();
    expect(spy.mock.calls[1][5]).toBeUndefined();
  });

  it('in-app batch with falcon still refuses whole', async () => {
    const spy = jest.spyOn(SecureKeyManager, 'signTransaction');
    const result = await signer.signTransaction(
      request({
        transactions: [{ txn: b64(pay(E1, 1000)) }, { txn: b64(pay(F, 3000)) }],
        signers: [E1, F],
        bound: false,
      })
    );
    expect(result.error).toBeInstanceOf(PostQuantumUnsupportedError);
    expect(spy).not.toHaveBeenCalled();
    noKeyRead();
  });

  it('falcon entries sign one at a time on the parallel path; ed25519 entries do not wait', async () => {
    let active = 0;
    let most = 0;
    const order: string[] = [];
    jest
      .spyOn(SecureKeyManager, 'signTransaction')
      .mockImplementation(async (_txn, sender: string) => {
        order.push(`start:${sender === F ? 'F' : 'E'}`);
        if (sender === F) {
          active += 1;
          most = Math.max(most, active);
          await new Promise((resolve) => setTimeout(resolve, 5));
          active -= 1;
        }
        return new Uint8Array([1]);
      });
    const dapp = [
      { txn: b64(pay(F, 3000)) },
      { txn: b64(pay(F, 3000, 2)) },
      { txn: b64(pay(E1, 1000)) },
    ];
    const result = await signer.signTransaction(
      request({
        transactions: reviewed(dapp, [SF, SF, SE]),
        dappTransactions: dapp,
        signers: [F, E1],
        pq: [F],
      })
    );
    expect(result.error).toBeUndefined();
    expect(most).toBe(1);
    // The ed25519 entry started before the second Falcon entry.
    expect(order.indexOf('start:E')).toBeLessThan(order.lastIndexOf('start:F'));
    expect(order.filter((o) => o === 'start:F')).toHaveLength(2);
  });

  it('a queued falcon entry does not start after an earlier falcon entry failed', async () => {
    const calls: string[] = [];
    jest
      .spyOn(SecureKeyManager, 'signTransaction')
      .mockImplementation(async (txn: algosdk.Transaction) => {
        calls.push(txn.payment!.amount.toString());
        throw new Error('signing failed');
      });
    const dapp = [{ txn: b64(pay(F, 3000, 1)) }, { txn: b64(pay(F, 3000, 2)) }];
    const result = await signer.signTransaction(
      request({
        transactions: reviewed(dapp, [SF, SF]),
        dappTransactions: dapp,
        signers: [F],
        pq: [F],
      })
    );
    expect(result.success).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(calls).toEqual(['1']);
  });

  it('FalconFeeTooLowError keeps its class through sanitizeBLEError', async () => {
    // The plan reads minFee 1000 (the fee 1000 becomes 3000); the signer's
    // own floor then reads 2000 (6000).
    mockGetSuggestedParams
      .mockResolvedValueOnce(suggested(1000n))
      .mockResolvedValue(suggested(2000n));
    const dapp = [{ txn: b64(pay(F, 1000)) }];
    const result = await signer.signTransaction(
      request({
        transactions: reviewed(dapp, [SF]),
        dappTransactions: dapp,
        signers: [F],
        pq: [F],
      })
    );
    expect(result.error).toBeInstanceOf(FalconFeeTooLowError);
    noKeyRead();
  });
  describe('the signer set the review showed', () => {
    it('reviewed as ed25519, Falcon at sign time → PostQuantumSignerChangedError, no quote, no key read', async () => {
      const spy = jest.spyOn(SecureKeyManager, 'signTransaction');
      const result = await signer.signTransaction(
        request({ transactions: [{ txn: b64(pay(F, 3000)) }], signers: [F] })
      );
      expect(result.error).toBeInstanceOf(PostQuantumSignerChangedError);
      expect(result.error?.message).toBe(POST_QUANTUM_SIGNER_CHANGED_COPY);
      expect(mockGetSuggestedParams).not.toHaveBeenCalled();
      expect(spy).not.toHaveBeenCalled();
      noKeyRead();
    });

    it('reviewed as Falcon, unavailable at sign time → PostQuantumSignerChangedError, no key read', async () => {
      mockFalconReady.value = false;
      const spy = jest.spyOn(SecureKeyManager, 'signTransaction');
      const dapp = [{ txn: b64(pay(F, 1000)) }, { txn: b64(pay(E1, 1000)) }];
      const result = await signer.signTransaction(
        request({
          transactions: [...reviewed(dapp.slice(0, 1), [SF]), dapp[1]],
          dappTransactions: dapp,
          signers: [F, E1],
          pq: [F],
        })
      );
      expect(result.error).toBeInstanceOf(PostQuantumSignerChangedError);
      expect(spy).not.toHaveBeenCalled();
      noKeyRead();
    });

    it('mixed Falcon and ed25519 → the opt-in goes to the Falcon entry only', async () => {
      const spy = jest.spyOn(SecureKeyManager, 'signTransaction');
      const dapp = [{ txn: b64(pay(F, 3000)) }, { txn: b64(pay(E1, 1000)) }];
      const result = await signer.signTransaction(
        request({
          transactions: reviewed(dapp, [SF, SE]),
          dappTransactions: dapp,
          signers: [F, E1],
          pq: [F],
        })
      );
      expect(result.error).toBeUndefined();
      expect(spy).toHaveBeenCalledTimes(2);
      const bySender = new Map(spy.mock.calls.map((c) => [c[1], c[5]]));
      expect(bySender.get(F)).toEqual({ allowPostQuantum: true });
      expect(bySender.has(E1)).toBe(true);
      expect(bySender.get(E1)).toBeUndefined();
    });

    it("a pre-signed entry from the Falcon account isn't a Falcon signer: no reviewed Falcon set signs the ed25519 entry and passes the blob through", async () => {
      // Sender F, authorized by another key (sgnr), so it verifies.
      const blob = Buffer.from(pay(F, 1000, 5).signTxn(e2.sk)).toString(
        'base64'
      );
      const entries = [{ txn: blob }, { txn: b64(pay(E1, 1000)) }];
      const result = await signer.signTransaction(
        request({ transactions: entries, signers: [E1], approved: [F, E1] })
      );
      expect(result.error).toBeUndefined();
      const [passed, e] = result.signedTransactions as string[];
      expect(passed).toBe(blob);
      expect(signedTxnOf(e).sig).toBeDefined();
      expect(mockGetSuggestedParams).not.toHaveBeenCalled();
    });

    it('PostQuantumSignerChangedError keeps its class through sanitizeBLEError', async () => {
      jest
        .spyOn(SecureKeyManager, 'signTransaction')
        .mockRejectedValue(new PostQuantumSignerChangedError());
      const result = await signer.signTransaction(
        request({ transactions: [{ txn: b64(pay(E1, 1000)) }], signers: [E1] })
      );
      expect(result.error).toBeInstanceOf(PostQuantumSignerChangedError);
    });

    it('postQuantumFeeAlert maps PostQuantumSignerChangedError to its copy', () => {
      expect(postQuantumFeeAlert(new PostQuantumSignerChangedError())).toEqual({
        title: POST_QUANTUM_FEE_ALERT_TITLE,
        message: POST_QUANTUM_SIGNER_CHANGED_COPY,
      });
      expect(POST_QUANTUM_SIGNER_CHANGED_COPY).toBe(
        'How this account signs changed after you reviewed this request, so nothing was signed. Try again in the dApp.'
      );
    });
  });

  it('a failed fee quote says to try again in the dApp', async () => {
    mockGetSuggestedParams.mockRejectedValue(new Error('offline'));
    const result = await signer.signTransaction(
      request({
        transactions: [{ txn: b64(pay(F, 3000)) }],
        signers: [F],
        pq: [F],
      })
    );
    expect(result.error?.message).toBe(
      "Couldn't check the network fee. Try again in the dApp."
    );
    noKeyRead();
  });
});
