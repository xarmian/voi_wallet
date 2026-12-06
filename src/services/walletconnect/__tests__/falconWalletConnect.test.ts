/**
 * Session eligibility for post-quantum signers: an account whose signer is
 * falcon is eligible on each chain where it can sign, and reported as
 * post-quantum there. The legacy signTransactions path (no callers) still
 * passes no opt-in, so the key manager's refusal reaches the caller with the
 * WalletConnect copy.
 */
import algosdk from 'algosdk';
import { AccountMetadata, AccountType } from '@/types/wallet';
import { SecureKeyManager as Keys } from '@/services/secure/keyManager';
import {
  POST_QUANTUM_WALLETCONNECT_COPY,
  PostQuantumUnsupportedError,
} from '@/services/secure/falcon/postQuantum';
import { VOI_CHAIN_DATA } from './chainFixtures';

jest.mock('@/services/secure/keyManager', () => ({
  SecureKeyManager: { getSigningInfo: jest.fn(), signTransaction: jest.fn() },
}));
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('../client', () => ({
  WalletConnectClient: { getInstance: () => ({ getProvider: () => ({}) }) },
}));
jest.mock('@/store/experimentalStore', () => ({
  useExperimentalStore: {
    getState: () => ({ allowUnsupportedNetworks: false }),
  },
}));
const mockAccounts: AccountMetadata[] = [];
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: { getAllAccounts: async () => mockAccounts },
}));
jest.mock('@/services/walletconnect/v1', () => ({
  WalletConnectV1Client: {
    getInstance: () => ({ getSessionData: () => null }),
  },
}));

import { WalletConnectService } from '../index';
import { resolveProposalEligibility } from '../utils';

const getSigningInfo = Keys.getSigningInfo as jest.Mock;
const signTransaction = Keys.signTransaction as jest.Mock;

const F = algosdk.encodeAddress(new Uint8Array(32).fill(31));
const S = algosdk.encodeAddress(new Uint8Array(32).fill(32));
const E = algosdk.encodeAddress(new Uint8Array(32).fill(33));

const record = (id: string, address: string, type: AccountType) =>
  ({ id, address, type }) as unknown as AccountMetadata;

beforeEach(() => {
  mockAccounts.length = 0;
  mockAccounts.push(
    record('pq', F, AccountType.FALCON),
    record('s', S, AccountType.STANDARD),
    record('e', E, AccountType.STANDARD)
  );
  getSigningInfo.mockReset();
  getSigningInfo.mockImplementation(async (address: string) =>
    address === E
      ? {
          canSign: true,
          signingAddress: E,
          isRekeyed: false,
          scheme: 'ed25519',
        }
      : {
          canSign: true,
          signingAddress: F,
          signingAccountId: 'pq',
          isRekeyed: address === S,
          scheme: 'falcon',
        }
  );
  signTransaction.mockReset();
});

describe('session eligibility', () => {
  it('includes an account whose signer is post-quantum, and reports its post-quantum chains', async () => {
    const eligibility = await resolveProposalEligibility(
      [mockAccounts[0], mockAccounts[1], mockAccounts[2]],
      [VOI_CHAIN_DATA.chainId]
    );
    expect(eligibility.map((e) => e.eligibleChains)).toEqual([
      [VOI_CHAIN_DATA.chainId],
      [VOI_CHAIN_DATA.chainId],
      [VOI_CHAIN_DATA.chainId],
    ]);
    expect(eligibility.map((e) => e.postQuantumChains)).toEqual([
      [VOI_CHAIN_DATA.chainId],
      [VOI_CHAIN_DATA.chainId],
      [],
    ]);
  });

  it('a post-quantum signer that cannot sign on a chain is not eligible there', async () => {
    getSigningInfo.mockImplementation(async () => ({
      canSign: false,
      signingAddress: F,
      isRekeyed: false,
      scheme: 'falcon',
    }));
    const eligibility = await resolveProposalEligibility(
      [mockAccounts[0]],
      [VOI_CHAIN_DATA.chainId]
    );
    expect(eligibility[0].eligibleChains).toEqual([]);
    expect(eligibility[0].postQuantumChains).toEqual([]);
  });
});

describe('legacy signTransactions', () => {
  const wtxn = (sender: string) => ({
    txn: Buffer.from(
      algosdk.encodeUnsignedTransaction(
        algosdk.makePaymentTxnWithSuggestedParamsFromObject({
          sender,
          receiver: sender,
          amount: 0,
          suggestedParams: {
            flatFee: true,
            fee: 3000,
            minFee: 1000,
            firstValid: 1,
            lastValid: 100,
            genesisHash: new Uint8Array(32),
          },
        })
      )
    ).toString('base64'),
  });

  it('passes no opt-in and refuses a post-quantum signer with the WalletConnect copy', async () => {
    signTransaction.mockRejectedValue(new PostQuantumUnsupportedError());
    const error = await WalletConnectService.getInstance()
      .signTransactions([wtxn(F)], F, '1234')
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PostQuantumUnsupportedError);
    expect((error as Error).message).toBe(POST_QUANTUM_WALLETCONNECT_COPY);
    expect(POST_QUANTUM_WALLETCONNECT_COPY).toBe(
      "WalletConnect signing isn't available for post-quantum accounts yet."
    );
    expect(signTransaction).toHaveBeenCalledTimes(1);
    const args = signTransaction.mock.calls[0];
    expect(args.length).toBeLessThanOrEqual(5);
    expect(args.slice(3)).not.toContainEqual(
      expect.objectContaining({ allowPostQuantum: true })
    );
  });

  it('an ed25519 signer still signs through the same path', async () => {
    signTransaction.mockResolvedValue(new Uint8Array([7]));
    await expect(
      WalletConnectService.getInstance().signTransactions([wtxn(E)], E, '1234')
    ).resolves.toEqual([Buffer.from([7]).toString('base64')]);
  });
});
