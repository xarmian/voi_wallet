// AccountSecureStorage.checkPin tells a wrong secret from a stored credential
// that could not be read. Only a secret that was compared with the stored one
// counts toward the lockout; a failed read never does, and never clears it.
//
// SECURITY NOTE: PINs here are throwaway test strings.

jest.mock('@/platform', () => {
  const nodeCrypto = require('crypto');
  const { memoryPlatform } = require('@/__tests__/fixtures/memoryPlatform');
  return {
    ...memoryPlatform,
    // Plain, so that restoring a spy on it brings back the real read.
    secureStorage: {
      ...memoryPlatform.secureStorage,
      getItem: (key: string) => memoryPlatform.secureStorage.getItem(key),
    },
    crypto: {
      getRandomBytes: async (n: number) =>
        Uint8Array.from(nodeCrypto.randomBytes(n)),
      sha256: async (input: string) =>
        nodeCrypto.createHash('sha256').update(input).digest('hex'),
    },
    deviceId: { getDeviceId: async () => 'check-pin-test-device' },
  };
});
jest.mock('@/services/messaging/keyDerivation', () => ({
  clearMessagingKeyCache: jest.fn(),
}));

import { memoryStores } from '@/__tests__/fixtures/memoryPlatform';
import * as platform from '@/platform';
import { AccountSecureStorage } from '../AccountSecureStorage';
import { SECURITY_CONFIG } from '../../../config/security';

const { PIN_ATTEMPT_LIMIT } = SECURITY_CONFIG;
const RIGHT = '123456';
const WRONG = '000000';
const PASSPHRASE = 'a throwaway test phrase';
const PIN_KEY = 'voi_wallet_pin';
const SALT_KEY = 'voi_wallet_salt';
const THROTTLE_KEY = 'voi_pin_throttle';

const { secure } = memoryStores;
const internals = AccountSecureStorage as unknown as {
  throttleMirror: unknown;
  hashPin: (pin: string, salt: string, iterations: number) => Promise<string>;
};
const check = (pin: string) => AccountSecureStorage.checkPin(pin);
const throttle = () => AccountSecureStorage.getPinThrottleState();

/** Fails the reads of `key` that `fails` picks, by their number from 1. */
function failReads(key: string, fails: (read: number) => boolean = () => true) {
  let reads = 0;
  return jest
    .spyOn(platform.secureStorage, 'getItem')
    .mockImplementation(async (k: string) => {
      if (k === key && fails(++reads)) throw new Error('keychain unavailable');
      return secure.get(k) ?? null;
    });
}

beforeEach(async () => {
  memoryStores.reset();
  internals.throttleMirror = null;
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  await AccountSecureStorage.storePin(RIGHT);
});
afterEach(() => jest.restoreAllMocks());

/** The right PIN still opens the wallet, and wrong ones still lock at the limit. */
async function expectThrottleIntact() {
  expect(await check(RIGHT)).toBe('verified');
  for (let i = 1; i <= PIN_ATTEMPT_LIMIT; i++) {
    expect((await throttle()).lockedUntil).toBeNull();
    expect(await check(WRONG)).toBe('refused');
    expect((await throttle()).attemptsRemaining).toBe(PIN_ATTEMPT_LIMIT - i);
  }
  expect((await throttle()).lockedUntil).not.toBeNull();
  expect(await check(RIGHT)).toBe('refused');
}

it('verifies the right PIN and clears the count', async () => {
  await check(WRONG);
  expect(await check(RIGHT)).toBe('verified');
  expect(secure.has(THROTTLE_KEY)).toBe(false);
});

it('refuses and counts a wrong PIN', async () => {
  expect(await check(WRONG)).toBe('refused');
  expect(JSON.parse(secure.get(THROTTLE_KEY)!).failCount).toBe(1);
});

it('refuses an entry of the wrong format without counting it', async () => {
  for (const entry of ['', '12', 'abcdef'])
    expect(await check(entry)).toBe('refused');
  expect(secure.has(THROTTLE_KEY)).toBe(false);
});

it('refuses while locked out, with no hash and no further count', async () => {
  for (let i = 0; i < PIN_ATTEMPT_LIMIT; i++) await check(WRONG);
  const record = secure.get(THROTTLE_KEY);
  const hash = jest.spyOn(internals, 'hashPin');
  expect(await check(RIGHT)).toBe('refused');
  expect(await check(WRONG)).toBe('refused');
  expect(hash).not.toHaveBeenCalled();
  expect(secure.get(THROTTLE_KEY)).toBe(record);
});

describe.each([
  ['the credential read fails', () => failReads(PIN_KEY)],
  [
    'the second credential read fails',
    () => failReads(PIN_KEY, (read) => read % 2 === 0),
  ],
])('when %s', (_when, breakReads) => {
  it.each([RIGHT, WRONG])(
    'says so and counts nothing, however often (%s)',
    async (entry) => {
      await check(WRONG);
      await check(WRONG);
      const record = secure.get(THROTTLE_KEY);
      const hash = jest.spyOn(internals, 'hashPin');
      const reads = breakReads();
      for (let i = 0; i < PIN_ATTEMPT_LIMIT; i++) {
        expect(await AccountSecureStorage.verifyPin(entry)).toBe(false);
        expect(await check(entry)).toBe('unreadable');
      }
      expect(hash).not.toHaveBeenCalled();
      expect(secure.get(THROTTLE_KEY)).toBe(record);
      reads.mockRestore();

      expect(await throttle()).toEqual({
        lockedUntil: null,
        attemptsRemaining: PIN_ATTEMPT_LIMIT - 2,
      });
      await expectThrottleIntact();
    }
  );
});

it('counts nothing when the credential is gone by the second read', async () => {
  let reads = 0;
  const spy = jest
    .spyOn(platform.secureStorage, 'getItem')
    .mockImplementation(async (k: string) =>
      k === PIN_KEY && ++reads % 2 === 0 ? null : (secure.get(k) ?? null)
    );
  expect(await check(RIGHT)).toBe('unreadable');
  expect(secure.has(THROTTLE_KEY)).toBe(false);
  spy.mockRestore();
  await expectThrottleIntact();
});

it('is unreadable when no credential is stored', async () => {
  secure.delete(PIN_KEY);
  expect(await check(RIGHT)).toBe('unreadable');
  expect(secure.has(THROTTLE_KEY)).toBe(false);
});

it('is unreadable, and counts nothing, when the salt of a legacy credential cannot be read', async () => {
  secure.set(PIN_KEY, await internals.hashPin(RIGHT, 'legacy-salt', 8000));
  secure.set(SALT_KEY, 'legacy-salt');
  const reads = failReads(SALT_KEY);
  for (let i = 0; i < PIN_ATTEMPT_LIMIT; i++)
    expect(await check(RIGHT)).toBe('unreadable');
  expect(secure.has(THROTTLE_KEY)).toBe(false);
  reads.mockRestore();
  await expectThrottleIntact();
});

it('a lockout still refuses when only the second read would fail', async () => {
  for (let i = 0; i < PIN_ATTEMPT_LIMIT; i++) await check(WRONG);
  failReads(PIN_KEY, (read) => read % 2 === 0);
  expect(await check(RIGHT)).toBe('refused');
});

it.each([
  ['verified', true],
  ['refused', false],
  ['unreadable', false],
] as const)('verifyPin answers %s with %s', async (result, valid) => {
  jest.spyOn(AccountSecureStorage, 'checkPin').mockResolvedValue(result);
  expect(await AccountSecureStorage.verifyPin(RIGHT)).toBe(valid);
});

describe('changePin', () => {
  it.each([
    [RIGHT, 'pin', "Couldn't read the stored PIN. Try again in a moment."],
    [
      PASSPHRASE,
      'passphrase',
      "Couldn't read the stored passphrase. Try again in a moment.",
    ],
  ] as const)(
    'with an unreadable credential says so and changes nothing (%#)',
    async (current, kind, text) => {
      secure.clear();
      await AccountSecureStorage.setupPin(current, kind);
      const stored = [...secure];
      const reads = failReads(PIN_KEY);
      const change = AccountSecureStorage.changePin(current, '654321');
      await expect(change).rejects.toThrow(text);
      await expect(change).rejects.not.toThrow('incorrect');
      expect([...secure]).toEqual(stored);
      reads.mockRestore();
      expect(await check(current)).toBe('verified');
    }
  );

  it('with a wrong current PIN still says it is incorrect', async () => {
    await expect(
      AccountSecureStorage.changePin(WRONG, '654321')
    ).rejects.toThrow('Current secret is incorrect');
  });
});
