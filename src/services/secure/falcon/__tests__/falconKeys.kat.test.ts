/**
 * Known-answer tests for the Falcon-1024 core, byte-exact against the
 * go-algorand cross-checked fixtures (see falconFixtures.ts). The jest backend
 * is @algorandfoundation/falcon-wasm, the same deterministic C code as the
 * native module.
 */
import algosdk from 'algosdk';
import * as falconNative from '@algorandfoundation/react-native-falcon';
import { deriveFalcon, signWithEntropy } from '../falconKeys';
import { runFalconSelfTest } from '../selfTest';
import {
  CHAIN_FILES,
  GO_ALGORAND_ADDRESS,
  GO_ALGORAND_ENTROPY,
  chainTxn,
  entropyOf,
  fromB64,
  hex,
  indexerTxn,
  kat,
  sha256Hex,
  vectorTxn,
} from './falconFixtures';

const F1 = algosdk.FALCON_1024_SCHEME;

beforeAll(async () => {
  await expect(runFalconSelfTest()).resolves.toMatchObject({ ok: true });
});
afterEach(() => jest.restoreAllMocks());

describe('deriveFalcon known answers', () => {
  it.each(kat.vectors.map((v) => [v.id, v]))(
    'vector %i gives the fixture address, salt and public key',
    (_id, v) => {
      const d = deriveFalcon(entropyOf(v));
      expect(d.address).toBe(v.falconAddress);
      expect(d.salt).toBe(v.salt);
      expect(sha256Hex(d.publicKey)).toBe(v.falconPublicKeySha256);
      expect(hex(d.publicKey)).toBe(v.falconPublicKey);
    }
  );

  it('covers canonical salts 0, 5, 0 and 2', () => {
    expect(kat.vectors.map((v) => v.salt)).toEqual([0, 5, 0, 2]);
  });

  it('gives the go-algorand published vector (entropy 0x01..0x20)', () => {
    const d = deriveFalcon(GO_ALGORAND_ENTROPY);
    expect(d.address).toBe(GO_ALGORAND_ADDRESS);
    expect(d.salt).toBe(5);
    expect(kat.published[0].expected).toBe(GO_ALGORAND_ADDRESS);
    expect(kat.published[0].salt).toBe(5);
  });
});

describe('PQ keygen seed', () => {
  it('the scheme bytes are ASCII "f1"', () => {
    expect(hex(F1)).toBe(hex(new TextEncoder().encode('f1')));
    expect(kat.scheme).toBe('f1');
  });

  const seedCases: [string, Uint8Array][] = [
    ...kat.vectors.map((v): [string, Uint8Array] => [
      `vector ${v.id}`,
      entropyOf(v),
    ]),
    ['go-algorand vector', GO_ALGORAND_ENTROPY],
  ];

  it.each(seedCases)(
    '%s: the seed handed to keygen equals algosdk pq25WordMnemonicToSeed',
    (_name, e) => {
      const seen: string[] = [];
      const orig = falconNative.falcon1024.generateKey;
      jest
        .spyOn(falconNative.falcon1024, 'generateKey')
        .mockImplementation((seed?: Uint8Array) => {
          seen.push(hex(seed!));
          return orig(seed);
        });

      deriveFalcon(e);

      const reference = algosdk.pq25WordMnemonicToSeed(
        algosdk.mnemonicFromSeed(e),
        F1
      );
      expect(seen).toEqual([hex(reference)]);
      const v = kat.vectors.find((x) => x.ed25519Seed === hex(e));
      if (v) expect(seen[0]).toBe(v.pqSeed);
    }
  );
});

describe('on-chain transactions', () => {
  it.each(CHAIN_FILES.map((f) => [f]))(
    '%s rebuilds to its on-chain txid and its signature verifies',
    (file) => {
      const t = chainTxn(file);
      const expected = kat.chain.find((c) => c.file === file)!;
      const p = t.signature.pqsig;
      const pk = fromB64(p['public-key']);
      const sig = fromB64(p.signature);

      expect(t['tx-type']).toBe('pay');
      expect(t.fee).toBe(3000);
      const txn = indexerTxn(t);
      expect(txn.txID()).toBe(t.id);
      expect(txn.txID()).toBe(expected.txid);

      const { address, salt } = algosdk.addressFromPQKey(F1, pk);
      expect(address.toString()).toBe(t.sender);
      expect(salt).toBe(p.salt ?? 0);
      expect(salt).toBe(expected.onChainSalt);

      expect(
        falconNative.falcon1024.verifyCompressed(pk, sig, txn.bytesToSign())
      ).toBe(true);
    }
  );
});

describe('signWithEntropy known answers', () => {
  it.each(kat.vectors.map((v) => [v.id, v]))(
    'vector %i signs to the fixture signature and txid',
    async (_id, v) => {
      const txn = vectorTxn(v);
      expect(txn.txID()).toBe(v.txn.txid);
      expect(hex(txn.bytesToSign())).toBe(v.txn.bytesToSign);

      const stxn = algosdk.decodeSignedTransaction(
        await signWithEntropy(entropyOf(v), txn)
      );
      expect(stxn.txn.txID()).toBe(v.txn.txid);
      expect(stxn.pqsig).toBeDefined();
      expect(stxn.pqsig!.slt).toBe(v.txn.pqsig.slt);
      expect(sha256Hex(stxn.pqsig!.sig)).toBe(v.txn.pqsig.sigSha256);
      if (v.txn.pqsig.sigHex) {
        expect(hex(stxn.pqsig!.sig)).toBe(v.txn.pqsig.sigHex);
      }
    }
  );
});
