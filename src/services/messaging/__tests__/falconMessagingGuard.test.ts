// A post-quantum account is treated like any other: publishing its chat key
// and sending a message both go on to check what is on chain, before any key
// read.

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

import algosdk from 'algosdk';
import messagingService from '../index';
import { MessagingKeyUnavailableError } from '../keyRegistry';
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
  it.each([AccountType.FALCON, AccountType.STANDARD])(
    'publishing the chat key of a %s account goes on to check its auth key',
    async (type) => {
      mockGetCurrentWallet.mockResolvedValue({
        accounts: [{ id: 'pq-1', address: PQ, type }],
      });
      // The network is not there, so that check is where it ends.
      await expect(
        messagingService.prepareRegistration(PQ)
      ).rejects.toBeInstanceOf(MessagingKeyUnavailableError);
      expect(mockGetPrivateKey).not.toHaveBeenCalled();
    }
  );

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
