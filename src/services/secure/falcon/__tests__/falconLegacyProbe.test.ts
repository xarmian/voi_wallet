/**
 * The Pera Wallet 7.1.0 address: that release fed Falcon keygen the raw 32
 * bytes of phrase entropy, with no PQK step. The probe derives that address
 * for a read-only lookup; only the address leaves falconKeys.ts, and the
 * secret key the native module returns is zeroed.
 *
 * SECURITY NOTE: public go-algorand and fixture test values only.
 */
import * as falconNative from '@algorandfoundation/react-native-falcon';
import {
  derivePeraLegacyAddress,
  deriveFalcon,
  falconSelfTestHooks,
  FalconEntropyLengthError,
  FalconUnavailableError,
} from '../falconKeys';
import { runFalconSelfTest } from '../selfTest';
import { entropyOf, kat } from './falconFixtures';

beforeAll(async () => {
  await expect(runFalconSelfTest()).resolves.toMatchObject({ ok: true });
});
afterEach(() => {
  jest.restoreAllMocks();
  falconSelfTestHooks.record(true);
});

function seedWithFirstByte(b: number): Uint8Array {
  const seed = new Uint8Array(32);
  seed[0] = b;
  return seed;
}

describe('derivePeraLegacyAddress', () => {
  it('keygen on the raw entropy, then the canonical address (go-algorand TestCanonicalAddressSalt)', () => {
    expect(derivePeraLegacyAddress(seedWithFirstByte(1))).toBe(
      'GYBWVYVQIQF6CO7BUMG4UQ66DQYHASFOCA2P7PBYOIPKGWUZIBX4KA3TP4'
    );
    expect(derivePeraLegacyAddress(seedWithFirstByte(3))).toBe(
      'KJGJA2DTCQH6LT2I2OH2YO5GIIBFC6JHX5O6UPA5ZZ5ZURFT3LHKMTRCEM'
    );
  });

  it('differs from the canonical post-quantum address of the same entropy', () => {
    for (const v of kat.vectors) {
      const e = entropyOf(v);
      expect(derivePeraLegacyAddress(e)).not.toBe(deriveFalcon(e).address);
    }
  });

  it('hands keygen the entropy itself, with no PQK step', () => {
    const seen: Uint8Array[] = [];
    const orig = falconNative.falcon1024.generateKey;
    jest
      .spyOn(falconNative.falcon1024, 'generateKey')
      .mockImplementation((seed?: Uint8Array) => {
        seen.push(new Uint8Array(seed!));
        return orig(seed);
      });
    const e = entropyOf(kat.vectors[0]);
    derivePeraLegacyAddress(e);
    expect(seen).toEqual([e]);
  });

  it('zeroes the secret key the native module returns', () => {
    const issued: Uint8Array[] = [];
    const orig = falconNative.falcon1024.generateKey;
    jest
      .spyOn(falconNative.falcon1024, 'generateKey')
      .mockImplementation((seed?: Uint8Array) => {
        const pair = orig(seed);
        issued.push(pair.privateKey);
        return pair;
      });
    derivePeraLegacyAddress(seedWithFirstByte(1));
    expect(issued).toHaveLength(1);
    expect(issued[0].length).toBeGreaterThan(0);
    expect(issued[0].every((b) => b === 0)).toBe(true);
  });

  it('zeroes the secret key even when the address step throws', () => {
    const issued: Uint8Array[] = [];
    jest
      .spyOn(falconNative.falcon1024, 'generateKey')
      .mockImplementation(() => {
        const privateKey = new Uint8Array(16).fill(7);
        issued.push(privateKey);
        // No public key makes the address step throw.
        return {
          publicKey: undefined as unknown as Uint8Array,
          privateKey,
        };
      });
    expect(() => derivePeraLegacyAddress(seedWithFirstByte(1))).toThrow();
    expect(issued[0].every((b) => b === 0)).toBe(true);
  });

  it('refuses bad entropy and an unavailable device', () => {
    expect(() => derivePeraLegacyAddress(new Uint8Array(31))).toThrow(
      FalconEntropyLengthError
    );
    falconSelfTestHooks.record(false);
    expect(() => derivePeraLegacyAddress(seedWithFirstByte(1))).toThrow(
      FalconUnavailableError
    );
  });
});
