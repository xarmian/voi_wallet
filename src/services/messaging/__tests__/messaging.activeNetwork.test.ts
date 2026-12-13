// Messaging signs on the network that declares messaging, and only while that
// network is active: a send raced by a switch signs nothing. Background sync
// (read-only) is not covered here.
import {
  NetworkChangedError,
  setActiveNetworkResolver,
} from '@/services/network/activeNetwork';
import { networkWithCapability } from '@/services/network/config';
import { makeAccount } from '@/__tests__/fixtures/algorand';
import { NetworkId } from '@/types/network';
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
jest.mock('@/services/network', () => ({ NetworkService: {} }));
jest.mock('@/services/transactions', () => ({
  TransactionService: {
    sendTransaction: (...args: unknown[]) => mockSendTransaction(...args),
  },
}));
jest.mock('@/services/transactions/pqFees', () => ({}));
jest.mock('@/services/supabase', () => ({ getSupabaseClient: () => null }));

const mockReadState = jest.fn(async () => ({
  kind: 'v1-only',
  publicKey: new Uint8Array(32),
}));
jest.mock('../chatKeyRecords', () => ({
  readChatKeyState: (...args: unknown[]) => mockReadState(...(args as [])),
}));

import messagingService from '../index';
import { registerMessagingKey } from '../keyRegistry';

const VOI = NetworkId.VOI_MAINNET;
const ALGO = NetworkId.ALGORAND_MAINNET;
const SENDER = makeAccount('messaging-active-net:sender');
const RECIPIENT = makeAccount('messaging-active-net:recipient');
const walletAccount = {
  id: 'sender-1',
  address: SENDER.addr,
  type: AccountType.STANDARD,
};
let active: string;

const send = () =>
  messagingService.sendMessage({
    senderAddress: SENDER.addr,
    recipientAddress: RECIPIENT.addr,
    content: 'hello',
    maxFee: 1000n,
  });
const register = () =>
  registerMessagingKey(new Uint8Array(32).fill(5), walletAccount as never);

beforeEach(() => {
  active = VOI;
  setActiveNetworkResolver(() => active);
  mockGetPrivateKey
    .mockReset()
    .mockImplementation(async () => SENDER.sk.slice());
  mockSendTransaction
    .mockReset()
    .mockResolvedValue({ txId: 'TX', confirmed: true });
  mockGetCurrentWallet.mockResolvedValue({ accounts: [walletAccount] });
});

it('messaging is declared by voi-mainnet', () => {
  expect(networkWithCapability('messaging')).toBe(VOI);
});

describe.each([
  ['sendMessage', send],
  ['registerMessagingKey', register],
])('%s', (_name, run) => {
  it('with Algorand active refuses before any key read or send', async () => {
    active = ALGO;
    const error = await run().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(NetworkChangedError);
    expect((error as Error).message).toBe(
      'The network changed to Algorand. Nothing was signed or sent.'
    );
    expect(mockReadState).not.toHaveBeenCalled();
    expect(mockGetPrivateKey).not.toHaveBeenCalled();
    expect(mockSendTransaction).not.toHaveBeenCalled();
  });

  it('with Voi active sends on the messaging network', async () => {
    await run();
    expect(mockSendTransaction).toHaveBeenCalledTimes(1);
    expect(mockSendTransaction.mock.calls[0][0]).toMatchObject({
      networkId: networkWithCapability('messaging'),
    });
  });
});

it('a switch during the chat key reads stops the send before the key is read', async () => {
  mockReadState.mockImplementationOnce(async () => {
    active = ALGO;
    return { kind: 'v1-only', publicKey: new Uint8Array(32) };
  });
  await expect(send()).rejects.toBeInstanceOf(NetworkChangedError);
  expect(mockGetPrivateKey).not.toHaveBeenCalled();
  expect(mockSendTransaction).not.toHaveBeenCalled();
});
