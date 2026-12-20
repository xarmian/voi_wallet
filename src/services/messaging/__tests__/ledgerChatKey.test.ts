import { chain, search } from '../groups/__tests__/reads';
import { a, b, payment, chat } from '../groups/__tests__/fixtures';
import nacl from 'tweetnacl';
import {
  AccountType,
  LedgerUserRejectedError,
  type LedgerAccountMetadata,
} from '@/types/wallet';
import { AppLockSignal } from '@/services/secure/appLockState';
import {
  authSignedMessage,
  buildAuthApdus,
  type LedgerAuthRequest,
} from '../../ledger/authRequest';
import { vectors, hex } from '../../ledger/__tests__/authVectors';
import * as keys from '../chatKeys';
import {
  KEY_REGISTRATION_PREFIX_V3,
  readChatKeyRecords,
} from '../chatKeyRecords';
import { MessagingKeyUnavailableError } from '../keyRegistry';
import {
  buildLedgerChatRequest,
  requestLedgerChatKey,
  LedgerChatKeyMismatchError,
  LedgerNotDeterministicError,
} from '../ledgerChatKey';

const mockSign = jest.fn();
const mockWrite = jest.fn();
const mockAwaited = jest.fn();
jest.mock('@/services/secure/keyManager', () => ({
  SecureKeyManager: {
    signLedgerChatAuth: (...args: unknown[]) => mockSign(...args),
  },
}));
jest.mock('../ledgerChatKeyCache', () => ({
  ledgerChatKeyGeneration: () => 7,
  writeLedgerChatKey: (...args: unknown[]) => mockWrite(...args),
}));
jest.mock('../registration', () => ({
  awaitedRegistration: () => mockAwaited(),
}));

const auth = a.addr;
const ledger = {
  type: AccountType.LEDGER,
  address: auth,
  deviceId: 'dev',
  derivationIndex: 7,
} as LedgerAccountMetadata;
const request = () => requestLedgerChatKey({ account: b.addr, auth, ledger });
it.each(vectors)(
  'binds the exact JSON and wire bytes to $account',
  ({ index, account, apdus, message }) => {
    const signer = vectors[0].account;
    const r = buildLedgerChatRequest(account, {
      ...ledger,
      address: signer,
      derivationIndex: index,
    });
    expect(new TextDecoder().decode(r.data)).toBe(
      `{"account":"${account}","purpose":"Create the Voi Wallet chat key for this account. Approve only in Voi Wallet.","scheme":"ledger-auth-v1","signer":"${signer}"}`
    );
    expect(
      buildAuthApdus(r).map(({ p1, data }) =>
        hex(Uint8Array.of(128, 16, p1, 0, data.length, ...data))
      )
    ).toEqual(apdus);
    expect(hex(authSignedMessage(r.data, r.authData))).toBe(message);
  }
);

let handed: Uint8Array[];
let secret: Uint8Array | undefined;
let pk: string;
let logs: jest.SpyInstance[];
function device(r: LedgerAuthRequest, signer = a) {
  const sig = nacl.sign.detached(
    authSignedMessage(r.data, r.authData),
    signer.sk
  );
  handed.push(sig);
  return sig;
}
function register(value: string, invalid = false) {
  const note =
    KEY_REGISTRATION_PREFIX_V3 +
    Buffer.from(
      JSON.stringify({ auth, m: 'ledger-auth-v1', pk: value })
    ).toString('base64');
  const tx = payment(note, b.addr, b.addr, a);
  if (invalid) tx.signature = payment(note, b.addr, b.addr, b).signature;
  chain.push(tx);
}
beforeEach(() => {
  handed = [];
  secret = undefined;
  mockAwaited.mockReset();
  mockWrite.mockReset().mockResolvedValue(undefined);
  mockSign.mockReset().mockImplementation(async (_, r) => device(r));
  const expected = keys.deriveLedgerChatKey(
    device(buildLedgerChatRequest(b.addr, ledger)),
    b.addr
  );
  pk = expected.pk;
  const derive = keys.deriveLedgerChatKey;
  jest.spyOn(keys, 'deriveLedgerChatKey').mockImplementation((...args) => {
    const key = derive(...args);
    secret = key.secretKey;
    return key;
  });
  handed = [];
  logs = (['log', 'warn', 'error'] as const).map((name) =>
    jest.spyOn(console, name).mockImplementation(() => {})
  );
});
afterEach(() => {
  const output = JSON.stringify(logs.map((spy) => spy.mock.calls));
  jest.restoreAllMocks();
  const sig = device(buildLedgerChatRequest(b.addr, ledger));
  handed.pop();
  for (const bytes of [sig, keys.deriveLedgerChatKey(sig, b.addr).secretKey]) {
    for (const encoded of [
      hex(bytes),
      Buffer.from(bytes).toString('base64'),
      [...bytes].join(','),
    ])
      expect(output.includes(encoded)).toBe(false);
  }
  expect(handed.every((x) => !x.some(Boolean))).toBe(true);
});
async function succeeds(count: number) {
  const key = await request();
  expect(key.pk).toBe(pk);
  expect(mockSign).toHaveBeenCalledTimes(count);
  expect(mockWrite).toHaveBeenCalledWith(b.addr, auth, key.secretKey, 7);
  expect(key.secretKey.some(Boolean)).toBe(true);
  key.secretKey.fill(0);
}
it('requests a repeat approval only for the determinism check', async () => {
  await succeeds(2);
  expect(mockSign.mock.calls[0][3] ?? 'first').toBe('first');
  expect(mockSign.mock.calls[1][3]).toBe('repeat');
});
it('accepts a valid registration with one approval', async () => {
  register(pk);
  await succeeds(1);
});
it('accepts an awaited registration with one approval', async () => {
  mockAwaited.mockReturnValue({ auth, pk });
  await succeeds(1);
});
it('ignores a forged registration naming the Ledger and checks determinism', async () => {
  register(chat(9).pk, true);
  expect((await readChatKeyRecords(b.addr)).v3).toHaveLength(1);
  await succeeds(2);
});
it('keeps the session key when secure storage fails', async () => {
  mockWrite.mockRejectedValueOnce(Error('write failed'));
  await succeeds(2);
});
it.each([
  'rejected',
  'wrong account',
  'mismatch',
  'different answers',
  'locked',
  'records unavailable',
  'locked on second approval',
])('clears all returned buffers when %s', async (failure) => {
  let error: unknown;
  let count = 1;
  switch (failure) {
    case 'rejected':
      count = 2;
      mockSign
        .mockImplementationOnce(async (_, r) => device(r))
        .mockRejectedValueOnce(new LedgerUserRejectedError());
      error = LedgerUserRejectedError;
      break;
    case 'wrong account':
      mockSign.mockImplementationOnce(async (_, r) => device(r, b));
      error = { code: 'LEDGER_WRONG_ACCOUNT' };
      break;
    case 'mismatch':
      register(chat(9).pk);
      error = LedgerChatKeyMismatchError;
      break;
    case 'different answers':
      count = 2;
      mockSign
        .mockImplementationOnce(async (_, r) => device(r))
        .mockImplementationOnce(async (_, r) => device(r, b));
      error = LedgerNotDeterministicError;
      break;
    case 'records unavailable':
      search.mockRejectedValueOnce(Error('offline'));
      error = MessagingKeyUnavailableError;
      break;
    default:
      if (failure === 'locked on second approval') {
        count = 2;
        mockSign.mockImplementationOnce(async (_, r) => device(r));
      }
      mockSign.mockImplementationOnce(async (_, r) => {
        AppLockSignal.setUnlocked(false);
        return device(r);
      });
      error = /locked/;
  }
  const result = request();
  if (failure === 'wrong account') {
    await expect(result).rejects.toMatchObject(error as object);
    expect(search).not.toHaveBeenCalled();
  } else await expect(result).rejects.toThrow(error as RegExp);
  expect(mockSign).toHaveBeenCalledTimes(count);
  expect(mockWrite).not.toHaveBeenCalled();
  const derives = failure !== 'wrong account' && failure !== 'locked';
  expect(keys.deriveLedgerChatKey).toHaveBeenCalledTimes(derives ? 1 : 0);
  if (derives) {
    expect(secret).toBeDefined();
    expect(secret?.some(Boolean)).toBe(false);
  } else {
    expect(secret).toBeUndefined();
  }
});
