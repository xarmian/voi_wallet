/**
 * Behaviour of the Falcon signing core: what the raw signer receives, the
 * sgnr / salt rules, the output self-check, input validation and zeroing.
 */
import algosdk from 'algosdk';
import * as falconNative from '@algorandfoundation/react-native-falcon';
import {
  FalconEntropyLengthError,
  FalconSelfCheckError,
  deriveFalcon,
  falconEntropyControls,
  signWithEntropy,
} from '../falconKeys';
import { runFalconSelfTest } from '../selfTest';
import {
  GO_ALGORAND_ADDRESS,
  GO_ALGORAND_ENTROPY,
  entropyOf,
  fromHex,
  hex,
  kat,
  rekeyTxn,
  sha256Hex,
  vectorTxn,
} from './falconFixtures';

const F1 = algosdk.FALCON_1024_SCHEME;
const [v1, v2, v3, v4] = kat.vectors;

const isZero = (b: Uint8Array) => b.length > 0 && b.every((x) => x === 0);

type KeyPair = { publicKey: Uint8Array; privateKey: Uint8Array };

/** Wraps the backend's generateKey and keeps the seed and secret it handled. */
function captureKeygen() {
  const seeds: Uint8Array[] = [];
  const secrets: Uint8Array[] = [];
  const orig = falconNative.falcon1024.generateKey;
  const spy = jest
    .spyOn(falconNative.falcon1024, 'generateKey')
    .mockImplementation((seed?: Uint8Array): KeyPair => {
      const kp = orig(seed);
      seeds.push(seed!);
      secrets.push(kp.privateKey);
      return kp;
    });
  return { seeds, secrets, spy };
}

beforeAll(async () => {
  await expect(runFalconSelfTest()).resolves.toMatchObject({ ok: true });
});
afterEach(() => jest.restoreAllMocks());

describe('raw signer input', () => {
  it('signs exactly "TX" || msgpack(txn), once', async () => {
    const seen: Uint8Array[] = [];
    const orig = falconNative.falcon1024.signCompressed;
    jest
      .spyOn(falconNative.falcon1024, 'signCompressed')
      .mockImplementation((sk: Uint8Array, msg: Uint8Array) => {
        seen.push(msg.slice());
        return orig(sk, msg);
      });
    const txn = vectorTxn(v2);

    await signWithEntropy(entropyOf(v2), txn);

    const tx = new TextEncoder().encode('TX');
    const expected = new Uint8Array([...tx, ...txn.toByte()]);
    expect(seen).toHaveLength(1);
    expect(hex(seen[0])).toBe(hex(expected));
    expect(hex(seen[0])).toBe(hex(txn.bytesToSign()));
  });
});

describe('sgnr and salt', () => {
  it('omits sgnr when the sender is the Falcon address', async () => {
    const stxn = algosdk.decodeSignedTransaction(
      await signWithEntropy(entropyOf(v1), vectorTxn(v1))
    );
    expect(stxn.sgnr).toBeUndefined();
  });

  it('sets sgnr to the Falcon address for a rekeyed sender', async () => {
    const txn = rekeyTxn(v1);
    expect(txn.txID()).toBe(v1.rekey!.txid);

    const stxn = algosdk.decodeSignedTransaction(
      await signWithEntropy(entropyOf(v1), txn)
    );
    expect(stxn.txn.sender.toString()).toBe(v1.ed25519Address);
    expect(stxn.sgnr?.toString()).toBe(v1.rekey!.sgnr);
    expect(stxn.sgnr?.toString()).toBe(v1.falconAddress);
    expect(sha256Hex(stxn.pqsig!.sig)).toBe(v1.rekey!.sigSha256);
  });

  it('carries the canonical salt and the Falcon-1024 scheme', async () => {
    const stxn = algosdk.decodeSignedTransaction(
      await signWithEntropy(entropyOf(v4), vectorTxn(v4))
    );
    expect(stxn.pqsig!.slt).toBe(2);
    expect(algosdk.addressFromPQKey(F1, stxn.pqsig!.pk).salt).toBe(2);
    expect(hex(stxn.pqsig!.sch)).toBe(hex(F1));
  });
});

describe('tampering', () => {
  it('a flipped signature byte or a flipped message byte fails verification', async () => {
    const txn = vectorTxn(v3);
    const stxn = algosdk.decodeSignedTransaction(
      await signWithEntropy(entropyOf(v3), txn)
    );
    const { pk, sig } = stxn.pqsig!;
    const msg = txn.bytesToSign();
    expect(falconNative.falcon1024.verifyCompressed(pk, sig, msg)).toBe(true);

    const badSig = sig.slice();
    badSig[badSig.length - 1] ^= 1;
    expect(() =>
      falconNative.falcon1024.verifyCompressed(pk, badSig, msg)
    ).toThrow(falconNative.VerificationError);

    const badMsg = msg.slice();
    badMsg[badMsg.length - 1] ^= 1;
    expect(() =>
      falconNative.falcon1024.verifyCompressed(pk, sig, badMsg)
    ).toThrow(falconNative.VerificationError);
  });

  it('rejects with FalconSelfCheckError when the native signature is bad, and still zeroes', async () => {
    const keys = captureKeygen();
    const orig = falconNative.falcon1024.signCompressed;
    jest
      .spyOn(falconNative.falcon1024, 'signCompressed')
      .mockImplementation((sk: Uint8Array, msg: Uint8Array) => {
        const sig = orig(sk, msg);
        sig[sig.length - 1] ^= 1;
        return sig;
      });

    const err = await signWithEntropy(entropyOf(v2), vectorTxn(v2)).catch(
      (e: unknown) => e
    );
    expect(err).toBeInstanceOf(FalconSelfCheckError);
    expect((err as FalconSelfCheckError).check).toBe('verify');
    expect(keys.seeds).toHaveLength(1);
    expect(isZero(keys.seeds[0])).toBe(true);
    expect(isZero(keys.secrets[0])).toBe(true);
  });
});

describe('entropy length', () => {
  it.each([[0], [31], [33], [64]])(
    'rejects %i-byte entropy before keygen',
    async (n) => {
      const keys = captureKeygen();
      const e = new Uint8Array(n).fill(7);
      expect(() => deriveFalcon(e)).toThrow(FalconEntropyLengthError);
      expect(() => deriveFalcon(e)).toThrow(`got ${n} bytes`);
      await expect(signWithEntropy(e, vectorTxn(v2))).rejects.toBeInstanceOf(
        FalconEntropyLengthError
      );
      expect(falconEntropyControls(e, GO_ALGORAND_ADDRESS)).toBe(false);
      expect(keys.spy).not.toHaveBeenCalled();
    }
  );
});

describe('entropy type', () => {
  it.each([
    ['a 32-character string', 'x'.repeat(32), 'got string'],
    [
      'a 32-element number[]',
      Array.from({ length: 32 }, (_, i) => i + 1),
      'got object',
    ],
  ])('rejects %s before keygen', async (_label, input, got) => {
    const keys = captureKeygen();
    const e = input as unknown as Uint8Array;
    expect(() => deriveFalcon(e)).toThrow(FalconEntropyLengthError);
    expect(() => deriveFalcon(e)).toThrow(
      `must be a 32-byte Uint8Array, ${got}`
    );
    await expect(signWithEntropy(e, vectorTxn(v2))).rejects.toBeInstanceOf(
      FalconEntropyLengthError
    );
    expect(falconEntropyControls(e, GO_ALGORAND_ADDRESS)).toBe(false);
    expect(keys.spy).not.toHaveBeenCalled();
  });

  it('accepts a Buffer, which is a Uint8Array', () => {
    const e = Buffer.from(GO_ALGORAND_ENTROPY);
    expect(deriveFalcon(e).address).toBe(GO_ALGORAND_ADDRESS);
  });
});

describe('output self-check branches', () => {
  type Decoded = algosdk.SignedTransaction;

  /** Lets the real decode run, then hands selfCheck `tweak(decoded)`. */
  function tamperDecoded(tweak: (d: Decoded) => unknown) {
    const orig = algosdk.decodeSignedTransaction;
    jest
      .spyOn(algosdk, 'decodeSignedTransaction')
      .mockImplementation((b: Uint8Array) => tweak(orig(b)) as Decoded);
  }

  async function failedCheck(txn = vectorTxn(v2)) {
    const keys = captureKeygen();
    const err = await signWithEntropy(entropyOf(v2), txn).catch(
      (e: unknown) => e
    );
    expect(err).toBeInstanceOf(FalconSelfCheckError);
    expect(isZero(keys.secrets[0])).toBe(true);
    return (err as FalconSelfCheckError).check;
  }

  it('decode: the output does not decode', async () => {
    jest.spyOn(algosdk, 'decodeSignedTransaction').mockImplementation(() => {
      throw new Error('bad msgpack');
    });
    expect(await failedCheck()).toBe('decode');
  });

  it('decode: the output carries no pqsig', async () => {
    tamperDecoded((d) => ({ ...d, pqsig: undefined }));
    expect(await failedCheck()).toBe('decode');
  });

  it('scheme: the pqsig scheme is not Falcon-1024', async () => {
    tamperDecoded((d) => ({
      ...d,
      pqsig: { ...d.pqsig!, sch: new Uint8Array([0x66, 0x32]) },
    }));
    expect(await failedCheck()).toBe('scheme');
  });

  it('salt: the pqsig salt is not the canonical salt', async () => {
    tamperDecoded((d) => ({
      ...d,
      pqsig: { ...d.pqsig!, slt: d.pqsig!.slt + 1 },
    }));
    expect(await failedCheck()).toBe('salt');
  });

  it('address: the pqsig public key derives another address', async () => {
    // The salt stays v2's canonical one, so only the address check can fail.
    const otherPk = fromHex(v3.falconPublicKey);
    tamperDecoded((d) => ({ ...d, pqsig: { ...d.pqsig!, pk: otherPk } }));
    expect(await failedCheck()).toBe('address');
  });

  it('sgnr: sgnr is set although the sender is the Falcon address', async () => {
    tamperDecoded((d) => ({ ...d, sgnr: d.txn.sender }));
    expect(await failedCheck()).toBe('sgnr');
  });

  it('sgnr: sgnr is missing for a rekeyed sender', async () => {
    tamperDecoded((d) => ({ ...d, sgnr: undefined }));
    expect(await failedCheck(rekeyTxn(v2))).toBe('sgnr');
  });

  it('txid: the decoded transaction is not the one signed', async () => {
    const changed = vectorTxn({
      ...v2,
      txn: { ...v2.txn, amount: v2.txn.amount + 1 },
    });
    expect(changed.txID()).not.toBe(vectorTxn(v2).txID());
    tamperDecoded((d) => ({ ...d, txn: changed }));
    expect(await failedCheck()).toBe('txid');
  });
});

describe('zeroing', () => {
  it('zeroes the keygen seed and secret key after deriveFalcon', () => {
    const keys = captureKeygen();
    const d = deriveFalcon(entropyOf(v3));
    expect(keys.seeds).toHaveLength(1);
    expect(isZero(keys.seeds[0])).toBe(true);
    expect(isZero(keys.secrets[0])).toBe(true);
    expect(isZero(d.publicKey)).toBe(false);
  });

  it('zeroes the keygen seed and secret key after signWithEntropy', async () => {
    const keys = captureKeygen();
    await signWithEntropy(entropyOf(v3), vectorTxn(v3));
    expect(keys.seeds).toHaveLength(1);
    expect(isZero(keys.seeds[0])).toBe(true);
    expect(isZero(keys.secrets[0])).toBe(true);
  });

  it("leaves the caller's entropy untouched", () => {
    const e = entropyOf(v3);
    deriveFalcon(e);
    expect(hex(e)).toBe(v3.ed25519Seed);
  });
});

describe('falconEntropyControls', () => {
  it('is true for the entropy that derives the address', () => {
    expect(
      falconEntropyControls(GO_ALGORAND_ENTROPY, GO_ALGORAND_ADDRESS)
    ).toBe(true);
  });

  it('is false for another address', () => {
    expect(falconEntropyControls(GO_ALGORAND_ENTROPY, v3.falconAddress)).toBe(
      false
    );
  });

  it("is false for the same entropy's ed25519 address", () => {
    expect(falconEntropyControls(entropyOf(v2), v2.ed25519Address)).toBe(false);
  });
});

describe('before the self-test has passed', () => {
  it('deriveFalcon, signWithEntropy and falconEntropyControls throw FalconUnavailableError', async () => {
    await jest.isolateModulesAsync(async () => {
      const fresh = require('../falconKeys') as typeof import('../falconKeys');
      expect(fresh.isFalconAvailable()).toBe(false);
      expect(() => fresh.deriveFalcon(GO_ALGORAND_ENTROPY)).toThrow(
        fresh.FalconUnavailableError
      );
      await expect(
        fresh.signWithEntropy(GO_ALGORAND_ENTROPY, vectorTxn(v2))
      ).rejects.toBeInstanceOf(fresh.FalconUnavailableError);
      expect(() =>
        fresh.falconEntropyControls(GO_ALGORAND_ENTROPY, GO_ALGORAND_ADDRESS)
      ).toThrow(fresh.FalconUnavailableError);
      // A wrong length is still a plain "does not control".
      expect(
        fresh.falconEntropyControls(new Uint8Array(31), GO_ALGORAND_ADDRESS)
      ).toBe(false);
    });
  });
});
