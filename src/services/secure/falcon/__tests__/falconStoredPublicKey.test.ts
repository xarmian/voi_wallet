/**
 * The stored Falcon public key is used only after it checks out against its
 * record: storedFalconPublicKey decodes it and returns it only when it is
 * lowercase hex of exactly a Falcon-1024 public key whose canonical address
 * and salt are the record's. Anything else reads as null, never a throw. It is
 * pure JS: no native module and no self-test.
 *
 * SECURITY NOTE: public test vectors only (falconFixtures.ts); never fund them.
 */
let mockNativeLoads = 0;
jest.mock('@algorandfoundation/react-native-falcon', () => {
  mockNativeLoads += 1;
  return {};
});

import {
  falconPublicKeyHex,
  isFalconAvailable,
  storedFalconPublicKey,
} from '../falconKeys';
import { hex, kat } from './falconFixtures';

const [v1, v2] = kat.vectors;
const record = (overrides: Record<string, unknown> = {}) => ({
  address: v1.falconAddress,
  salt: v1.salt,
  falconPublicKey: v1.falconPublicKey,
  ...overrides,
});

describe('storedFalconPublicKey', () => {
  it.each(kat.vectors.map((v) => [v.id, v]))(
    'vector %i: a key that derives the record gives its bytes',
    (_id, v) => {
      const pk = storedFalconPublicKey({
        address: v.falconAddress,
        salt: v.salt,
        falconPublicKey: v.falconPublicKey,
      });
      expect(pk).toBeInstanceOf(Uint8Array);
      expect(pk).toHaveLength(1793);
      expect(hex(pk!)).toBe(v.falconPublicKey);
    }
  );

  it('null for a key that derives another address', () => {
    expect(
      storedFalconPublicKey(record({ address: v2.falconAddress }))
    ).toBeNull();
    expect(
      storedFalconPublicKey(record({ falconPublicKey: v2.falconPublicKey }))
    ).toBeNull();
  });

  it('null for a key whose canonical salt is not the record salt', () => {
    expect(storedFalconPublicKey(record({ salt: v1.salt + 1 }))).toBeNull();
  });

  it.each([
    ['absent', undefined],
    ['empty', ''],
    ['upper-case hex', v1.falconPublicKey.toUpperCase()],
    ['non-hex', `zz${v1.falconPublicKey.slice(2)}`],
    ['odd length', v1.falconPublicKey.slice(1)],
    ['one byte short', v1.falconPublicKey.slice(2)],
    ['one byte long', `${v1.falconPublicKey}00`],
    ['not a string', 42],
    ['an object', { hex: v1.falconPublicKey }],
  ])('null for a key that is %s', (_label, value) => {
    expect(
      storedFalconPublicKey(record({ falconPublicKey: value }) as never)
    ).toBeNull();
  });

  it('never throws, whatever the record holds', () => {
    for (const bad of [
      null,
      undefined,
      {},
      { address: 'not an address', salt: 0, falconPublicKey: '00' },
      record({ address: 'not an address' }),
      record({ salt: 'zero' }),
      record({ address: undefined }),
    ]) {
      expect(() => storedFalconPublicKey(bad as never)).not.toThrow();
      expect(storedFalconPublicKey(bad as never)).toBeNull();
    }
  });

  it('runs without the native module or the self-test', () => {
    expect(storedFalconPublicKey(record())).not.toBeNull();
    expect(isFalconAvailable()).toBe(false);
    expect(mockNativeLoads).toBe(0);
  });
});

describe('falconPublicKeyHex', () => {
  it('is the lowercase hex the check reads back', () => {
    const bytes = storedFalconPublicKey(record())!;
    expect(falconPublicKeyHex(bytes)).toBe(v1.falconPublicKey);
  });
});
