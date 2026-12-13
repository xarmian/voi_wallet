/**
 * The chat keys held for an account: which keys are in the ring, when it is
 * complete, and when it is revoked. Storage, the wallet and the two network
 * reads are faked; derivation, key checks and the cache are real.
 */

const mockGetCurrentWallet = jest.fn();
const mockGetPrivateKey = jest.fn();
const mockProbe = jest.fn();
const mockReadAuthAddress = jest.fn();
const mockReadRecords = jest.fn();
const mockFalconReady = jest.fn();

jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: { getCurrentWallet: () => mockGetCurrentWallet() },
}));
jest.mock('@/services/secure/AccountSecureStorage', () => ({
  AccountSecureStorage: {
    getPrivateKey: (...args: unknown[]) => mockGetPrivateKey(...args),
    probeSecretPresenceStrict: (id: string) => mockProbe(id),
  },
}));
jest.mock('@/services/secure/falcon/falconReady', () => ({
  whenFalconReady: () => mockFalconReady(),
}));
jest.mock('@/services/network', () => ({ NetworkService: {} }));
jest.mock('@/services/transactions', () => ({ TransactionService: {} }));
jest.mock('@/services/transactions/pqFees', () => ({}));
jest.mock('@/services/supabase', () => ({ getSupabaseClient: () => null }));
jest.mock('../chatKeyRecords', () => ({
  readAuthAddress: (address: string) => mockReadAuthAddress(address),
  readChatKeyRecords: (address: string) => mockReadRecords(address),
}));

import { randomBytes } from 'crypto';
import { makeAccount } from '@/__tests__/fixtures/algorand';
import { crypto as platformCrypto } from '@/platform';
import { AppLockSignal } from '@/services/secure/appLockState';
import { deriveFalcon } from '@/services/secure/falcon/falconKeys';
import { runFalconSelfTest } from '@/services/secure/falcon/selfTest';
import { AccountType } from '@/types/wallet';
import type { ChatKeyRecords } from '../chatKeyRecords';
import {
  decryptWithRing,
  deriveChatKey,
  sealPrevious,
  type RingKey,
} from '../chatKeys';
import { encryptMessageV2 } from '../crypto';
import messagingService from '../index';
import { clearMessagingKeyCache, deriveSignatureKey } from '../keyDerivation';

const ME = makeAccount('key-ring:me');
const SIGNER = makeAccount('key-ring:signer');
const OTHER = makeAccount('key-ring:other');
const ENTROPY = new Uint8Array(32).fill(9);
let falconAddress: string;

const { STANDARD, REKEYED, WATCH, FALCON } = AccountType;
const account = (id: string, address: string, type: AccountType) => ({
  id,
  address,
  type,
});

const seedOf = (sk: Uint8Array) => sk.slice(0, 32);
const myKey = deriveChatKey(seedOf(ME.sk), 'ed25519', ME.addr);
const myOldKey = deriveSignatureKey(ME.sk, ME.addr);
const signerKey = deriveChatKey(seedOf(SIGNER.sk), 'ed25519', ME.addr);
const pks = (keys: readonly RingKey[]) => keys.map(({ pk }) => pk);
const isZeroed = (bytes: Uint8Array) => bytes.every((byte) => byte === 0);

/** The stored secrets, by account id. Every copy handed out is kept. */
let secrets: Record<string, Uint8Array>;
let handedOut: Uint8Array[];
let records: ChatKeyRecords;
let now: number;

const getKeyRing = (opts?: { refreshRecords?: boolean }) =>
  messagingService.getKeyRing(ME.addr, opts);
const holds = (...accounts: ReturnType<typeof account>[]) =>
  mockGetCurrentWallet.mockResolvedValue({ accounts });
const rekeyTo = (address: string) =>
  mockReadAuthAddress.mockResolvedValue(address);
/** What AuthContext does on a lock. */
const lock = () => {
  AppLockSignal.setUnlocked(false);
  clearMessagingKeyCache();
};
/** Register `key`, carrying `prev`, in round `round`. */
async function register(key: RingKey, round: number, prev?: RingKey) {
  const at = { round, intra: 0, txId: `TX${round}`, pk: key.pk };
  records.v1.unshift(at);
  records.v3.unshift({
    ...at,
    m: 'ed25519',
    auth: ME.addr,
    prev: prev && (await sealPrevious(prev.secretKey, key.secretKey)),
  });
}

beforeAll(async () => {
  await runFalconSelfTest();
  falconAddress = deriveFalcon(ENTROPY).address;
});
beforeEach(() => {
  jest
    .spyOn(platformCrypto, 'getRandomBytes')
    .mockImplementation(async (n) => new Uint8Array(randomBytes(n)));
  now = 1_000_000;
  jest.spyOn(Date, 'now').mockImplementation(() => now);
  AppLockSignal.setUnlocked(true);
  clearMessagingKeyCache();
  secrets = { me: ME.sk, signer: SIGNER.sk, falcon: ENTROPY };
  handedOut = [];
  records = { v1: [], v3: [] };
  mockGetPrivateKey.mockImplementation(async (id: string) => {
    if (!secrets[id]) throw new Error('unreadable');
    const copy = secrets[id].slice();
    handedOut.push(copy);
    return copy;
  });
  mockProbe.mockResolvedValue(true);
  mockFalconReady.mockResolvedValue(true);
  mockReadRecords.mockImplementation(async () => records);
  rekeyTo(ME.addr);
  holds(account('me', ME.addr, STANDARD));
});
afterEach(() => {
  expect(handedOut.every(isZeroed)).toBe(true);
  jest.restoreAllMocks();
});

describe('the keys in a ring', () => {
  it.each([
    {
      name: 'a standard account',
      auth: () => ME.addr,
      accounts: () => [account('me', ME.addr, STANDARD)],
      current: () => myKey,
      previous: [myOldKey],
    },
    {
      name: 'a rekeyed account',
      auth: () => SIGNER.addr,
      accounts: () => [
        account('me', ME.addr, REKEYED),
        account('signer', SIGNER.addr, STANDARD),
      ],
      current: () => signerKey,
      previous: [myOldKey],
    },
    {
      name: 'a watch account whose auth key is here',
      auth: () => SIGNER.addr,
      accounts: () => [
        account('me', ME.addr, WATCH),
        account('signer', SIGNER.addr, STANDARD),
      ],
      current: () => signerKey,
      previous: [],
    },
    {
      name: 'an account upgraded to a post-quantum key',
      auth: () => falconAddress,
      accounts: () => [
        account('me', ME.addr, REKEYED),
        account('falcon', falconAddress, FALCON),
      ],
      current: () => deriveChatKey(ENTROPY, 'falcon1024', ME.addr),
      previous: [myOldKey],
    },
  ])('are right for $name', async ({ auth, accounts, current, previous }) => {
    rekeyTo(auth());
    holds(...accounts());
    const ring = await getKeyRing();
    expect(ring.current).toEqual(current());
    expect(pks(ring.previous)).toEqual(pks(previous));
    expect(ring).toMatchObject({
      accountAddress: ME.addr,
      authAddress: auth(),
      complete: true,
      revoked: false,
    });
  });

  it('are right for a native post-quantum account', async () => {
    rekeyTo(falconAddress);
    holds(account('falcon', falconAddress, FALCON));
    const ring = await messagingService.getKeyRing(falconAddress);
    expect(ring.current.pk).toBe(
      deriveChatKey(ENTROPY, 'falcon1024', falconAddress).pk
    );
    expect(ring).toMatchObject({ scheme: 'falcon1024', previous: [] });
  });

  it('include what the records carry, and say which are registered', async () => {
    const older = deriveChatKey(seedOf(OTHER.sk), 'ed25519', ME.addr);
    await register(older, 1);
    await register(myKey, 2, older);
    const ring = await getKeyRing();
    expect(pks(ring.previous)).toEqual([older.pk, myOldKey.pk]);
    expect(ring.registered).toEqual(new Set([older.pk, myKey.pk]));
    expect(ring.complete).toBe(true);
  });

  it('are complete without a previous key that can never be recovered', async () => {
    const lost = deriveChatKey(seedOf(OTHER.sk), 'ed25519', ME.addr);
    const lostToo = deriveChatKey(seedOf(SIGNER.sk), 'ed25519', OTHER.addr);
    await register(lostToo, 1);
    await register(lost, 2, lostToo); // carried, but under a key not held
    await register(myKey, 3); // carries nothing
    const ring = await getKeyRing();
    expect(pks(ring.previous)).toEqual([myOldKey.pk]);
    expect(ring.complete).toBe(true);
  });
});

describe('a key that should not be used', () => {
  const refused = async (message: string, reads: number) => {
    await expect(getKeyRing()).rejects.toThrow(message);
    expect(mockGetPrivateKey).toHaveBeenCalledTimes(reads);
    expect(mockReadRecords).not.toHaveBeenCalled();
  };

  it('is not derived when the auth address cannot be read', async () => {
    mockReadAuthAddress.mockRejectedValue(new Error('unavailable'));
    await refused('unavailable', 0);
  });

  it('is not derived when the auth key is not in the wallet', async () => {
    rekeyTo(OTHER.addr);
    await refused("isn't here", 0);
  });

  it('is not derived from a stored ed25519 key of another address', async () => {
    secrets.me = OTHER.sk;
    await refused("doesn't match", 1);
  });

  it('is not derived from Falcon before its self-test has passed, or from the wrong entropy', async () => {
    rekeyTo(falconAddress);
    holds(
      account('me', ME.addr, REKEYED),
      account('falcon', falconAddress, FALCON)
    );
    mockFalconReady.mockResolvedValueOnce(false);
    await refused("can't use post-quantum", 0);
    secrets.falcon = new Uint8Array(32).fill(8);
    await refused("doesn't match", 1);
  });

  it('is left out when it is only the old one that does not match', async () => {
    rekeyTo(SIGNER.addr);
    holds(
      account('me', ME.addr, REKEYED),
      account('signer', SIGNER.addr, STANDARD)
    );
    secrets.me = OTHER.sk;
    expect(await getKeyRing()).toMatchObject({ previous: [], complete: true });
  });
});

describe('a ring that may lack keys', () => {
  it('still reads with the old key when the records cannot be read, and tries them again after a minute', async () => {
    mockReadRecords.mockRejectedValue(new Error('down'));
    const ring = await getKeyRing();
    expect(ring.complete).toBe(false);
    const sent = await encryptMessageV2('hello', OTHER.pk, myOldKey.publicKey);
    expect(decryptWithRing(sent, ring)).toBe('hello');

    now += 59_000;
    expect((await getKeyRing()).complete).toBe(false);
    expect(mockReadRecords).toHaveBeenCalledTimes(1);

    now += 1_000;
    mockReadRecords.mockResolvedValue(records);
    expect((await getKeyRing()).complete).toBe(true);
    // What was tried with the first ring was still tried with too few keys.
    expect(ring.complete).toBe(false);
  });

  it('does not wait long for the records, and uses a late answer', async () => {
    jest.useFakeTimers({ doNotFake: ['Date'] });
    try {
      let answer!: (value: ChatKeyRecords) => void;
      mockReadRecords.mockReturnValue(new Promise((r) => (answer = r)));
      const first = getKeyRing();
      await jest.advanceTimersByTimeAsync(3_000);
      expect((await first).complete).toBe(false);
      answer(records);
      await jest.advanceTimersByTimeAsync(0);
      expect((await getKeyRing()).complete).toBe(true);
      expect(mockReadRecords).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it.each([
    ['cannot be read', () => delete secrets.me],
    ['may be here', () => mockProbe.mockRejectedValueOnce(new Error('failed'))],
  ])('is incomplete while the old key %s', async (_name, fail) => {
    rekeyTo(SIGNER.addr);
    holds(
      account('me', ME.addr, REKEYED),
      account('signer', SIGNER.addr, STANDARD)
    );
    fail();
    const ring = await getKeyRing();
    expect(ring).toMatchObject({ previous: [], complete: false });
    secrets.me = ME.sk;
    now += 60_000;
    expect((await getKeyRing()).complete).toBe(true);
  });

  it('is incomplete while the auth address cannot be read', async () => {
    const { current } = await getKeyRing();
    mockReadAuthAddress.mockRejectedValueOnce(new Error('unavailable'));
    const ring = await getKeyRing();
    expect(ring).toMatchObject({ complete: false, revoked: false });
    expect(ring.current).toBe(current);
    expect((await getKeyRing()).complete).toBe(true);
  });
});

describe('a held ring', () => {
  it('is used again without reading a key or the records', async () => {
    const { current } = await getKeyRing();
    now += 29 * 60_000;
    expect((await getKeyRing()).current).toBe(current);
    expect(mockGetPrivateKey).toHaveBeenCalledTimes(1);
    expect(mockReadRecords).toHaveBeenCalledTimes(1);
  });

  it('gains a key when the records are read again, and is incomplete if that fails', async () => {
    const older = deriveChatKey(seedOf(OTHER.sk), 'ed25519', ME.addr);
    const before = await getKeyRing();
    await register(older, 1);
    await register(myKey, 2, older);
    const after = await getKeyRing({ refreshRecords: true });
    expect(pks(after.previous)).toEqual([older.pk, myOldKey.pk]);
    expect(pks(before.previous)).toEqual([myOldKey.pk]);
    mockReadRecords.mockRejectedValueOnce(new Error('down'));
    expect((await getKeyRing({ refreshRecords: true })).complete).toBe(false);
  });

  it('is shared by calls that overlap', async () => {
    const [a, b] = await Promise.all([getKeyRing(), getKeyRing()]);
    expect(a.current).toBe(b.current);
    expect([a.revoked, b.revoked]).toEqual([false, false]);
  });

  it.each([
    ['a lock', lock],
    ['clearing the account', () => messagingService.clearKeyCache(ME.addr)],
    ['clearing every account', () => messagingService.clearKeyCache()],
    [
      'a rekey',
      async () => {
        rekeyTo(SIGNER.addr);
        holds(
          account('me', ME.addr, REKEYED),
          account('signer', SIGNER.addr, STANDARD)
        );
        expect((await getKeyRing()).current.pk).toBe(signerKey.pk);
      },
    ],
    [
      'its time limit',
      async () => {
        now += 30 * 60_000;
        expect((await getKeyRing()).revoked).toBe(false);
      },
    ],
  ])('is revoked and every secret zeroed by %s', async (_name, end) => {
    const older = deriveChatKey(seedOf(OTHER.sk), 'ed25519', ME.addr);
    await register(older, 1);
    await register(myKey, 2, older);
    const ring = await getKeyRing();
    const keys = [ring.current, ...ring.previous];
    expect(keys).toHaveLength(3);
    await end();
    expect(ring.revoked).toBe(true);
    expect(keys.every(({ secretKey }) => isZeroed(secretKey))).toBe(true);
  });
});

describe('a lock while a ring is derived', () => {
  const unlock = () => AppLockSignal.setUnlocked(true);
  const keepsNothing = async () => {
    unlock();
    const reads = mockGetPrivateKey.mock.calls.length;
    expect((await getKeyRing()).revoked).toBe(false);
    expect(mockGetPrivateKey.mock.calls.length).toBeGreaterThan(reads);
  };
  /** Run `during` in the middle of the next key read. */
  const duringKeyRead = (during: () => void) =>
    mockGetPrivateKey.mockImplementationOnce(async () => {
      const key = ME.sk.slice();
      handedOut.push(key);
      during();
      return key;
    });

  it.each([
    ['a lock', lock],
    ['the lock signal alone', () => AppLockSignal.setUnlocked(false)],
    ['a lock and an unlock', () => (lock(), unlock())],
  ])('returns a revoked ring after %s, and keeps nothing', async (_n, go) => {
    duringKeyRead(go);
    const ring = await getKeyRing();
    expect(ring.revoked).toBe(true);
    expect(
      [ring.current, ...ring.previous].every((key) => isZeroed(key.secretKey))
    ).toBe(true);
    expect(mockReadRecords).not.toHaveBeenCalled();
    await keepsNothing();
  });

  it('reads no key once locked', async () => {
    mockReadAuthAddress.mockImplementationOnce(async () => {
      lock();
      return ME.addr;
    });
    await expect(getKeyRing()).rejects.toThrow('locked');
    expect(mockGetPrivateKey).not.toHaveBeenCalled();
    await keepsNothing();
  });

  it('is seen when it comes while the records are read', async () => {
    const older = deriveChatKey(seedOf(OTHER.sk), 'ed25519', ME.addr);
    await register(older, 1);
    await register(myKey, 2, older);
    mockReadRecords.mockImplementationOnce(async () => {
      lock();
      return records;
    });
    const ring = await getKeyRing();
    expect(ring).toMatchObject({ revoked: true, complete: false });
    expect(isZeroed(ring.current.secretKey)).toBe(true);
    await keepsNothing();
  });
});
