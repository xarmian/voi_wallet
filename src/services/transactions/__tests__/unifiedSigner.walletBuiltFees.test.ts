/**
 * In-app groups the wallet built with its own fees, signed with post-quantum
 * (Falcon) keys. The flag counts only for bytes registered in memory by the
 * builder, once, and never with a dApp session; the reviewed-signer check
 * stays; the dApp fee plan is skipped, and each Falcon slot must already pay
 * the Falcon floor, checked before any key is read.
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
import { SecureKeyManager } from '@/services/secure/keyManager';
import {
  FalconFeeTooLowError,
  PostQuantumSignerChangedError,
  PostQuantumUnsupportedError,
  WALLET_BUILT_GROUP_EXPIRED_COPY,
  WalletBuiltGroupExpiredError,
} from '@/services/secure/falcon/postQuantum';
import { runFalconSelfTest } from '@/services/secure/falcon/selfTest';
import {
  WALLET_BUILT_GROUP_TTL_MS,
  clearWalletBuiltGroups,
  registerWalletBuiltGroup,
} from '../walletBuiltGroups';
import { AccountType } from '@/types/wallet';
import type { AccountMetadata } from '@/types/wallet';
import { NetworkId } from '@/types/network';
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
const E1 = e1.addr.toString();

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

function request(p: {
  transactions: string[];
  signers: string[];
  pq?: string[];
  walletBuiltFees?: boolean;
  bound?: boolean;
}) {
  return {
    type: 'batch_transaction' as const,
    account: { address: p.signers[0], type: AccountType.STANDARD } as never,
    pin: '1234',
    networkId: NetworkId.VOI_MAINNET,
    walletConnectParams: {
      transactions: p.transactions.map((txn) => ({ txn })),
      reviewedSigners: p.signers,
      ...(p.pq ? { reviewedPostQuantumSigners: p.pq } : {}),
      ...(p.walletBuiltFees ? { walletBuiltFees: true as const } : {}),
      sessionBinding: p.bound
        ? {
            topic: 'topic-1',
            chainId: CHAIN,
            networkId: NetworkId.VOI_MAINNET,
            approvedAccounts: p.signers.map((s) => `${CHAIN}:${s}`),
          }
        : null,
    },
  };
}

const signedTxnOf = (value: string | null) =>
  algosdk.decodeSignedTransaction(Buffer.from(value!, 'base64'));
const noKeyRead = () => expect(mockGetPrivateKey).not.toHaveBeenCalled();

/** A Falcon payment and an ed25519 payment in one group, at `falconFee`. */
function falconGroup(falconFee = 3000) {
  return algosdk
    .assignGroupID([pay(F, falconFee), pay(E1, 1000)])
    .map((t) => b64(t));
}

beforeAll(async () => {
  await expect(runFalconSelfTest()).resolves.toMatchObject({ ok: true });
});

beforeEach(() => {
  clearWalletBuiltGroups();
  mockFalconReady.value = true;
  mockGetCurrentWallet.mockReset();
  mockGetCurrentWallet.mockResolvedValue({ accounts });
  mockGetPrivateKey.mockReset();
  mockGetPrivateKey.mockImplementation(async (id: string) =>
    id === 'pq-1' ? entropy.slice() : e1.sk.slice()
  );
  mockGetAccountRekeyInfo.mockReset();
  mockGetAccountRekeyInfo.mockResolvedValue({ isRekeyed: false });
  mockGetSuggestedParams.mockReset();
  mockGetSuggestedParams.mockResolvedValue(suggested(1000n));
  mockLiveApproved.mockReset();
  mockLiveApproved.mockImplementation(() =>
    [F, E1].map((s) => `${CHAIN}:${s}`)
  );
});

afterEach(() => jest.restoreAllMocks());

const signer = new UnifiedTransactionSigner();

describe('wallet-built fees', () => {
  it('registered bytes sign with Falcon at their own fee, with no dApp fee plan', async () => {
    const txns = falconGroup(3000);
    registerWalletBuiltGroup(txns, NetworkId.VOI_MAINNET);
    const spy = jest.spyOn(SecureKeyManager, 'signTransaction');
    const result = await signer.signTransaction(
      request({
        transactions: txns,
        signers: [F, E1],
        pq: [F],
        walletBuiltFees: true,
      })
    );
    expect(result.error).toBeUndefined();
    const signed = result.signedTransactions as string[];
    const falcon = signedTxnOf(signed[0]);
    expect(falcon.pqsig).toBeDefined();
    // Unchanged: the dApp plan would have added the surcharge on top.
    expect(falcon.txn.fee).toBe(3000n);
    signed.forEach((value, i) =>
      expect(
        Buffer.from(
          algosdk.encodeUnsignedTransaction(signedTxnOf(value).txn)
        ).toString('base64')
      ).toBe(txns[i])
    );
    const falconCall = spy.mock.calls.find((c) => c[1] === F)!;
    expect(falconCall[5]).toEqual({ allowPostQuantum: true });
    const edCall = spy.mock.calls.find((c) => c[1] === E1)!;
    expect(edCall[5]).toBeUndefined();
  });

  it('the same params with unregistered bytes are refused as today', async () => {
    const txns = falconGroup(3000);
    const result = await signer.signTransaction(
      request({
        transactions: txns,
        signers: [F, E1],
        pq: [F],
        walletBuiltFees: true,
      })
    );
    expect(result.error).toBeInstanceOf(PostQuantumUnsupportedError);
    noKeyRead();
  });

  it('altered bytes are refused', async () => {
    registerWalletBuiltGroup(falconGroup(3000), NetworkId.VOI_MAINNET);
    const altered = falconGroup(4000);
    const result = await signer.signTransaction(
      request({
        transactions: altered,
        signers: [F, E1],
        pq: [F],
        walletBuiltFees: true,
      })
    );
    expect(result.error).toBeInstanceOf(PostQuantumUnsupportedError);
    noKeyRead();
  });

  it('registered bytes without the flag are refused as today', async () => {
    const txns = falconGroup(3000);
    registerWalletBuiltGroup(txns, NetworkId.VOI_MAINNET);
    const result = await signer.signTransaction(
      request({ transactions: txns, signers: [F, E1], pq: [F] })
    );
    expect(result.error).toBeInstanceOf(PostQuantumUnsupportedError);
    noKeyRead();
  });

  it('a WalletConnect-bound request with the flag is refused', async () => {
    const txns = falconGroup(3000);
    registerWalletBuiltGroup(txns, NetworkId.VOI_MAINNET);
    const result = await signer.signTransaction(
      request({
        transactions: txns,
        signers: [F, E1],
        pq: [F],
        walletBuiltFees: true,
        bound: true,
      })
    );
    expect(result.success).toBe(false);
    expect(result.error?.message).toMatch(/wallet-built/i);
    noKeyRead();
  });

  it('the registration is single use', async () => {
    const txns = falconGroup(3000);
    registerWalletBuiltGroup(txns, NetworkId.VOI_MAINNET);
    const req = request({
      transactions: txns,
      signers: [F, E1],
      pq: [F],
      walletBuiltFees: true,
    });
    expect((await signer.signTransaction(req)).error).toBeUndefined();
    mockGetPrivateKey.mockClear();
    const again = await signer.signTransaction(req);
    expect(again.error).toBeInstanceOf(WalletBuiltGroupExpiredError);
    noKeyRead();
  });

  it('a second planBatch on the same registered bytes says the review expired', async () => {
    const txns = falconGroup(3000);
    registerWalletBuiltGroup(txns, NetworkId.VOI_MAINNET);
    const req = request({
      transactions: txns,
      signers: [F, E1],
      pq: [F],
      walletBuiltFees: true,
    });
    // The first attempt takes the registration, then fails later on (here
    // the fee quote), as a cancel or a native error would.
    mockGetSuggestedParams.mockRejectedValueOnce(new Error('offline'));
    await expect(signer.planBatch(req)).rejects.toThrow(/network fee/);
    const again = signer.planBatch(req);
    await expect(again).rejects.toBeInstanceOf(WalletBuiltGroupExpiredError);
    await expect(signer.planBatch(req)).rejects.toThrow(
      WALLET_BUILT_GROUP_EXPIRED_COPY
    );
    expect(WALLET_BUILT_GROUP_EXPIRED_COPY).toBe(
      'This review has expired, so nothing was signed. Go back and review it again.'
    );
    noKeyRead();
  });

  it('an expired registration says the review expired', async () => {
    const txns = falconGroup(3000);
    registerWalletBuiltGroup(
      txns,
      NetworkId.VOI_MAINNET,
      Date.now() - WALLET_BUILT_GROUP_TTL_MS - 1
    );
    const result = await signer.signTransaction(
      request({
        transactions: txns,
        signers: [F, E1],
        pq: [F],
        walletBuiltFees: true,
      })
    );
    expect(result.error).toBeInstanceOf(WalletBuiltGroupExpiredError);
    noKeyRead();
  });

  it('a used-up registration without a post-quantum signer signs as before', async () => {
    const txns = algosdk
      .assignGroupID([pay(E1, 1000), pay(E1, 1000, 2)])
      .map((t) => b64(t));
    registerWalletBuiltGroup(txns, NetworkId.VOI_MAINNET);
    const req = request({
      transactions: txns,
      signers: [E1],
      walletBuiltFees: true,
    });
    expect((await signer.signTransaction(req)).error).toBeUndefined();
    expect((await signer.signTransaction(req)).error).toBeUndefined();
  });

  it('a registration on another network does not count', async () => {
    const txns = falconGroup(3000);
    registerWalletBuiltGroup(txns, NetworkId.ALGORAND_MAINNET);
    const result = await signer.signTransaction(
      request({
        transactions: txns,
        signers: [F, E1],
        pq: [F],
        walletBuiltFees: true,
      })
    );
    expect(result.error).toBeInstanceOf(PostQuantumUnsupportedError);
    noKeyRead();
  });

  it('a Falcon slot below the floor throws FalconFeeTooLowError before any key read', async () => {
    const txns = falconGroup(2999);
    registerWalletBuiltGroup(txns, NetworkId.VOI_MAINNET);
    const result = await signer.signTransaction(
      request({
        transactions: txns,
        signers: [F, E1],
        pq: [F],
        walletBuiltFees: true,
      })
    );
    expect(result.error).toBeInstanceOf(FalconFeeTooLowError);
    noKeyRead();
  });

  it('the floor is checked against a fresh quote', async () => {
    const txns = falconGroup(3000);
    registerWalletBuiltGroup(txns, NetworkId.VOI_MAINNET);
    mockGetSuggestedParams.mockResolvedValue(suggested(2000n));
    const result = await signer.signTransaction(
      request({
        transactions: txns,
        signers: [F, E1],
        pq: [F],
        walletBuiltFees: true,
      })
    );
    expect(result.error).toBeInstanceOf(FalconFeeTooLowError);
    expect(mockGetSuggestedParams).toHaveBeenCalled();
    noKeyRead();
  });

  it('a reviewed-signer mismatch throws', async () => {
    const txns = falconGroup(3000);
    registerWalletBuiltGroup(txns, NetworkId.VOI_MAINNET);
    const result = await signer.signTransaction(
      request({ transactions: txns, signers: [F, E1], walletBuiltFees: true })
    );
    expect(result.error).toBeInstanceOf(PostQuantumSignerChangedError);
    noKeyRead();
  });

  it('a post-quantum signer that cannot sign here is still refused', async () => {
    mockFalconReady.value = false;
    const txns = falconGroup(3000);
    registerWalletBuiltGroup(txns, NetworkId.VOI_MAINNET);
    const result = await signer.signTransaction(
      request({
        transactions: txns,
        signers: [F, E1],
        pq: [F],
        walletBuiltFees: true,
      })
    );
    expect(result.error).toBeInstanceOf(PostQuantumUnsupportedError);
    noKeyRead();
  });

  it('an ed25519 group with the flag signs as before and reads no quote', async () => {
    const txns = algosdk
      .assignGroupID([pay(E1, 1000), pay(E1, 1000, 2)])
      .map((t) => b64(t));
    registerWalletBuiltGroup(txns, NetworkId.VOI_MAINNET);
    const result = await signer.signTransaction(
      request({ transactions: txns, signers: [E1], walletBuiltFees: true })
    );
    expect(result.error).toBeUndefined();
    expect(mockGetSuggestedParams).not.toHaveBeenCalled();
  });
});
