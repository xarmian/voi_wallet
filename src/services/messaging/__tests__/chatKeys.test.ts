/**
 * Chat keys derived from an account's auth key: derivation, sealing the
 * previous secret under the new one, recovering older keys and decrypting with
 * any key the account has held. All secrets here are fixed patterns.
 */

// Every HMAC output is secret. Keep them, to check that each is zeroed.
const mockMacs: Uint8Array[] = [];
jest.mock('@noble/hashes/hmac', () => {
  const actual = jest.requireActual('@noble/hashes/hmac');
  const hmac = (...args: unknown[]) => {
    const mac = actual.hmac(...args);
    mockMacs.push(mac);
    return mac;
  };
  return { ...actual, hmac: Object.assign(hmac, actual.hmac) };
});

import { randomBytes } from 'crypto';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import nacl from 'tweetnacl';
import { encodeBase64 } from 'tweetnacl-util';
import { crypto as platformCrypto } from '@/platform';
import type { ChatKeyRecords, V1Record, V3Record } from '../chatKeyRecords';
import {
  decryptWithRing,
  deriveChatKey,
  isEarlier,
  openPrevious,
  recoverPrevious,
  sealPrevious,
  type ChatKeyScheme,
  type KeyRing,
  type RingKey,
} from '../chatKeys';
import { decryptMessageV2, encryptMessageV2 } from '../crypto';

const ACCOUNT_1 = 'AEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEA5RCDXMI';
const ACCOUNT_2 = 'AIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBMXPWWNQ';
const SECRET = Uint8Array.from({ length: 32 }, (_, i) => i);
const bytes = (value: number, length = 32) =>
  new Uint8Array(length).fill(value);
const isZeroed = (b: Uint8Array) => b.every((byte) => byte === 0);

beforeEach(() => {
  mockMacs.length = 0;
  // The expo-crypto mock returns zeros, so nonces would repeat.
  jest
    .spyOn(platformCrypto, 'getRandomBytes')
    .mockImplementation(async (n) => new Uint8Array(randomBytes(n)));
});
afterEach(() => jest.restoreAllMocks());

describe('deriveChatKey', () => {
  // Computed with Node's crypto.hkdfSync and its X25519 key objects, not with
  // this module.
  const VECTORS: [ChatKeyScheme, string, string, string][] = [
    [
      'ed25519',
      ACCOUNT_1,
      '10dd17c29905246cc7b66cda41c912f33ab838f4c2de2bc825a5383b69d52f69',
      'daa084f7ddfc9394c84b2a59ce0f8efecb0c894060de2b9640608b0bae05e771',
    ],
    [
      'falcon1024',
      ACCOUNT_1,
      '70db26547009443bd8fac36cfc010f771e98a7fd9c14b6c711eb87d57d6ba17a',
      '5054f5e7ee9e8b91c32ca73e14d53abcf5a6281df339265af5cdf5eb5129f44b',
    ],
    [
      'ed25519',
      ACCOUNT_2,
      'e0ac1901347a5fa82a196f6318911c885d2e0edacfee2537bce9db716a476656',
      'b5d2a3ea784fd3b63f79316bc53ab571cbfd31660576cf4201628441d5bb817b',
    ],
    [
      'falcon1024',
      ACCOUNT_2,
      'f068bf36a0773c0dc718bb0808f64142581feac71921a3ed844927e33262ce71',
      'b8570a73901c8b85bf6eadf2cbd053f9fbc49d2936645d279c902547d3205145',
    ],
  ];

  it.each(VECTORS)(
    'matches the fixed vector for %s and %s',
    (scheme, account, secretHex, publicHex) => {
      const key = deriveChatKey(SECRET, scheme, account);
      expect(bytesToHex(key.secretKey)).toBe(secretHex);
      expect(bytesToHex(key.publicKey)).toBe(publicHex);
      expect(key.pk).toBe(encodeBase64(hexToBytes(publicHex)));
    }
  );

  it('gives a different key for each scheme and each account', () => {
    const keys = VECTORS.map(
      ([scheme, account]) => deriveChatKey(SECRET, scheme, account).pk
    );
    expect(new Set(keys).size).toBe(4);
  });

  it('refuses a secret of the wrong length, or one already zeroed', () => {
    for (const secret of [bytes(1, 31), bytes(1, 64), bytes(0)])
      expect(() => deriveChatKey(secret, 'ed25519', ACCOUNT_1)).toThrow(
        'secret'
      );
  });

  it('zeroes every intermediate and leaves the input to the caller', () => {
    deriveChatKey(SECRET, 'ed25519', ACCOUNT_1);
    expect(mockMacs).toHaveLength(2);
    expect(mockMacs.every(isZeroed)).toBe(true);
    expect(SECRET[31]).toBe(31);
  });

  it('zeroes the new secret when the public key step fails', () => {
    let secretKey: Uint8Array | undefined;
    jest.spyOn(nacl.scalarMult, 'base').mockImplementationOnce((secret) => {
      secretKey = secret;
      throw new Error('failed');
    });
    expect(() => deriveChatKey(SECRET, 'ed25519', ACCOUNT_1)).toThrow('failed');
    expect(secretKey && isZeroed(secretKey)).toBe(true);
    expect(mockMacs.every(isZeroed)).toBe(true);
  });

  it('opens a message encrypted to the key by the existing code', async () => {
    const key = deriveChatKey(SECRET, 'falcon1024', ACCOUNT_1);
    const payload = await encryptMessageV2('hello', bytes(5), key.publicKey);
    expect(decryptMessageV2(payload, key.secretKey)).toBe('hello');
  });
});

describe('the sealed previous secret', () => {
  const PREV = bytes(7);

  it('opens the fixed vector', () => {
    // Sealed under a key from Node's crypto.hkdfSync with the info label
    // "voi-chat-v3-prev".
    const sealed = {
      n: encodeBase64(bytes(9, 24)),
      c: 'UC3hNdKeuCFq3zgEwWa4uhudT7TPpwfP8yvoZhsjxpqAAnFyF2XTR1CHNVIbNI0b',
    };
    expect(openPrevious(sealed, SECRET)).toEqual(PREV);
  });

  it('round trips, with a new nonce each time', async () => {
    const first = await sealPrevious(PREV, SECRET);
    const second = await sealPrevious(PREV, SECRET);
    expect(openPrevious(first, SECRET)).toEqual(PREV);
    expect(openPrevious(second, SECRET)).toEqual(PREV);
    expect(second.n).not.toBe(first.n);
    expect(second.c).not.toBe(first.c);
  });

  it('does not open with another secret', async () => {
    const sealed = await sealPrevious(PREV, SECRET);
    expect(openPrevious(sealed, bytes(8))).toBeNull();
    expect(openPrevious(sealed, PREV)).toBeNull();
  });

  it('zeroes every intermediate, also when opening fails', async () => {
    const seal = jest.spyOn(nacl, 'secretbox');
    const sealed = await sealPrevious(PREV, SECRET);
    const usedKeys = seal.mock.calls.map(([, , key]) => key);
    seal.mockRestore();

    const open = jest.spyOn(nacl.secretbox, 'open');
    openPrevious(sealed, SECRET);
    openPrevious(sealed, bytes(8));
    openPrevious({ n: 'AA==', c: sealed.c }, SECRET);
    usedKeys.push(...open.mock.calls.map(([, , key]) => key));
    expect(usedKeys).toHaveLength(4);
    expect(usedKeys.every(isZeroed)).toBe(true);
    expect(mockMacs).toHaveLength(8);
    expect(mockMacs.every(isZeroed)).toBe(true);
  });

  it.each([
    ['null', null],
    ['an empty object', {}],
    ['numbers', { n: 1, c: 2 }],
    ['text that is not base64', { n: '!!', c: '??' }],
    ['a short nonce', { n: 'AA==', c: encodeBase64(bytes(1, 48)) }],
    ['a short box', { n: encodeBase64(bytes(9, 24)), c: 'AA==' }],
  ])('is null for %s', (_name, sealed) => {
    expect(openPrevious(sealed as never, SECRET)).toBeNull();
  });

  it('is null when what was sealed is not a 32-byte secret', async () => {
    const short = await sealPrevious(PREV, SECRET);
    // Same key, shorter content: 16 bytes instead of 32.
    const box = jest.spyOn(nacl.secretbox, 'open');
    box.mockReturnValueOnce(bytes(7, 16));
    expect(openPrevious(short, SECRET)).toBeNull();
  });

  it('is null for a secret that is zeroed or has the wrong length', async () => {
    const sealed = await sealPrevious(PREV, SECRET);
    expect(openPrevious(sealed, bytes(0))).toBeNull();
    expect(openPrevious(sealed, bytes(1, 31))).toBeNull();
  });

  it.each(['previous', 'new'])(
    'is refused when the %s secret is zeroed while the nonce is fetched',
    async (which) => {
      const prev = bytes(7);
      const next = bytes(8);
      const sealing = sealPrevious(prev, next);
      (which === 'previous' ? prev : next).fill(0);
      await expect(sealing).rejects.toThrow('secret');
    }
  );
});

describe('isEarlier', () => {
  it('compares rounds first, then the position in the block', () => {
    const at = (round: number, intra: number) => ({ round, intra });
    expect(isEarlier(at(1, 9), at(2, 0))).toBe(true);
    expect(isEarlier(at(2, 0), at(1, 9))).toBe(false);
    expect(isEarlier(at(2, 3), at(2, 4))).toBe(true);
    expect(isEarlier(at(2, 4), at(2, 4))).toBe(false);
  });
});

const keyOf = (value: number): RingKey =>
  deriveChatKey(bytes(value), 'ed25519', ACCOUNT_1);

describe('recoverPrevious', () => {
  /** One registration per step, each carrying the key of the step before. */
  async function chain(keys: RingKey[]): Promise<ChatKeyRecords> {
    const v1: V1Record[] = [];
    const v3: V3Record[] = [];
    for (const [i, { pk, secretKey }] of keys.entries()) {
      const at = { pk, round: i + 1, txId: `TX${i}` };
      const prev = i
        ? await sealPrevious(keys[i - 1].secretKey, secretKey)
        : undefined;
      v1.unshift({ ...at, intra: 0 });
      v3.unshift({ ...at, intra: 1, m: 'ed25519', auth: ACCOUNT_1, prev });
    }
    return { v1, v3 };
  }
  const pks = (keys: readonly RingKey[]) => keys.map((key) => key.pk).sort();

  it('walks back through every earlier key', async () => {
    const [a, b, c] = [keyOf(1), keyOf(2), keyOf(3)];
    const recovered = recoverPrevious([c], await chain([a, b, c]));
    expect(pks(recovered)).toEqual(pks([a, b]));
    for (const key of recovered) {
      const original = key.pk === a.pk ? a : b;
      expect(key.secretKey).toEqual(original.secretKey);
      expect(key.publicKey).toEqual(original.publicKey);
    }
  });

  it('ends, with every key, when an account returns to an old key', async () => {
    const [old, a, b] = [keyOf(1), keyOf(2), keyOf(3)];
    const records = await chain([old, a, b, a]);
    // The newest record leads to b, and only the older one for a leads to old.
    expect(pks(recoverPrevious([a], records))).toEqual(pks([old, b]));
  });

  it('ends when one key is registered twice in a row', async () => {
    const [a, b] = [keyOf(1), keyOf(2)];
    const records = await chain([a, b, b]);
    expect(pks(recoverPrevious([b], records))).toEqual(pks([a]));
  });

  it('starts from every key held, and does not return those', async () => {
    const [a, b, c, d] = [1, 2, 3, 4].map(keyOf);
    const records = await chain([a, b, c, d]);
    records.v3[1].prev = undefined; // c does not carry b
    expect(pks(recoverPrevious([d], records))).toEqual(pks([c]));
    expect(pks(recoverPrevious([d, b], records))).toEqual(pks([a, c]));
  });

  it('skips a secret whose public key was never registered', async () => {
    const [a, b] = [keyOf(1), keyOf(2)];
    const records = await chain([a, b]);
    records.v1 = records.v1.filter(({ pk }) => pk !== a.pk);
    expect(recoverPrevious([b], records)).toEqual([]);
  });

  it('skips a secret registered only after the record carrying it', async () => {
    const [a, b] = [keyOf(1), keyOf(2)];
    const records = await chain([a, b]);
    records.v1 = [{ pk: a.pk, round: 9, intra: 0, txId: 'LATER' }];
    expect(recoverPrevious([b], records)).toEqual([]);
  });

  it('skips a record whose previous secret does not open', async () => {
    const [a, b] = [keyOf(1), keyOf(2)];
    const records = await chain([a, b]);
    records.v3[0].prev = await sealPrevious(a.secretKey, bytes(9));
    expect(recoverPrevious([b], records)).toEqual([]);
  });

  it('zeroes the secrets it opened but does not return', async () => {
    const [a, b] = [keyOf(1), keyOf(2)];
    const records = await chain([a, b]);
    records.v1 = [];
    const open = jest.spyOn(nacl.secretbox, 'open');
    recoverPrevious([b], records);
    const opened = open.mock.results.map(({ value }) => value as Uint8Array);
    expect(opened).toHaveLength(1);
    expect(opened.every(isZeroed)).toBe(true);
  });

  it('zeroes the secrets it found when a later step fails', async () => {
    const [a, b, c] = [keyOf(1), keyOf(2), keyOf(3)];
    const records = await chain([a, b, c]);
    const open = jest.spyOn(nacl.secretbox, 'open');
    const base = nacl.scalarMult.base;
    jest
      .spyOn(nacl.scalarMult, 'base')
      .mockImplementationOnce((secret) => base(secret))
      .mockImplementationOnce(() => {
        throw new Error('failed');
      });
    expect(() => recoverPrevious([c], records)).toThrow('failed');
    const opened = open.mock.results.map(({ value }) => value as Uint8Array);
    expect(opened).toHaveLength(2);
    expect(opened.every(isZeroed)).toBe(true);
  });
});

describe('decryptWithRing', () => {
  const [current, older, oldest, other] = [1, 2, 3, 4].map(keyOf);
  const ring = (changes: Partial<KeyRing> = {}): KeyRing => ({
    accountAddress: ACCOUNT_1,
    authAddress: ACCOUNT_1,
    scheme: 'ed25519',
    current,
    previous: [older, oldest],
    complete: true,
    registered: new Set([current.pk]),
    revoked: false,
    ...changes,
  });
  const messageTo = (key: RingKey) =>
    encryptMessageV2('hello', bytes(5), key.publicKey);

  it('opens a message to the current key or any earlier one', async () => {
    for (const key of [current, older, oldest])
      expect(decryptWithRing(await messageTo(key), ring())).toBe('hello');
  });

  it('is null for a message to a key the ring does not hold', async () => {
    expect(decryptWithRing(await messageTo(other), ring())).toBeNull();
  });

  it('is null for a malformed message', async () => {
    const payload = await messageTo(current);
    expect(decryptWithRing({ ...payload, epk: '!!' }, ring())).toBeNull();
    expect(decryptWithRing({ ...payload, n: 'AA==' }, ring())).toBeNull();
  });

  it('is null once the ring is revoked', async () => {
    const payload = await messageTo(current);
    expect(decryptWithRing(payload, ring({ revoked: true }))).toBeNull();
  });
});
