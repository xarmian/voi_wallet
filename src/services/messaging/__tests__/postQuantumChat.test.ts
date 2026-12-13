/**
 * A chat of an account that signs with a post-quantum key, from publishing its
 * chat key to reading the answer. The builders, the signers, the encryption,
 * the key ring and the records are real. A fake ledger takes what is sent, and
 * serves it as the indexer does.
 */

const mockServe = jest.fn();
const mockSubmit = jest.fn();
const mockRekeyInfo = jest.fn();
const mockParams = jest.fn();
jest.mock('@/services/network', () => {
  const sdk = jest.requireActual<typeof import('algosdk')>('algosdk');
  const get = async (path: string, query: Record<string, string>) => ({
    body: new TextEncoder().encode(JSON.stringify(mockServe(path, query))),
    status: 200,
    headers: {},
  });
  const unused = async () => {
    throw new Error('Not a read');
  };
  const indexer = new sdk.Indexer({ get, post: unused, delete: unused });
  const service = {
    getIndexerClient: () => indexer,
    getAccountRekeyInfo: async (address: string) => mockRekeyInfo(address),
    getSuggestedParams: async () => mockParams(),
    getCurrentNetworkId: () => 'voi-mainnet',
    submitTransaction: async (signed: Uint8Array) => mockSubmit(signed),
  };
  return {
    NetworkService: { getInstance: () => service },
    networkService: service,
  };
});
const mockSecrets: Record<string, Uint8Array> = {};
jest.mock('@/services/secure/AccountSecureStorage', () => ({
  AccountSecureStorage: {
    getPrivateKey: async (id: string) => mockSecrets[id].slice(),
    probeSecretPresenceStrict: async (id: string) => id in mockSecrets,
  },
}));
const mockGetCurrentWallet = jest.fn();
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: { getCurrentWallet: () => mockGetCurrentWallet() },
}));
jest.mock('@/store/walletStore', () => ({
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
  ledgerTransportService: {},
}));
jest.mock('@/services/security/transactionTracker', () => ({
  TransactionTracker: { recordTransaction: async () => {} },
}));
jest.mock('@/services/supabase', () => ({ getSupabaseClient: () => null }));

import algosdk from 'algosdk';
import { randomBytes } from 'crypto';
import { makeAccount } from '@/__tests__/fixtures/algorand';
import { crypto as platformCrypto } from '@/platform';
import { getNetworkConfig } from '@/services/network/config';
import { AppLockSignal } from '@/services/secure/appLockState';
import { deriveFalcon } from '@/services/secure/falcon/falconKeys';
import { runFalconSelfTest } from '@/services/secure/falcon/selfTest';
import { SecureKeyManager } from '@/services/secure/keyManager';
import { runWipeResets } from '@/services/wipe/gate';
import { AccountType } from '@/types/wallet';
import messagingService from '../index';
import { clearMessagingKeyCache } from '../keyDerivation';
import { messagingNetworkId } from '../messagingNetwork';
import { assertSignedRegistration } from '../registration';

const ME = makeAccount('post-quantum-chat:me');
const FRIEND = makeAccount('post-quantum-chat:friend');
const ENTROPY = new Uint8Array(32).fill(9);
const NETWORK = messagingNetworkId();
let falcon: ReturnType<typeof deriveFalcon>;

/** Newest first, as the indexer gives them. */
let ledger: Record<string, any>[];
let authOf: Record<string, string>;

/** Put signed transactions on chain, in one new round. */
function land(signed: Uint8Array[]) {
  const round = ledger.length + 10;
  signed.forEach((blob, intra) => {
    const { txn, sgnr } = algosdk.decodeSignedTransaction(blob);
    ledger.unshift({
      id: txn.txID(),
      sender: txn.sender.toString(),
      'auth-addr': sgnr?.toString(),
      'confirmed-round': round,
      'intra-round-offset': intra,
      'round-time': round,
      'tx-type': 'pay',
      fee: Number(txn.fee),
      'payment-transaction': {
        amount: Number(txn.payment?.amount),
        receiver: txn.payment?.receiver.toString(),
      },
      note: Buffer.from(txn.note).toString('base64'),
    });
  });
}
/** Publish the chat key that `account` has now. */
async function register(account: string) {
  const prepared = await messagingService.prepareRegistration(account);
  if (prepared.kind !== 'built') throw new Error('Nothing was built');
  const { built } = prepared;
  const signed = await Promise.all(
    built.transactions.map((txn) =>
      SecureKeyManager.signTransaction(
        algosdk.decodeUnsignedTransaction(algosdk.base64ToBytes(txn)),
        account,
        undefined,
        NETWORK,
        undefined,
        { allowPostQuantum: true }
      )
    )
  );
  assertSignedRegistration(built, signed);
  land(signed);
  return prepared;
}
async function send(from: string, to: string, content: string) {
  const maxFee = await messagingService.getMessageFee(from);
  await messagingService.sendMessage({
    senderAddress: from,
    recipientAddress: to,
    content,
    maxFee,
  });
  return maxFee;
}
/** What `reader` reads in its chat with `other`. */
async function read(reader: string, other: string) {
  const ring = await messagingService.getKeyRing(reader);
  const { messages } = await messagingService.fetchMessages(
    reader,
    other,
    ring
  );
  return messages.map(({ direction, content }) => `${direction}: ${content}`);
}

beforeAll(async () => {
  await runFalconSelfTest();
  falcon = deriveFalcon(ENTROPY);
  Object.assign(mockSecrets, {
    me: ME.sk,
    friend: FRIEND.sk,
    falcon: ENTROPY,
  });
});
beforeEach(() => {
  jest
    .spyOn(platformCrypto, 'getRandomBytes')
    .mockImplementation(async (n) => new Uint8Array(randomBytes(n)));
  AppLockSignal.setUnlocked(true);
  clearMessagingKeyCache();
  runWipeResets();
  ledger = [];
  authOf = {};
  mockServe.mockImplementation(
    (path: string, { address }: Record<string, string>) => ({
      'current-round': ledger.length + 10,
      transactions: ledger.filter((txn) =>
        address
          ? txn.sender === address
          : path.includes(txn.sender) ||
            path.includes(txn['payment-transaction'].receiver)
      ),
    })
  );
  mockRekeyInfo.mockImplementation((address: string) => ({
    isRekeyed: address in authOf,
    authAddress: authOf[address],
  }));
  mockParams.mockReturnValue({
    flatFee: false,
    fee: 0n,
    minFee: 1000n,
    firstValid: 1n,
    lastValid: 1001n,
    genesisID: getNetworkConfig(NETWORK).genesisId,
    genesisHash: new Uint8Array(
      Buffer.from(getNetworkConfig(NETWORK).genesisHash, 'base64')
    ),
  });
  mockSubmit.mockImplementation((signed: Uint8Array) => {
    land([signed]);
    return { txId: ledger[0].id, confirmed: true };
  });
  mockGetCurrentWallet.mockResolvedValue({
    accounts: [
      { id: 'me', address: ME.addr, type: AccountType.REKEYED },
      { id: 'friend', address: FRIEND.addr, type: AccountType.STANDARD },
      {
        id: 'falcon',
        address: falcon.address,
        type: AccountType.FALCON,
        scheme: 'f1',
        salt: falcon.salt,
      },
    ],
  });
});
afterEach(() => jest.restoreAllMocks());

it.each([
  ['a native post-quantum account', () => falcon.address, false],
  ['an account upgraded to a post-quantum key', () => ME.addr, true],
])('%s registers, sends and receives', async (_name, address, isRekeyed) => {
  const account = address();
  if (isRekeyed) authOf[account] = falcon.address;
  await register(FRIEND.addr);

  const { built } = await register(account);
  expect(built.fees).toBe(6000n);
  await expect(messagingService.getOwnChatKeyStatus(account)).resolves.toEqual({
    kind: 'current',
    isReadable: true,
    isRekeyed,
    authChanged: false,
  });

  expect(await send(account, FRIEND.addr, 'hello')).toBe(3000n);
  expect(await read(FRIEND.addr, account)).toEqual(['received: hello']);
  expect(await send(FRIEND.addr, account, 'hi back')).toBe(1000n);
  expect(await read(account, FRIEND.addr)).toEqual(['received: hi back']);
});

it('an upgrade stops sending until the new key is registered, and keeps what came before', async () => {
  await register(FRIEND.addr);
  await register(ME.addr);
  await send(FRIEND.addr, ME.addr, 'before');

  authOf[ME.addr] = falcon.address;
  await expect(
    messagingService.getOwnChatKeyStatus(ME.addr)
  ).resolves.toMatchObject({ kind: 'out-of-date', isReadable: true });
  await expect(send(ME.addr, FRIEND.addr, 'x')).rejects.toMatchObject({
    name: 'ChatKeyOutOfDateError',
    party: 'sender',
  });
  await expect(send(FRIEND.addr, ME.addr, 'x')).rejects.toMatchObject({
    name: 'ChatKeyOutOfDateError',
    party: 'recipient',
  });
  expect(mockSubmit).toHaveBeenCalledTimes(1);

  expect((await register(ME.addr)).losesPrevious).toBe(false);
  await send(FRIEND.addr, ME.addr, 'after');
  expect(await read(ME.addr, FRIEND.addr)).toEqual([
    'received: before',
    'received: after',
  ]);
});
