/**
 * Falcon-1024 self-test. Falcon is available only after this has passed in
 * the current process (falconKeys.isFalconAvailable). Nothing runs it at app
 * start: every caller of the Falcon API must await runFalconSelfTest() first,
 * or it gets FalconUnavailableError even on a capable device.
 *
 * It runs once per process and checks the native module against go-algorand's
 * published vector (entropy 0x01..0x20; cmd/algokey/salted_test.go:110-127)
 * and the cross-checked kat-vectors.json values for it: the public key, the
 * canonical address and salt, and a deterministic signature over a fixed
 * payment, which must verify, while a tampered message must not.
 *
 * Every value below is a public test value. It logs one line, pass or fail
 * plus timings, and never key material or error text.
 */
import algosdk from 'algosdk';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { falconSelfTestHooks as hooks } from './falconKeys';

const V2_ENTROPY = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
const V2_PK_SHA256 =
  '21fc9a85bb860b3bedc3ffe89d333ab716da23f82da7b82f82ccbc340c1e2c7b';
const V2_ADDRESS = 'ZEJ4BLG3XWAUUZQGCEDJLYIC6D2NCWHRSX5DJMDPE54PXXR7G3PCQTARXU';
const V2_SALT = 5;
const V2_RECEIVER =
  'PG2VMLUP4ZKPSQDYWEJORKMLU6IB7BJ242K35V7A4OIQXLIESZSCUKNU44';
const V2_GENESIS_ID = 'voimain-v1.0';
const V2_GENESIS_HASH_B64 = 'r20fSQI8gWe/kFZziNonSPCXLwcQmH/nxROvnnueWOk=';
const V2_TXID = 'KEIZJCZIMWPKKD3K2WA2P4PGVGF6ECDEZUNURSOQPMCLINUU5IIA';
const V2_SIG_SHA256 =
  '532495fc4ca4e01deea66c10260b181eb85b1c3b01287c34e5d250b1a4c57fa2';

export interface FalconSelfTestResult {
  ok: boolean;
  keygenMs?: number;
  signMs?: number;
}

const FAILED: FalconSelfTestResult = { ok: false };

function fixtureTxn(): algosdk.Transaction {
  return algosdk.makePaymentTxnWithSuggestedParamsFromObject({
    sender: V2_ADDRESS,
    receiver: V2_RECEIVER,
    amount: 1000,
    suggestedParams: {
      flatFee: true,
      fee: 3000,
      minFee: 1000,
      firstValid: 1000,
      lastValid: 2000,
      genesisID: V2_GENESIS_ID,
      genesisHash: new Uint8Array(Buffer.from(V2_GENESIS_HASH_B64, 'base64')),
    },
  });
}

async function checks(): Promise<FalconSelfTestResult> {
  if (!hooks.nativeLoaded()) return FAILED;

  const derived = hooks.derive(V2_ENTROPY);
  if (
    bytesToHex(sha256(derived.publicKey)) !== V2_PK_SHA256 ||
    derived.address.toString() !== V2_ADDRESS ||
    derived.salt !== V2_SALT
  ) {
    return FAILED;
  }

  const txn = fixtureTxn();
  if (txn.txID() !== V2_TXID) return FAILED;

  // Throws FalconSelfCheckError unless the output verifies and carries the
  // canonical salt, the derived address and no sgnr.
  const signed = await hooks.sign(V2_ENTROPY, txn);
  const pqsig = algosdk.decodeSignedTransaction(signed.stxn).pqsig;
  if (!pqsig || bytesToHex(sha256(pqsig.sig)) !== V2_SIG_SHA256) return FAILED;

  // A verify that accepts anything would make the signing self-check moot.
  const tampered = txn.bytesToSign();
  tampered[tampered.length - 1] ^= 1;
  if (hooks.verify(derived.publicKey, pqsig.sig, tampered)) return FAILED;

  return { ok: true, keygenMs: derived.keygenMs, signMs: signed.signMs };
}

async function execute(): Promise<FalconSelfTestResult> {
  let result: FalconSelfTestResult;
  try {
    result = await checks();
  } catch {
    // The reason is deliberately not logged or kept: it may carry native text.
    result = FAILED;
  }
  hooks.record(result.ok);
  if (result.ok) {
    console.log(
      `Falcon self-test: passed (keygen ${Math.round(result.keygenMs ?? 0)} ms, sign ${Math.round(result.signMs ?? 0)} ms)`
    );
  } else {
    console.warn('Falcon self-test: unavailable');
  }
  return result;
}

let run: Promise<FalconSelfTestResult> | undefined;

/** Runs the Falcon self-test once per process; never rejects. */
export function runFalconSelfTest(): Promise<FalconSelfTestResult> {
  run ??= execute();
  return run;
}
