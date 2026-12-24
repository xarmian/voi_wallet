/**
 * What a chat message signs: one zero payment to the contact with the chat
 * note, at no more than the fee shown. The build, the signers (ed25519 and
 * Falcon) and the encryption are real; the network, the stored keys and the
 * chat key check are faked.
 */

const mockParams = jest.fn();
const mockSubmit = jest.fn();
const mockRekeyInfo = jest.fn();
jest.mock('@/services/network', () => {
  const service = {
    getSuggestedParams: async () => mockParams(),
    getAccountRekeyInfo: (address: string) => mockRekeyInfo(address),
    getCurrentNetworkId: () => 'voi-mainnet',
    submitTransaction: (...args: unknown[]) => mockSubmit(...args),
  };
  return {
    NetworkService: { getInstance: () => service },
    networkService: service,
  };
});
const mockGetPrivateKey = jest.fn();
jest.mock('@/services/secure/AccountSecureStorage', () => ({
  AccountSecureStorage: {
    getPrivateKey: (...args: unknown[]) => mockGetPrivateKey(...args),
    probeSecretPresenceStrict: async () => false,
  },
}));
const mockGetCurrentWallet = jest.fn();
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: { getCurrentWallet: () => mockGetCurrentWallet() },
}));
const mockReadState = jest.fn();
jest.mock('../chatKeyRecords', () => ({
  readChatKeyState: (address: string) => mockReadState(address),
}));
jest.mock('@/store/walletStore', () => ({
  useWalletStore: { getState: () => ({}) },
}));
jest.mock('@/services/secure/falcon/falconReady', () => ({
  whenFalconReady: async () => true,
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
import nacl from 'tweetnacl';
import { makeAccount } from '@/__tests__/fixtures/algorand';
import { crypto as platformCrypto } from '@/platform';
import { getNetworkConfig } from '@/services/network/config';
import { AppLockSignal } from '@/services/secure/appLockState';
import { deriveFalcon } from '@/services/secure/falcon/falconKeys';
import { runFalconSelfTest } from '@/services/secure/falcon/selfTest';
import { SecureKeyManager } from '@/services/secure/keyManager';
import {
  TransactionService,
  type TransactionParams,
} from '@/services/transactions';
import { AccountType } from '@/types/wallet';
import { toUnsettledTransactionAlert } from '@/utils/errorMapping';
import { decryptMessageV2, parseMessageNoteAny, verifySender } from '../crypto';
import messagingService from '../index';
import { messagingNetworkId } from '../messagingNetwork';
import { MessageFeeChangedError, type SendMessageRequest } from '../types';

const ME = makeAccount('signed-shape:me');
const FRIEND = makeAccount('signed-shape:friend');
const OTHER = algosdk.decodeAddress(makeAccount('signed-shape:other').addr);
const ENTROPY = new Uint8Array(32).fill(9);
const FRIEND_KEY = nacl.box.keyPair.fromSecretKey(new Uint8Array(32).fill(1));
const genesisHash = new Uint8Array(
  Buffer.from(getNetworkConfig(messagingNetworkId()).genesisHash, 'base64')
);

let falcon: ReturnType<typeof deriveFalcon>;
let keySign: jest.SpyInstance;

const send = (
  changes: Partial<SendMessageRequest> & Record<string, unknown> = {}
) =>
  messagingService.sendMessage({
    senderAddress: ME.addr,
    recipientAddress: FRIEND.addr,
    content: 'hello',
    maxFee: 1000n,
    ...changes,
  });
/** The transaction that reached the network, with its signature. */
function submitted(): algosdk.SignedTransaction {
  expect(mockSubmit).toHaveBeenCalledTimes(1);
  return algosdk.decodeSignedTransaction(mockSubmit.mock.calls[0][0]);
}
/** The payload in `txn`'s note, and what the contact reads in it. */
function read(txn: algosdk.Transaction) {
  const parsed = parseMessageNoteAny(Buffer.from(txn.note).toString('base64'));
  if (parsed?.version !== 2) throw new Error('Not a chat message');
  const { payload } = parsed;
  const { secretKey, publicKey } = FRIEND_KEY;
  return { payload, content: decryptMessageV2(payload, secretKey, publicKey) };
}
function expectNothingSigned(error: unknown) {
  expect(keySign).not.toHaveBeenCalled();
  expect(mockGetPrivateKey).not.toHaveBeenCalled();
  expect(mockSubmit).not.toHaveBeenCalled();
  expect(toUnsettledTransactionAlert(error)).toBeUndefined();
}

beforeAll(async () => {
  await runFalconSelfTest();
  falcon = deriveFalcon(ENTROPY);
});
beforeEach(() => {
  AppLockSignal.setUnlocked(true);
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest
    .spyOn(platformCrypto, 'getRandomBytes')
    .mockImplementation(async (n) => new Uint8Array(randomBytes(n)));
  keySign = jest.spyOn(SecureKeyManager, 'signTransaction');
  mockParams.mockReturnValue({
    flatFee: false,
    fee: 0n,
    minFee: 1000n,
    firstValid: 1n,
    lastValid: 1001n,
    genesisID: getNetworkConfig(messagingNetworkId()).genesisId,
    genesisHash,
  });
  mockSubmit.mockImplementation(async (blob: Uint8Array) => ({
    txId: algosdk.decodeSignedTransaction(blob).txn.txID(),
    confirmed: true,
  }));
  mockRekeyInfo.mockResolvedValue({ isRekeyed: false });
  mockReadState.mockResolvedValue({
    kind: 'v1-only',
    publicKey: FRIEND_KEY.publicKey,
  });
  mockGetPrivateKey.mockImplementation(async (id: string) =>
    id === 'falcon' ? ENTROPY.slice() : ME.sk.slice()
  );
  mockGetCurrentWallet.mockResolvedValue({
    accounts: [
      { id: 'me', address: ME.addr, type: AccountType.STANDARD },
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

it('signs nothing when the app locks while the chat keys are read', async () => {
  mockReadState.mockImplementation(async () => {
    AppLockSignal.setUnlocked(false);
    return { kind: 'v1-only', publicKey: FRIEND_KEY.publicKey };
  });
  const error = await send().catch((e: unknown) => e);
  expectNothingSigned(error);
  expect((error as Error).message).toMatch(/locked.*Nothing was sent/);
});

describe('a transaction that is not the message', () => {
  const build = TransactionService.buildVoiTransaction;
  type Change = (txn: any) => void;
  const bytes = new Uint8Array(32).fill(7);

  it.each<[string, Change]>([
    ['a different sender', (txn) => (txn.sender = OTHER)],
    ['a different receiver', (txn) => (txn.payment.receiver = OTHER)],
    ['an amount', (txn) => (txn.payment.amount = 1n)],
    ['a close-out', (txn) => (txn.payment.closeRemainderTo = OTHER)],
    ['a rekey', (txn) => (txn.rekeyTo = OTHER)],
    ['a lease', (txn) => (txn.lease = bytes)],
    ['a group', (txn) => (txn.group = bytes)],
    ['another type', (txn) => (txn.type = 'keyreg')],
    ['no note', (txn) => (txn.note = new Uint8Array())],
    ['one byte of the note changed', (txn) => (txn.note[40] ^= 1)],
    ['a longer note', (txn) => (txn.note = Buffer.concat([txn.note, bytes]))],
    ['a missing genesis hash', (txn) => (txn.genesisHash = undefined)],
    // With a higher fee as well, it is still not a fee to accept.
    [
      'an amount and a higher fee',
      (txn) => {
        txn.payment.amount = 1n;
        txn.fee = 2000n;
      },
    ],
  ])('is refused unsigned: %s', async (_name, change) => {
    jest
      .spyOn(TransactionService, 'buildVoiTransaction')
      .mockImplementation(async (params: TransactionParams) => {
        const built = await build(params);
        change(built.txn);
        return built;
      });
    const error = await send().catch((e: unknown) => e);
    expectNothingSigned(error);
    expect((error as Error).message).toMatch(/Nothing was sent/);
    expect(error).not.toBeInstanceOf(MessageFeeChangedError);
  });

  it('is refused unsigned: a second transaction', async () => {
    jest
      .spyOn(TransactionService, 'buildTransaction')
      .mockImplementation(async (params: TransactionParams) => {
        const { txn, txnBytes } = await build(params);
        return { transactions: [txn, txn], txnBytes: [txnBytes, txnBytes] };
      });
    const error = await send().catch((e: unknown) => e);
    expectNothingSigned(error);
    expect((error as Error).message).toMatch(/Nothing was sent/);
  });

  it("is refused unsigned: the node's parameters are another network's", async () => {
    mockParams.mockReturnValue({ ...mockParams(), genesisHash: bytes });
    const error = await send().catch((e: unknown) => e);
    expectNothingSigned(error);
    expect((error as Error).message).toMatch(/Nothing was sent/);
  });
});

describe('the fee', () => {
  it('is signed when it is the one shown', async () => {
    const { message } = await send({ maxFee: 1000n });
    expect(submitted().txn.fee).toBe(1000n);
    expect(message.fee).toBe(1000);
  });

  it('signs the base fee plus the note surcharge for 600 text bytes', async () => {
    const sendTransaction = jest.spyOn(TransactionService, 'sendTransaction');
    const { message } = await send({ content: 'é'.repeat(300), maxFee: 1033n });
    const { txn } = submitted();
    expect(txn.note.length).toBe(1347);
    expect(txn.fee).toBe(1033n);
    expect(message.fee).toBe(1033);
    expect(sendTransaction.mock.calls[0][0].payForNoteSize).toBe(true);
  });

  it('refuses to sign a long message when only the base fee was approved', async () => {
    const error = await send({ content: 'é'.repeat(300), maxFee: 1000n }).catch(
      (e: unknown) => e
    );
    expectNothingSigned(error);
    expect(error).toBeInstanceOf(MessageFeeChangedError);
    expect((error as MessageFeeChangedError).fee).toBe(1033n);
  });

  it('is refused, and given, when it is one more than the one shown', async () => {
    const error = await send({ maxFee: 999n }).catch((e: unknown) => e);
    expectNothingSigned(error);
    expect(error).toBeInstanceOf(MessageFeeChangedError);
    expect((error as MessageFeeChangedError).fee).toBe(1000n);
  });

  it('is the minimum before a message is known, then exact, when it is per byte', async () => {
    mockParams.mockReturnValue({ ...mockParams(), fee: 10n });
    const shown = await messagingService.getMessageFee(ME.addr);
    expect(shown).toEqual({ fee: 1000n, minFee: 1000n });
    const error = await send({ maxFee: shown.fee }).catch((e: unknown) => e);
    expectNothingSigned(error);

    const { fee } = error as MessageFeeChangedError;
    expect(fee).toBeGreaterThan(shown.fee);
    const { message } = await send({ maxFee: fee });
    expect(submitted().txn.fee).toBe(fee);
    expect(message.fee).toBe(Number(fee));
  });

  it('is not known when the network parameters could not be read', async () => {
    mockParams.mockImplementation(() => {
      throw new Error('offline');
    });
    await expect(messagingService.getMessageFee(ME.addr)).rejects.toThrow();
  });
});

it('takes nothing else from the request', async () => {
  const sendTransaction = jest.spyOn(TransactionService, 'sendTransaction');
  const beforeSign = jest.fn();
  await send({
    amount: 5,
    to: OTHER.toString(),
    rekeyTo: OTHER.toString(),
    closeRemainderTo: OTHER.toString(),
    note: 'mine',
    assetId: 7,
    contractId: 7,
    networkId: 'algorand-mainnet',
    preparedGroup: { transactions: [], txnBytes: [] },
    transaction: {},
    allowPostQuantum: false,
    beforeSign,
  });

  const { txn } = submitted();
  expect(txn.sender.toString()).toBe(ME.addr);
  expect(txn.payment?.receiver.toString()).toBe(FRIEND.addr);
  expect(txn.payment?.amount).toBe(0n);
  expect(txn.payment?.closeRemainderTo).toBeUndefined();
  expect(txn.rekeyTo).toBeUndefined();
  expect(read(txn).content).toBe('hello');
  expect(beforeSign).not.toHaveBeenCalled();
  const [params, , , , options] = sendTransaction.mock.calls[0];
  expect(Object.keys(params).sort()).toEqual(
    [
      'amount',
      'assetType',
      'from',
      'networkId',
      'note',
      'payForNoteSize',
      'to',
    ].sort()
  );
  expect(options).toEqual({
    allowPostQuantum: true,
    beforeSign: expect.any(Function),
  });
});

it.each([
  ['a native post-quantum account', () => falcon.address, false],
  ['an account rekeyed to a post-quantum key', () => ME.addr, true],
])('sends from %s with a Falcon signature', async (_name, from, isRekeyed) => {
  mockRekeyInfo.mockImplementation(async (address: string) =>
    isRekeyed && address === ME.addr
      ? { isRekeyed: true, authAddress: falcon.address }
      : { isRekeyed: false }
  );
  const senderAddress = from();
  const quote = await messagingService.getMessageFee(senderAddress);
  expect(quote).toEqual({ fee: 3000n, minFee: 1000n });

  const { message } = await send({ senderAddress, maxFee: quote.fee });
  const { txn, pqsig, sig, sgnr } = submitted();
  expect(pqsig).toBeDefined();
  expect(sig).toBeUndefined();
  expect(sgnr?.toString()).toBe(isRekeyed ? falcon.address : undefined);
  expect(txn.fee).toBe(3000n);
  expect(message).toMatchObject({
    id: txn.txID(),
    fee: 3000,
    status: 'confirmed',
  });
  const { payload, content } = read(txn);
  expect(content).toBe('hello');
  expect(verifySender(senderAddress, payload)).toBe(true);
});
