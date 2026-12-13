/**
 * A send whose sender or recipient key can't be looked up fails before any
 * key read or transaction, and never reads as possibly submitted.
 */
import { makeAccount } from '@/__tests__/fixtures/algorand';
import { AccountType } from '@/types/wallet';

const mockGetCurrentWallet = jest.fn();
const mockGetPrivateKey = jest.fn();
const mockSendTransaction = jest.fn();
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
jest.mock('@/services/transactions', () => ({
  TransactionService: {
    sendTransaction: (...args: unknown[]) => mockSendTransaction(...args),
  },
}));
jest.mock('@/services/transactions/pqFees', () => ({}));
jest.mock('@/services/supabase', () => ({ getSupabaseClient: () => null }));

// The indexer's answer for each address.
const mockIndexer = jest.fn();
jest.mock('@/services/network', () => ({
  NetworkService: {
    getInstance: () => ({
      getIndexerClient: () => ({
        searchForTransactions: () => {
          let searched: string;
          const query: Record<string, unknown> = {
            address: (address: string) => {
              searched = address;
              return query;
            },
            addressRole: () => query,
            notePrefix: () => query,
            limit: () => query,
            do: () => mockIndexer(searched),
          };
          return query;
        },
      }),
    }),
  },
}));

import messagingService from '../index';
import {
  clearAllKeyLookupCache,
  createKeyRegistrationNote,
  MessagingKeyUnavailableError,
} from '../keyRegistry';
import { MESSAGING_REQUEST_TIMEOUT_MS } from '../requestDeadline';
import { toUnsettledTransactionAlert } from '@/utils/errorMapping';

const SENDER = makeAccount('messaging-unavailable:sender');
const RECIPIENT = makeAccount('messaging-unavailable:recipient');

const registrationOf = (address: string) => ({
  transactions: [
    {
      id: 'REG',
      sender: address,
      paymentTransaction: { receiver: address },
      confirmedRound: 9n,
      intraRoundOffset: 0,
      note: new TextEncoder().encode(
        createKeyRegistrationNote(new Uint8Array(32).fill(5))
      ),
    },
  ],
});
const send = () =>
  messagingService
    .sendMessage({
      senderAddress: SENDER.addr,
      recipientAddress: RECIPIENT.addr,
      content: 'hello',
      maxFee: 1000n,
    })
    .catch((e: unknown) => e);

beforeEach(() => {
  clearAllKeyLookupCache();
  jest.spyOn(console, 'error').mockImplementation(() => {});
  mockGetCurrentWallet.mockResolvedValue({
    accounts: [
      { id: 'sender-1', address: SENDER.addr, type: AccountType.STANDARD },
    ],
  });
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe.each([
  ['sender', SENDER.addr],
  ['recipient', RECIPIENT.addr],
])('with the %s key unavailable', (_who, unavailable) => {
  it('rejects before any key read or transaction', async () => {
    mockIndexer.mockImplementation(async (address: string) => {
      if (address === unavailable) throw new Error('offline');
      return registrationOf(address);
    });

    const error = await send();

    expect(mockIndexer).toHaveBeenCalledWith(unavailable);
    expect(error).toBeInstanceOf(MessagingKeyUnavailableError);
    expect(mockGetPrivateKey).not.toHaveBeenCalled();
    expect(mockSendTransaction).not.toHaveBeenCalled();
    expect(toUnsettledTransactionAlert(error)).toBeUndefined();
  });

  it('a lookup that timed out is not a possibly submitted send', async () => {
    jest.useFakeTimers();
    mockIndexer.mockImplementation((address: string) =>
      address === unavailable
        ? new Promise(() => {})
        : Promise.resolve(registrationOf(address))
    );

    const sent = send();
    await jest.advanceTimersByTimeAsync(MESSAGING_REQUEST_TIMEOUT_MS + 1);
    const error = await sent;

    expect(error).toBeInstanceOf(MessagingKeyUnavailableError);
    expect(mockGetPrivateKey).not.toHaveBeenCalled();
    expect(toUnsettledTransactionAlert(error)).toBeUndefined();
  });
});

it('toUnsettledTransactionAlert is undefined for a timed-out cause', () => {
  const error = new MessagingKeyUnavailableError(
    new Error('Messaging request timed out: key registry (indexer)')
  );
  expect(toUnsettledTransactionAlert(error)).toBeUndefined();
});
