import { chainIdFor, NETWORK_CONFIGURATIONS } from '@/services/network/config';
/**
 * The paths that stay refused for a post-quantum signer once post-quantum
 * signing exists: they pass no opt-in, so the real SecureKeyManager refuses
 * them before any key is read. A WalletConnect batch (bound to a session)
 * opts in and plans a post-quantum signer's entries for signing (declining
 * only a signer that can't sign here); an in-app batch (swaps, claims)
 * refuses whole, unless the wallet built it with its own fees, as it does to
 * publish a chat key; the remote-signer signer role and SimplifiedKeyManager
 * refuse. Sending a chat message opts in.
 *
 * Storage is mocked so each test can assert that no key was read.
 */
import algosdk from 'algosdk';

const mockGetCurrentWallet = jest.fn();
const mockGetPrivateKey = jest.fn();
const mockGetAccountRekeyInfo = jest.fn();
const mockSubmit = jest.fn();
const mockLiveApproved = jest.fn<string[], [string, string]>();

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
  const svc = () => ({
    getAccountRekeyInfo: (...args: unknown[]) =>
      mockGetAccountRekeyInfo(...args),
    getSuggestedParams: async () => ({
      flatFee: false,
      fee: 0n,
      minFee: 1000n,
      firstValid: 1n,
      lastValid: 1001n,
      genesisID: 'voimain-v1.0',
      genesisHash: new Uint8Array(
        Buffer.from('r20fSQI8gWe/kFZziNonSPCXLwcQmH/nxROvnnueWOk=', 'base64')
      ),
    }),
    submitTransaction: (...args: unknown[]) => mockSubmit(...args),
    getCurrentNetworkId: () => 'voi-mainnet',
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
import { planPostQuantumFees } from '../pqGroupFees';
import {
  describeDeclineReason,
  evaluateBatchEntryEligibility,
} from '../batchEligibility';
import { AppLockSignal } from '@/services/secure/appLockState';
import { SecureKeyManager } from '@/services/secure/keyManager';
import { SimplifiedKeyManager } from '@/services/secure/simplifiedKeyManager';
import { RemoteSignerService } from '@/services/remoteSigner';
import { deriveChatKey } from '@/services/messaging/chatKeys';
import { buildRegistrationGroup } from '@/services/messaging/registration';
import {
  POST_QUANTUM_SIGNER_UNAVAILABLE_COPY,
  POST_QUANTUM_UNSUPPORTED_COPY,
  PostQuantumUnsupportedError,
} from '@/services/secure/falcon/postQuantum';
import { AccountType } from '@/types/wallet';
import type { AccountMetadata } from '@/types/wallet';
import { NetworkId } from '@/types/network';
import { signWithEntropy } from '@/services/secure/falcon/falconKeys';
import { runFalconSelfTest } from '@/services/secure/falcon/selfTest';
import {
  entropyOf,
  kat,
  vectorTxn,
} from '@/services/secure/falcon/__tests__/falconFixtures';

const address = (seed: number) =>
  algosdk.encodeAddress(new Uint8Array(32).fill(seed));

const F = address(21);
const S = address(22);
const E = address(23);
const VOI = NETWORK_CONFIGURATIONS[NetworkId.VOI_MAINNET];
const VOI_GH = new Uint8Array(Buffer.from(VOI.genesisHash, 'base64'));

const base = { publicKey: '', isHidden: false, createdAt: '', lastUsed: '' };
const falcon = {
  ...base,
  id: 'pq-1',
  address: F,
  type: AccountType.FALCON,
  scheme: 'f1',
  salt: 0,
} as unknown as AccountMetadata;
const rekeyedToFalcon = {
  ...base,
  id: 'std-1',
  address: S,
  type: AccountType.STANDARD,
} as unknown as AccountMetadata;
const ed25519 = {
  ...base,
  id: 'std-2',
  address: E,
  type: AccountType.STANDARD,
} as unknown as AccountMetadata;

function txn(sender: string, fee = 3000) {
  return algosdk.makePaymentTxnWithSuggestedParamsFromObject({
    sender,
    receiver: sender,
    amount: 0,
    suggestedParams: {
      flatFee: true,
      fee,
      minFee: 1000,
      firstValid: 1,
      lastValid: 100,
      genesisID: VOI.genesisId,
      genesisHash: VOI_GH,
    },
  });
}
const b64 = (t: algosdk.Transaction) =>
  Buffer.from(algosdk.encodeUnsignedTransaction(t)).toString('base64');

const binding = (...senders: string[]) => ({
  topic: 'topic-1',
  chainId: chainIdFor(VOI),
  networkId: NetworkId.VOI_MAINNET,
  approvedAccounts: senders.map((s) => `${chainIdFor(VOI)}:${s}`),
});

beforeEach(() => {
  mockGetCurrentWallet.mockReset();
  mockGetCurrentWallet.mockResolvedValue({
    accounts: [falcon, rekeyedToFalcon, ed25519],
  });
  mockGetPrivateKey.mockReset();
  mockGetPrivateKey.mockResolvedValue(new Uint8Array(64).fill(4));
  mockGetAccountRekeyInfo.mockReset();
  mockGetAccountRekeyInfo.mockImplementation(async (addr: string) =>
    addr === S ? { isRekeyed: true, authAddress: F } : { isRekeyed: false }
  );
  mockSubmit.mockReset();
  mockLiveApproved.mockReset();
  mockLiveApproved.mockImplementation(() =>
    [F, S, E].map((s) => `${chainIdFor(VOI)}:${s}`)
  );
});

describe('batch eligibility', () => {
  it("a post-quantum sender that can't sign here is declined as 'post-quantum-unsupported', with copy", () => {
    const eligibility = evaluateBatchEntryEligibility({
      txnSender: F,
      wtxn: { txn: '' },
      binding: binding(F),
      reviewedSigners: [F],
      unavailablePostQuantumSenders: [F],
    });
    expect(eligibility).toEqual({
      eligible: false,
      reason: 'post-quantum-unsupported',
    });
    expect(describeDeclineReason('post-quantum-unsupported')).toBe(
      `Declined — ${POST_QUANTUM_SIGNER_UNAVAILABLE_COPY}`
    );
  });

  it('an ed25519 sender is unaffected by the post-quantum list', () => {
    expect(
      evaluateBatchEntryEligibility({
        txnSender: E,
        wtxn: { txn: '' },
        binding: binding(E),
        reviewedSigners: [E],
        unavailablePostQuantumSenders: [F],
      })
    ).toEqual({ eligible: true });
  });
});

describe('WalletConnect and in-app batches', () => {
  const signer = new UnifiedTransactionSigner();
  const request = (
    sessionBinding: ReturnType<typeof binding> | null,
    senders: string[],
    /** The senders the review showed as signing with a Falcon key. */
    postQuantum: string[] = []
  ) => {
    const dapp = senders.map((s) => ({ txn: b64(txn(s)) }));
    // The review's fee plan at the mocked minFee of 1000: a Falcon signer's
    // 3000 carries the surcharge on top.
    const plan = sessionBinding
      ? planPostQuantumFees({
          transactions: dapp,
          slots: senders.map((s) => ({
            signs: true,
            falcon: postQuantum.includes(s),
          })),
          quote: { minFee: 1000n, perByte: 0n },
        })
      : ({ kind: 'unchanged' } as const);
    return {
      type: 'walletconnect_batch' as const,
      account: { address: senders[0], type: AccountType.STANDARD } as never,
      pin: '1234',
      networkId: NetworkId.VOI_MAINNET,
      walletConnectParams: {
        ...(plan.kind === 'adjusted'
          ? { transactions: plan.transactions, dappTransactions: dapp }
          : { transactions: dapp }),
        reviewedSigners: senders,
        ...(postQuantum.length > 0
          ? { reviewedPostQuantumSigners: postQuantum }
          : {}),
        sessionBinding,
      },
    };
  };

  it.each([
    ['a post-quantum account', F],
    ['an account rekeyed to one', S],
  ])(
    'a WalletConnect batch signs for %s with the post-quantum opt-in',
    async (_label, sender) => {
      const plans = await signer.planBatch(
        request(binding(sender), [sender], [sender])
      );
      expect(plans).toEqual([
        expect.objectContaining({ action: 'sign', sender }),
      ]);

      const signTransaction = jest
        .spyOn(SecureKeyManager, 'signTransaction')
        .mockResolvedValue(new Uint8Array([9]));
      const result = await signer.signTransaction(
        request(binding(sender), [sender], [sender])
      );
      expect(result.success).toBe(true);
      expect(result.signedTransactions).toEqual([
        Buffer.from([9]).toString('base64'),
      ]);
      expect(signTransaction).toHaveBeenCalledTimes(1);
      expect(signTransaction.mock.calls[0][5]).toEqual({
        allowPostQuantum: true,
      });
      signTransaction.mockRestore();
    }
  );

  it('a mixed WalletConnect batch plans both members for signing', async () => {
    const plans = await signer.planBatch(request(binding(F, E), [F, E], [F]));
    expect(plans[0]).toMatchObject({ action: 'sign', sender: F });
    expect(plans[1]).toMatchObject({ action: 'sign', sender: E });
  });

  it('an in-app batch (no session) with a post-quantum signer refuses whole, before any key read', async () => {
    const error = await signer
      .planBatch(request(null, [E, F]))
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PostQuantumUnsupportedError);

    const signTransaction = jest.spyOn(SecureKeyManager, 'signTransaction');
    const result = await signer.signTransaction(request(null, [E, F]));
    expect(result.success).toBe(false);
    expect(result.error).toBeInstanceOf(PostQuantumUnsupportedError);
    expect(signTransaction).not.toHaveBeenCalled();
    expect(mockGetPrivateKey).not.toHaveBeenCalled();
    signTransaction.mockRestore();
  });
});

describe('a pre-signed group member', () => {
  it('a member already signed with a Falcon key is rejected, not passed through', async () => {
    await expect(runFalconSelfTest()).resolves.toMatchObject({ ok: true });
    const v2 = kat.vectors[1];
    const presigned = await signWithEntropy(entropyOf(v2), vectorTxn(v2));
    expect(algosdk.decodeSignedTransaction(presigned).pqsig).toBeDefined();

    const signer = new UnifiedTransactionSigner();
    await expect(
      signer.planBatch({
        type: 'walletconnect_batch',
        account: { address: E, type: AccountType.STANDARD } as never,
        networkId: NetworkId.VOI_MAINNET,
        walletConnectParams: {
          transactions: [
            { txn: b64(txn(E)) },
            { txn: Buffer.from(presigned).toString('base64') },
          ],
          reviewedSigners: [E],
          sessionBinding: binding(E, v2.falconAddress),
        },
      })
    ).rejects.toThrow(/no single valid authorization/);
    expect(mockGetPrivateKey).not.toHaveBeenCalled();
  });
});

describe('the remote-signer signer role', () => {
  it('a signing request for a post-quantum signer returns an error response and reads no key', async () => {
    const response = await RemoteSignerService.signRequest(
      {
        id: 'req-1',
        txns: [{ i: 0, b: b64(txn(F)), s: F }],
      } as never,
      '1234'
    );
    expect(response.ok).toBe(false);
    expect(response.err?.m).toBe(POST_QUANTUM_UNSUPPORTED_COPY);
    expect(mockGetPrivateKey).not.toHaveBeenCalled();
  });
});

describe('messaging', () => {
  it('an account rekeyed to a post-quantum record signs its chat key registration only as the group the wallet built', async () => {
    const built = await buildRegistrationGroup({
      account: S,
      auth: F,
      next: deriveChatKey(new Uint8Array(32).fill(1), 'falcon1024', S),
      scheme: 'falcon1024',
    });
    const signer = new UnifiedTransactionSigner();
    const request = (extra: { walletBuiltFees?: true }) => ({
      type: 'walletconnect_batch' as const,
      account: rekeyedToFalcon as never,
      pin: '1234',
      networkId: NetworkId.VOI_MAINNET,
      walletConnectParams: {
        transactions: built.transactions.map((unsigned) => ({ txn: unsigned })),
        reviewedSigners: [S],
        reviewedPostQuantumSigners: [S],
        sessionBinding: null,
        ...extra,
      },
    });
    const signTransaction = jest
      .spyOn(SecureKeyManager, 'signTransaction')
      .mockResolvedValue(new Uint8Array([9]));

    const refused = await signer.signTransaction(request({}));
    expect(refused.error).toBeInstanceOf(PostQuantumUnsupportedError);
    expect(signTransaction).not.toHaveBeenCalled();

    const signed = await signer.signTransaction(
      request({ walletBuiltFees: true })
    );
    expect(signed.success).toBe(true);
    expect(signTransaction.mock.calls.map((call) => call[5])).toEqual([
      { allowPostQuantum: true },
      { allowPostQuantum: true },
    ]);
    expect(mockGetPrivateKey).not.toHaveBeenCalled();
    expect(mockSubmit).not.toHaveBeenCalled();
    signTransaction.mockRestore();
  });

  it('an account rekeyed to a post-quantum record sends a message with the opt-in', async () => {
    const readState = jest
      .spyOn(require('@/services/messaging/chatKeyRecords'), 'readChatKeyState')
      .mockResolvedValue({
        kind: 'v1-only',
        publicKey: new Uint8Array(32).fill(2),
      });
    const signTransaction = jest
      .spyOn(SecureKeyManager, 'signTransaction')
      .mockResolvedValue(new Uint8Array([9]));
    mockSubmit.mockResolvedValue({ txId: 'TX', confirmed: true });
    const messaging = require('@/services/messaging').default;
    AppLockSignal.setUnlocked(true);
    await messaging.sendMessage(
      { senderAddress: S, recipientAddress: E, content: 'hi', maxFee: 3000n },
      '1234'
    );
    expect(signTransaction).toHaveBeenCalledTimes(1);
    expect(signTransaction.mock.calls[0][5]).toEqual({
      allowPostQuantum: true,
    });
    expect(mockSubmit).toHaveBeenCalledTimes(1);
    readState.mockRestore();
    signTransaction.mockRestore();
  });
});

describe('SimplifiedKeyManager', () => {
  it('an account rekeyed to a post-quantum record is refused before any key read', async () => {
    await expect(
      SimplifiedKeyManager.signTransaction(
        txn(S),
        S,
        '1234',
        NetworkId.VOI_MAINNET
      )
    ).rejects.toBeInstanceOf(PostQuantumUnsupportedError);
    expect(mockGetPrivateKey).not.toHaveBeenCalled();
  });
});
