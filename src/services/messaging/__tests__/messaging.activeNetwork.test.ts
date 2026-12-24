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
const mockFeeParams = jest.fn();
jest.mock('@/services/transactions/pqFees', () => ({
  senderFeeParams: (...args: unknown[]) => mockFeeParams(...args),
}));
jest.mock('@/services/supabase', () => ({ getSupabaseClient: () => null }));

const mockReadState = jest.fn(async () => ({
  kind: 'v1-only',
  publicKey: new Uint8Array(32),
}));
jest.mock('../chatKeyRecords', () => ({
  readChatKeyState: (...args: unknown[]) => mockReadState(...(args as [])),
}));

import messagingService from '../index';
import { deriveChatKey } from '../chatKeys';
import { buildRegistrationGroup } from '../registration';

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
  buildRegistrationGroup({
    account: SENDER.addr,
    auth: SENDER.addr,
    next: deriveChatKey(SENDER.sk.slice(0, 32), 'ed25519', SENDER.addr),
    scheme: 'ed25519',
  });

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

describe('on the messaging network', () => {
  it.each([
    ['sending a message', send],
    ['building a chat key registration', register],
  ])(
    '%s is refused before any read while Algorand is active',
    async (_name, run) => {
      active = ALGO;
      const error = await run().catch((e: unknown) => e);
      expect(error).toBeInstanceOf(NetworkChangedError);
      expect((error as Error).message).toBe(
        'The network changed to Algorand. Nothing was signed or sent.'
      );
      expect(mockReadState).not.toHaveBeenCalled();
      expect(mockFeeParams).not.toHaveBeenCalled();
      expect(mockGetPrivateKey).not.toHaveBeenCalled();
      expect(mockSendTransaction).not.toHaveBeenCalled();
    }
  );

  it('a message is sent on it while Voi is active', async () => {
    // Nothing is built here, so the send ends with this call.
    mockSendTransaction.mockRejectedValueOnce(new Error('end of the test'));
    await expect(send()).rejects.toThrow('end of the test');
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
