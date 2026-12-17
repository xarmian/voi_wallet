import { chain } from '../groups/__tests__/reads';
import { a, b, chat, payment } from '../groups/__tests__/fixtures';
import algosdk from 'algosdk';
import nacl from 'tweetnacl';
import { AccountType } from '@/types/wallet';
import { setActiveNetworkResolver } from '@/services/network/activeNetwork';
import { messagingNetworkId } from '../messagingNetwork';
import { KEY_REGISTRATION_PREFIX_V3 } from '../chatKeyRecords';
import { authSignedMessage } from '../../ledger/authRequest';
import { clearMessagingKeyCache } from '../keyDerivation';
import { LedgerChatKeyLockedError } from '../ledgerChatKey';
import messaging from '../index';

const mockAccounts = [
  {
    address: a.addr,
    type: AccountType.LEDGER,
    deviceId: 'dev',
    derivationIndex: 3,
  },
];
const mockRead = jest.fn();
const mockSign = jest.fn();
const mockAwaited = jest.fn();
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: {
    getCurrentWallet: async () => ({ accounts: mockAccounts }),
  },
}));
jest.mock('@/services/transactions', () => ({ TransactionService: {} }));
jest.mock('@/services/transactions/pqFees', () => ({
  senderFeeParams: async () => ({
    params: require('../groups/__tests__/proposalFixtures').params,
    scheme: 'ed25519',
    quote: { perByte: 0n },
  }),
}));
jest.mock('../registration', () => ({
  ...jest.requireActual('../registration'),
  awaitedRegistration: () => mockAwaited(),
}));
jest.mock('@/services/secure/keyManager', () => ({
  SecureKeyManager: {
    signLedgerChatAuth: (...args: unknown[]) => mockSign(...args),
  },
}));
jest.mock('../ledgerChatKeyCache', () => ({
  readLedgerChatKey: (...args: unknown[]) => mockRead(...args),
  hasLedgerChatKey: async (...args: unknown[]) => !!(await mockRead(...args)),
  ledgerChatKeyGeneration: () => 0,
  writeLedgerChatKey: async () => {},
}));
beforeEach(() => {
  setActiveNetworkResolver(messagingNetworkId);
  clearMessagingKeyCache();
  mockAccounts.splice(0, mockAccounts.length, {
    address: a.addr,
    type: AccountType.LEDGER,
    deviceId: 'dev',
    derivationIndex: 3,
  });
  mockRead.mockReset().mockResolvedValue(null);
  mockSign.mockImplementation(async (_, r) =>
    nacl.sign.detached(authSignedMessage(r.data, r.authData), a.sk)
  );
  mockAwaited.mockReset();
});
it('uses a cached Ledger key without asking the device', async () => {
  mockRead.mockResolvedValue(chat(4));
  const ring = await messaging.getKeyRing(a.addr);
  expect(ring.current.pk).toBe(chat(4).pk);
  expect(ring.scheme).toBe('ed25519');
  expect(mockSign).not.toHaveBeenCalled();
});
it('never prompts in background or registration reads', async () => {
  await expect(messaging.getKeyRing(a.addr)).rejects.toBeInstanceOf(
    LedgerChatKeyLockedError
  );
  await expect(messaging.getOwnChatKeyStatus(a.addr)).rejects.toThrow();
  await expect(messaging.prepareRegistration(a.addr)).rejects.toThrow();
  expect(mockSign).not.toHaveBeenCalled();
});
it('coalesces taps and holds the ring even without a persistent cache', async () => {
  expect(await messaging.isLedgerChatKeyLocked(a.addr)).toBe(true);
  const unlock = () => messaging.unlockLedgerChatKey(a.addr);
  await Promise.all([unlock(), unlock()]);
  const ring = await messaging.getKeyRing(a.addr);
  expect(await messaging.isLedgerChatKeyLocked(a.addr)).toBe(false);
  expect(mockSign).toHaveBeenCalledTimes(2);
  clearMessagingKeyCache();
  expect(ring.current.secretKey.some(Boolean)).toBe(false);
  mockAwaited.mockReturnValue({ auth: a.addr, pk: ring.current.pk });
  mockSign.mockClear();
  await unlock();
  expect((await messaging.getKeyRing(a.addr)).current.pk).toBe(ring.current.pk);
  expect(mockSign).toHaveBeenCalledTimes(1);
});
it('publishes the method in the v3 transaction', async () => {
  mockRead.mockResolvedValue(chat(5));
  const result = await messaging.prepareRegistration(a.addr);
  if (result.kind !== 'built') throw Error('Missing transaction');
  const tx = algosdk.decodeUnsignedTransaction(
    algosdk.base64ToBytes(result.built.transactions[1])
  );
  const note = new TextDecoder().decode(tx.note);
  expect(note.startsWith(KEY_REGISTRATION_PREFIX_V3)).toBe(true);
  expect(
    JSON.parse(
      Buffer.from(
        note.slice(KEY_REGISTRATION_PREFIX_V3.length),
        'base64'
      ).toString()
    )
  ).toMatchObject({ m: 'ledger-auth-v1', auth: a.addr, pk: chat(5).pk });
  expect(mockSign).not.toHaveBeenCalled();
});
it('prefers software custody', async () => {
  mockAccounts.push({ ...mockAccounts[0], type: AccountType.STANDARD });
  expect(await messaging.isLedgerChatKeyLocked(a.addr)).toBe(false);
  expect(mockRead).not.toHaveBeenCalled();
});
it.each(['hit', 'miss', 'mismatch'])(
  'recovers earlier Ledger keys only from the cache (%s)',
  async (mode) => {
    mockAccounts.push({ ...mockAccounts[0], address: b.addr });
    const old = chat(8);
    mockRead.mockImplementation(async (_account, auth) =>
      auth === a.addr ? chat(4) : mode === 'miss' ? null : old
    );
    const content = {
      auth: b.addr,
      m: 'ledger-auth-v1',
      pk: mode === 'mismatch' ? chat(7).pk : old.pk,
    };
    chain.push(
      payment(
        KEY_REGISTRATION_PREFIX_V3 +
          Buffer.from(JSON.stringify(content)).toString('base64'),
        a.addr,
        a.addr,
        b
      )
    );
    const ring = await messaging.getKeyRing(a.addr);
    expect(ring.complete).toBe(true);
    expect(ring.previous.map((key) => key.pk)).toEqual(
      mode === 'hit' ? [old.pk] : []
    );
    if (mode === 'mismatch') expect(old.secretKey.some(Boolean)).toBe(false);
    expect(mockSign).not.toHaveBeenCalled();
  }
);
