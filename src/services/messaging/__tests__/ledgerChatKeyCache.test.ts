import { deferred } from '../groups/__tests__/reads';
import { a, b } from '../groups/__tests__/fixtures';
import nacl from 'tweetnacl';
import type { LedgerAccountMetadata } from '@/types/wallet';
import {
  authSignedMessage,
  type LedgerAuthRequest,
} from '../../ledger/authRequest';
import { requestLedgerChatKey } from '../ledgerChatKey';
import { secureStorage } from '@/platform';
import { AccountSecureStorage } from '@/services/secure/AccountSecureStorage';
import type { createTask478Platform } from '../../secure/__tests__/fixtures/task478Platform';
import { SessionKeyVault } from '@/services/secure/SessionKeyVault';
import { AppLockSignal } from '@/services/secure/appLockState';
import { SECURE_LEFTOVER_KEYS } from '@/services/wipe/allowList';
import { runWipeResets } from '@/services/wipe/gate';
import {
  forgetLedgerChatKeys,
  ledgerChatKeyGeneration,
  pruneStaleLedgerChatKeys,
  readLedgerChatKey,
  writeLedgerChatKey,
  hasLedgerChatKey,
} from '../ledgerChatKeyCache';

const mockSign = jest.fn();
jest.mock('@/services/secure/keyManager', () => ({
  SecureKeyManager: {
    signLedgerChatAuth: (...args: unknown[]) => mockSign(...args),
  },
}));
jest.mock('../registration', () => ({ awaitedRegistration: () => undefined }));

jest.mock('@/platform', () => {
  const platform =
    require('../../secure/__tests__/fixtures/task478Platform').createTask478Platform();
  platform.secureStorage.getItem = jest.fn(platform.secureStorage.getItem);
  return platform;
});
jest.mock('react-native-quick-crypto', () => {
  const { pbkdf2, scrypt } = require('crypto');
  return { pbkdf2, scrypt };
});
const platform =
  jest.requireMock<ReturnType<typeof createTask478Platform>>('@/platform');
const mockItems = platform.__secure;
const name = 'voi_ledger_chat_keys';
const pin = '123456';
const nextPin = '654321';
const secret = Uint8Array.from({ length: 32 }, (_, i) => i + 3);
const write = (account = 'a', auth = 'b') =>
  writeLedgerChatKey(account, auth, secret, ledgerChatKeyGeneration(account));
beforeEach(async () => {
  platform.__reset();
  AppLockSignal.setUnlocked(true);
  SessionKeyVault.set(pin, 'pin');
  // Finish unlock cleanup before tests count reads or delay the next one.
  await pruneStaleLedgerChatKeys();
  jest.mocked(secureStorage.getItem).mockClear();
});
afterEach(() => SessionKeyVault.clear());
it('uses a single wrapped item on the secure wipe list', async () => {
  expect(SECURE_LEFTOVER_KEYS[name]).toBeTruthy();
  await write();
  expect([...mockItems.keys()]).toEqual([name]);
  const stored = mockItems.get(name)!;
  expect(JSON.parse(stored)).toMatchObject({
    version: 2,
    deviceBound: false,
    secretSource: 'pin',
  });
  for (const format of ['base64', 'hex'] as const)
    expect(stored.includes(Buffer.from(secret).toString(format))).toBe(false);
  expect((await readLedgerChatKey('a', 'b'))?.secretKey).toEqual(secret);
  expect(await readLedgerChatKey('a', 'c')).toBeNull();
  SessionKeyVault.rotate('9999');
  expect(await readLedgerChatKey('a', 'b')).toBeNull();
});
it('serializes updates and evicts the oldest after twelve entries', async () => {
  await Promise.all(Array.from({ length: 13 }, (_, i) => write(String(i))));
  expect(mockItems.get(name)!.length).toBeLessThan(2048);
  expect(await hasLedgerChatKey('0', 'b')).toBe(false);
  expect(await hasLedgerChatKey('1', 'b')).toBe(true);
  expect(await hasLedgerChatKey('12', 'b')).toBe(true);
}, 60000);
it('forgets every signer of one account only', async () => {
  await Promise.all([write(), write('a', 'c'), write('b')]);
  await forgetLedgerChatKeys('a');
  expect(await hasLedgerChatKey('a', 'b')).toBe(false);
  expect(await hasLedgerChatKey('a', 'c')).toBe(false);
  expect(await hasLedgerChatKey('b', 'b')).toBe(true);
  mockItems.set(name, 'bad envelope');
  await forgetLedgerChatKeys('b');
  expect(mockItems.size).toBe(0);
}, 20000);
it('ignores reads and writes without a vault secret', async () => {
  await write();
  const before = mockItems.get(name);
  SessionKeyVault.clear();
  expect(await readLedgerChatKey('a', 'b')).toBeNull();
  await write('other');
  expect(mockItems.get(name) === before).toBe(true);
});
it('does not write across a wipe', async () => {
  jest.mocked(secureStorage.getItem).mockImplementationOnce(async () => {
    runWipeResets();
    return null;
  });
  await write();
  expect(mockItems.size).toBe(0);
});

async function pendingUnlock() {
  const started = deferred();
  const reply = deferred();
  mockSign.mockImplementation(async (_, request: LedgerAuthRequest) => {
    started.resolve();
    await reply.promise;
    return nacl.sign.detached(
      authSignedMessage(request.data, request.authData),
      a.sk
    );
  });
  const ledger = {
    address: a.addr,
    derivationIndex: 0,
  } as LedgerAccountMetadata;
  const unlock = requestLedgerChatKey({
    account: a.addr,
    auth: a.addr,
    ledger,
  });
  await started.promise;
  return { reply, unlock };
}

it('keeps a late device reply from restoring a forgotten account', async () => {
  await write(b.addr, a.addr);
  const { reply, unlock } = await pendingUnlock();
  await forgetLedgerChatKeys(a.addr);
  const before = mockItems.get(name);
  reply.resolve();
  (await unlock).secretKey.fill(0);
  expect(await hasLedgerChatKey(a.addr, a.addr)).toBe(false);
  expect(await hasLedgerChatKey(b.addr, a.addr)).toBe(true);
  expect(mockItems.get(name) === before).toBe(true);
});

it('removes a leftover cache when setup commits with the vault locked', async () => {
  await write();
  SessionKeyVault.clear();
  expect(mockItems.has(name)).toBe(true);
  await AccountSecureStorage.setupPin(nextPin);
  expect(mockItems.has(name)).toBe(false);
});

describe('Ledger cache across credential changes', () => {
  beforeEach(async () => {
    await AccountSecureStorage.setupPin(pin);
    await write();
    expect(mockItems.has(name)).toBe(true);
  });

  it.each([
    ['pin', nextPin],
    ['passphrase', 'a test passphrase'],
  ] as const)(
    'deletes the cache after changing to a %s',
    async (source, next) => {
      await AccountSecureStorage.changePin(pin, next, source);
      expect(mockItems.has(name)).toBe(false);
    }
  );

  it('retains the cache when the credential write fails', async () => {
    const before = mockItems.get(name);
    platform.__state.fault = (op, key) =>
      op === 'secure.set' && key === 'voi_wallet_pin' ? 'reject' : undefined;
    await expect(
      AccountSecureStorage.changePin(pin, nextPin)
    ).rejects.toThrow();
    expect(mockItems.get(name) === before).toBe(true);
  });

  it('retains the cache across a lock and unlock', async () => {
    const before = mockItems.get(name);
    SessionKeyVault.clear();
    expect(mockItems.get(name) === before).toBe(true);
    SessionKeyVault.set(pin, 'pin');
    expect(await hasLedgerChatKey('a', 'b')).toBe(true);
  });

  it('retries a failed deletion on the next unlock', async () => {
    platform.__state.fault = (op, key) =>
      op === 'secure.delete' && key === name ? 'reject' : undefined;
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await AccountSecureStorage.changePin(pin, nextPin);
      expect(mockItems.has(name)).toBe(true);
      expect(warn).toHaveBeenCalledWith(
        'Ledger chat key cache cleanup failed',
        'Error'
      );
      await pruneStaleLedgerChatKeys();
      expect(mockItems.has(name)).toBe(true);
    } finally {
      warn.mockRestore();
    }
    platform.__state.fault = undefined;
    SessionKeyVault.clear();
    SessionKeyVault.set(nextPin, 'pin');
    await pruneStaleLedgerChatKeys();
    expect(mockItems.has(name)).toBe(false);
  });

  it('removes a cache left by an interrupted PIN change before app unlock', async () => {
    SessionKeyVault.clear();
    AppLockSignal.setUnlocked(false);
    jest.mocked(secureStorage.getItem).mockClear();
    SessionKeyVault.set(nextPin, 'pin');
    await pruneStaleLedgerChatKeys();
    expect(secureStorage.getItem).toHaveBeenCalledTimes(2);
    expect(mockItems.has(name)).toBe(false);
  });

  it('keeps a valid cache byte-identical after pruning on unlock', async () => {
    const before = mockItems.get(name);
    SessionKeyVault.clear();
    SessionKeyVault.set(pin, 'pin');
    await pruneStaleLedgerChatKeys();
    expect(mockItems.get(name) === before).toBe(true);
    expect(await hasLedgerChatKey('a', 'b')).toBe(true);
  });

  it('skips cleanup while the vault is locked', async () => {
    const before = mockItems.get(name);
    SessionKeyVault.clear();
    jest.mocked(secureStorage.getItem).mockClear();
    await pruneStaleLedgerChatKeys();
    expect(secureStorage.getItem).not.toHaveBeenCalled();
    expect(mockItems.get(name) === before).toBe(true);
  });

  it('does not delete a stale cache across a wipe', async () => {
    const before = mockItems.get(name)!;
    mockItems.delete(name);
    SessionKeyVault.rotate(nextPin);
    await pruneStaleLedgerChatKeys();
    mockItems.set(name, before);
    jest.mocked(secureStorage.getItem).mockImplementationOnce(async () => {
      runWipeResets();
      return before;
    });
    await pruneStaleLedgerChatKeys();
    expect(mockItems.get(name) === before).toBe(true);
  });

  it('leaves deletion to the new session if the vault rotates during a read', async () => {
    const before = mockItems.get(name)!;
    const resume = deferred();
    jest
      .mocked(secureStorage.getItem)
      .mockImplementationOnce(async () => {
        SessionKeyVault.rotate(nextPin);
        return before;
      })
      .mockImplementationOnce(async () => {
        await resume.promise;
        return mockItems.get(name) ?? null;
      });
    await pruneStaleLedgerChatKeys();
    try {
      expect(mockItems.get(name) === before).toBe(true);
    } finally {
      resume.resolve();
    }
    await pruneStaleLedgerChatKeys();
    expect(mockItems.has(name)).toBe(false);
  });

  it.each([
    ['a read failure', 'Error'],
    ['invalid JSON', 'SyntaxError'],
  ])(
    'keeps the cache and logs only the error kind for %s',
    async (failure, kind) => {
      if (failure === 'invalid JSON') mockItems.set(name, 'bad envelope');
      else
        jest
          .mocked(secureStorage.getItem)
          .mockRejectedValueOnce(Error('read failed'));
      const before = mockItems.get(name);
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        await pruneStaleLedgerChatKeys();
        expect(mockItems.get(name) === before).toBe(true);
        expect(warn.mock.calls).toEqual([
          ['Ledger chat key cache cleanup failed', kind],
        ]);
      } finally {
        warn.mockRestore();
      }
    }
  );

  it('discards a device reply pending across a PIN change', async () => {
    const { reply, unlock } = await pendingUnlock();
    await AccountSecureStorage.changePin(pin, nextPin);
    platform.__state.writes.length = 0;
    reply.resolve();
    (await unlock).secretKey.fill(0);
    expect(platform.__state.writes.some(({ key }) => key === name)).toBe(false);
    expect(mockItems.has(name)).toBe(false);
  });

  it('logs only the error kind and keeps the new PIN if deletion fails', async () => {
    platform.__state.fault = (op, key) =>
      op === 'secure.delete' && key === name ? 'reject' : undefined;
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await AccountSecureStorage.changePin(pin, nextPin);
      expect(await AccountSecureStorage.verifyPin(nextPin)).toBe(true);
      expect(warn).toHaveBeenCalledWith(
        'Ledger chat key cache deletion failed',
        'Error'
      );
    } finally {
      warn.mockRestore();
    }
  });
});

it('invalidates queued writes immediately for only the forgotten account', async () => {
  const generation = ledgerChatKeyGeneration('a');
  const other = ledgerChatKeyGeneration('b');
  const queued = write('a');
  const forget = forgetLedgerChatKeys('a');
  expect(ledgerChatKeyGeneration('a')).toBe(generation + 1);
  expect(ledgerChatKeyGeneration('b')).toBe(other);
  await Promise.all([queued, forget]);
  expect(secureStorage.getItem).toHaveBeenCalledTimes(1);
  await write('a');
  expect(await hasLedgerChatKey('a', 'b')).toBe(true);
});
