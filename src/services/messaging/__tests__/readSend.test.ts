/**
 * What the indexer says about a message that was submitted and got no answer.
 * One reply holds both facts, the match and the round it was read at, so two
 * servers at different heights can't be mixed. The indexer client is the real
 * one, over a fake server.
 */
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
const mockServe = jest.fn();
jest.mock('@/services/network', () => {
  const sdk = jest.requireActual<typeof import('algosdk')>('algosdk');
  const get = async (path: string, query: unknown) => ({
    body: new TextEncoder().encode(await mockServe(path, query)),
    status: 200,
    headers: {},
  });
  const unused = async () => {
    throw new Error('Not a read');
  };
  const indexer = new sdk.Indexer({ get, post: unused, delete: unused });
  const service = { getIndexerClient: () => indexer };
  return { NetworkService: { getInstance: () => service } };
});
jest.mock('@/services/transactions', () => ({ TransactionService: {} }));
jest.mock('@/services/secure/AccountSecureStorage', () => ({
  AccountSecureStorage: {},
}));
jest.mock('@/services/wallet', () => ({ MultiAccountWalletService: {} }));
jest.mock('@/services/supabase', () => ({ getSupabaseClient: () => null }));

import messagingService from '../index';
import { MESSAGING_REQUEST_TIMEOUT_MS } from '../requestDeadline';
import type { Message } from '../types';

const message: Message = {
  id: 'TX1',
  threadId: 'FRIEND',
  direction: 'sent',
  content: 'hello',
  timestamp: 1,
  status: 'pending',
  lastValid: 100,
  localId: 'pending-1',
};
const read = (changes: Partial<Message> = {}) =>
  messagingService.readSend({ ...message, ...changes });
const answer = (body: unknown) =>
  mockServe.mockResolvedValue(JSON.stringify(body));
const found = (id: string, round?: number) => ({
  id,
  'confirmed-round': round,
});

beforeEach(() => mockServe.mockReset());

it('asks once, by ID', async () => {
  answer({ 'current-round': 200, transactions: [found('TX1', 90)] });
  await expect(read()).resolves.toEqual({ kind: 'confirmed', round: 90 });
  expect(mockServe.mock.calls).toEqual([['/v2/transactions', { txid: 'TX1' }]]);
});

it.each<[string, unknown, string]>([
  [
    'nothing, past its last round',
    { 'current-round': 101, transactions: [] },
    'expired',
  ],
  [
    'nothing, at its last round',
    { 'current-round': 100, transactions: [] },
    'unknown',
  ],
  [
    'nothing, before its last round',
    { 'current-round': 99, transactions: [] },
    'unknown',
  ],
  ['no list', { 'current-round': 101 }, 'unknown'],
  [
    'a list that is null',
    { 'current-round': 101, transactions: null },
    'unknown',
  ],
  ['no round', { transactions: [] }, 'unknown'],
  [
    'a round that is not a number',
    { 'current-round': '101', transactions: [] },
    'unknown',
  ],
  [
    'another transaction',
    { 'current-round': 101, transactions: [found('TX2', 90)] },
    'unknown',
  ],
  [
    'it without a round',
    { 'current-round': 101, transactions: [found('TX1')] },
    'unknown',
  ],
])('finds %s: %s', async (_name, body, kind) => {
  answer(body);
  await expect(read()).resolves.toEqual({ kind });
});

it('is unknown without a last round to compare with', async () => {
  answer({ 'current-round': 101, transactions: [] });
  await expect(read({ lastValid: undefined })).resolves.toEqual({
    kind: 'unknown',
  });
});

it.each([
  ['an error', () => mockServe.mockRejectedValue(new Error('offline'))],
  ['an answer that is not JSON', () => mockServe.mockResolvedValue('<html>')],
])('is unknown after %s', async (_name, arrange) => {
  arrange();
  await expect(read()).resolves.toEqual({ kind: 'unknown' });
});

it('is unknown when no answer comes in time', async () => {
  jest.useFakeTimers();
  try {
    mockServe.mockReturnValue(new Promise(() => {}));
    const result = read();
    await jest.advanceTimersByTimeAsync(MESSAGING_REQUEST_TIMEOUT_MS);
    await expect(result).resolves.toEqual({ kind: 'unknown' });
  } finally {
    jest.useRealTimers();
  }
});
