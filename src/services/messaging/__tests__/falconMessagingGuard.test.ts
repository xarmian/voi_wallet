// Registering derives an ed25519/X25519 key from the account's secret. A
// post-quantum account has no such key, so registering refuses it right after
// the record lookup, before any network call or key read. Sending derives no
// key, so it treats a post-quantum account like any other.

const mockGetCurrentWallet = jest.fn();
const mockGetPrivateKey = jest.fn();

jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: {
    getCurrentWallet: () => mockGetCurrentWallet(),
  },
}));
jest.mock('@/services/secure/AccountSecureStorage', () => ({
  AccountSecureStorage: {
    getPrivateKey: (...args: unknown[]) => mockGetPrivateKey(...args),
  },
}));
jest.mock('@/services/network', () => ({ NetworkService: {} }));
jest.mock('@/services/transactions', () => ({ TransactionService: {} }));
jest.mock('@/services/transactions/pqFees', () => ({}));
jest.mock('@/services/supabase', () => ({ getSupabaseClient: () => null }));

const mockRegister = jest.fn(async (..._args: unknown[]) => 'TX');
jest.mock('../keyRegistry', () => {
  const actual = jest.requireActual('../keyRegistry');
  return {
    ...actual,
    registerMessagingKey: (...args: unknown[]) => mockRegister(...args),
  };
});

import algosdk from 'algosdk';
import { makeAccount } from '@/__tests__/fixtures/algorand';
import { AppLockSignal } from '@/services/secure/appLockState';
import messagingService from '../index';
import { deriveSignatureKey } from '../keyDerivation';
import { MessagingKeyUnavailableError } from '../keyRegistry';
import { PostQuantumUnsupportedError } from '@/services/secure/falcon/postQuantum';
import { AccountType } from '@/types/wallet';

const PQ = algosdk.encodeAddress(new Uint8Array(32).fill(7));
const OTHER = algosdk.encodeAddress(new Uint8Array(32).fill(8));

beforeEach(() => {
  mockGetPrivateKey.mockReset();
  mockGetCurrentWallet.mockResolvedValue({
    accounts: [{ id: 'pq-1', address: PQ, type: AccountType.FALCON }],
  });
});

describe('messaging and a post-quantum account', () => {
  it('registering a chat key for a post-quantum account is refused before any key read', async () => {
    const error = await messagingService
      .registerKey(PQ)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PostQuantumUnsupportedError);
    expect((error as Error).message).toBe(
      "Messaging isn't available for post-quantum accounts"
    );
    expect(mockGetPrivateKey).not.toHaveBeenCalled();
    expect(mockRegister).not.toHaveBeenCalled();
  });

  it('an ed25519 account still registers the key its own signature gives', async () => {
    const { addr, sk } = makeAccount('register-key:me');
    const account = { id: 'me', address: addr, type: AccountType.STANDARD };
    mockGetCurrentWallet.mockResolvedValue({ accounts: [account] });
    const stored = sk.slice();
    mockGetPrivateKey.mockResolvedValue(stored);
    AppLockSignal.setUnlocked(true);

    expect(await messagingService.registerKey(addr, '1234')).toBe('TX');
    expect(mockRegister.mock.calls).toEqual([
      [deriveSignatureKey(sk, addr).publicKey, account, '1234'],
    ]);
    expect(stored.every((byte) => byte === 0)).toBe(true);
  });

  it('sending a message from a post-quantum account goes on to check the chat keys', async () => {
    // The network is not there, so that check is where it ends.
    await expect(
      messagingService.sendMessage({
        senderAddress: PQ,
        recipientAddress: OTHER,
        content: 'hello',
        maxFee: 3000n,
      })
    ).rejects.toBeInstanceOf(MessagingKeyUnavailableError);
    expect(mockGetPrivateKey).not.toHaveBeenCalled();
  });
});
