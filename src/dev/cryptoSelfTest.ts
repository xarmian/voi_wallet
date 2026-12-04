/**
 * Dev-only Hermes crypto parity self-test (FR-374 / PLAN-375 DR-18).
 *
 * WHY: jest runs the crypto vectors under Node, but the app runs on Hermes V1
 * (RN 0.88). A Hermes-specific BigInt, TypedArray, TextEncoder or msgpack
 * regression would otherwise surface only in the device walk. Each vector below
 * runs the real code paths (algosdk, tweetnacl, @noble, bc-ur, the production
 * remote-signer verifier), reduces the output to a sha256 digest and compares it
 * with EXPECTED_DIGESTS. Those digests were produced by the jest run under Node
 * (src/dev/__tests__/cryptoSelfTest.test.ts) and committed, so a PASS on a
 * device means Hermes and Node produced byte-identical output.
 *
 * SAFETY:
 *  - Every key comes from a FIXED PUBLIC seed (`new Uint8Array(32).fill(n)`),
 *    the pattern in src/utils/__tests__/remoteSignerResponseVerification.test.ts,
 *    or is a published public test key (the Falcon vector below).
 *    No user key, mnemonic, SecureStore or src/services/secure code is touched.
 *  - Only `PASS <vector>` / `FAIL <vector>` lines are logged; no output bytes,
 *    digests or error messages are logged.
 *  - Runs only when `__DEV__ && process.env.EXPO_PUBLIC_CRYPTO_SELFTEST === '1'`
 *    (call site: App.tsx), and metro.devOnlyResolver.js replaces this whole
 *    module with an empty one in every dev=false (release) bundle.
 *
 * The marker string below is unique to this module. The DR-18 release check
 * greps exported release bundles for it and requires zero hits.
 */
import algosdk from 'algosdk';
import nacl from 'tweetnacl';
import { sha256 } from '@noble/hashes/sha256';
import { scryptAsync } from '@noble/hashes/scrypt';
import { pbkdf2Async } from '@noble/hashes/pbkdf2';
import { bytesToHex, hexToBytes, utf8ToBytes } from '@noble/hashes/utils';

import { verifyRemoteSignerResponse } from '@/utils/signatureVerification';
import { AnimatedQRService } from '@/services/remoteSigner/animatedQR';

export const CRYPTO_SELFTEST_MARKER = 'VOI_DR18_CRYPTO_SELFTEST';

/**
 * Copies of the production KDF parity KATs (scryptKdf.ts SCRYPT_PARITY_KAT,
 * pbkdf2Kdf.ts PBKDF2_PARITY_KAT). They are copied rather than imported so this
 * module never loads src/services/secure code; the jest test asserts the
 * copies still equal the originals.
 */
export const SCRYPT_KAT = {
  pw: 'voi-scrypt-parity-vector/v1',
  salt: 'voi-parity-salt-0123456789abcdef',
  params: { N: 1024, r: 8, p: 1, dkLen: 32 },
  expectedHex:
    '5679f6ba7791ebc92b0c092b6cf7e632de318fa3a0250dd8753a275bdc6cc6af',
} as const;

export const PBKDF2_KAT = {
  pw: 'voi-pbkdf2-parity-vector/v1',
  saltHex: '0123456789abcdef0123456789abcdef',
  iterations: 1000,
  dkLen: 32,
  expectedHex:
    '20457c536326859d20ce06a6422ecd283dab810e502acc2fd3abd689c916be66',
} as const;

export const VECTOR_NAMES = [
  'seed-address-mnemonic',
  'sign-payment',
  'msgpack-roundtrip',
  'remote-signer-verify',
  'animated-qr-roundtrip',
  'scrypt-kat',
  'pbkdf2-kat',
  'get-random-values-shape',
  'buffer-atob-url',
  'falcon-pq-address',
] as const;

export type VectorName = (typeof VECTOR_NAMES)[number];

/** sha256 digests of each vector's output, produced by jest under Node. */
export const EXPECTED_DIGESTS: Readonly<Record<VectorName, string>> = {
  'seed-address-mnemonic':
    '82bdb8fa4e576c50749f20832b33a78beb8a17cba012afeafbd72a3a9dad828f',
  'sign-payment':
    '4c40507206244ababc26938aee72de66da48f0e75d181a0ed52aa9c77811d50b',
  'msgpack-roundtrip':
    '0c96d094070a73bbea5d47d05882b72e7879379fb80828285c52e750c8cfae29',
  'remote-signer-verify':
    'bacff98749c542a07a9ef2d4fe06e241f4c2fa4cadde9747c1a364ec8d158a65',
  'animated-qr-roundtrip':
    'b6b46eb89cf8eae0491fc1f9b192fa4043d0f3272937d9c3ea176bfa884ef414',
  'scrypt-kat':
    '9366ae175cbc5161900e61fe03e5e29e17c61a2e31d24a98e36757de3e971ab1',
  'pbkdf2-kat':
    'dad014c202658f6f4482c8c395c84af33c2341c3bdccd99c6c47ce7beb6e951a',
  'get-random-values-shape':
    'a72aff5859833c35aaba6a1c6bbdbc70a1b47b2db2ef31e36fd3339b293e27a4',
  'buffer-atob-url':
    'fa82d501ad39de7ec652961d82cddad50e04ee93de1150075ab3a5440b429afa',
  'falcon-pq-address':
    '66ffd6502459b235eed3ccd826a046767a96bc9e6c686611ab517b767274bf87',
};

// ---------------------------------------------------------------------------
// Fixed public fixtures
// ---------------------------------------------------------------------------

interface SeededAccount {
  addr: string;
  sk: Uint8Array;
}

function seededAccount(seedByte: number): SeededAccount {
  const kp = nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(seedByte));
  return { addr: algosdk.encodeAddress(kp.publicKey), sk: kp.secretKey };
}

/**
 * Falcon-1024 public key of go-algorand's published vector (entropy
 * 0x01..0x20, cmd/algokey/salted_test.go:110-127), a public test value. It is
 * embedded rather than generated so this vector needs no native module and
 * never loads src/services/secure code; the jest test pins it to the Falcon
 * known-answer fixture.
 */
export const FALCON_V2_PUBLIC_KEY_HEX = [
  '0a6e60ff8acea9005cd07a37add5f22a2c85210f24758ba6f4461e60fc89112e336d29e0',
  '8ebcf8b814440a5be83d3ae4a70b60fe256a72a26dbd454a42c6e11e9e4da008d15fdfb0',
  '94f448d142bbb82d1c8b0c2e2d9ff246f52aca5a9314fa44f28fb4843a7b24544f63aded',
  '4d9521d658556abb38e49c2413457cc60b6741b215a3133402997a6906c26b019f4cd1f8',
  'a6855dc635f006223649335c4aead33d9236076a5bb6b1a3227ab081fa322d792214f3c0',
  '7bac8ba0157c45c76391a0b1abf9089f9ebf0870b9e4a798a4e84e23470fc8460d0e0211',
  'a7081e4cf780abaf197bb6fc362b524487d683763413de904e0b4afb9b5875448e1491d7',
  '5779de779123afad62e9425a0510298f6afc73179d623f29a28075cb26614c9cd9e70636',
  '8254f57b17ec0d3dce27a7c6cee6aa35d6842ce0378994f628b71f8c1e8eac9618e2294f',
  '78619a21a91e9dbaaaa421d97d84da70e8cb8f4d5eae80e7e60bc28535d5aaf8ab0d5196',
  '14c3bcc4458b42f2e36e8c6eb6353f9b6d98eb55ce5390ba030e92f6a3cb41c5b9bdfdec',
  '92ed8aea4101758544491d839da4f8e2d56670c4d4b7b2825d0c5c58818b1a970fa58636',
  '96c30a73b5dff0365a539df6f7942ace931cae8e64d6ca0da4e164b9bcc9c76a22c00107',
  '83131b79bba4cbee44158938a966840b5fa25f62da0ec355065279db27e989a540e88c53',
  '488995d396d62d234308c7d2da4c7655f2e92607c02a9844518a51ed486c46bd2a1ac3bf',
  'a7a28bb662cc4e9a09d57025998748106122666c3525c1f9249da2593d418ff123094a60',
  'fd04a6b98c44793a6fa2af15cc77e17130908d0d94387a568c6671b30db43b664d197661',
  '039044acc1b32ce6fb0c19b50d5454bb69672a3859a3915ed96a3766cda8045567673cbe',
  '9a144bda3abc56d010e4bb3594e4e72f555bb47e250b588e0f96464b855a83cf5a48227a',
  '05a22fb4822fc7bcd4d785012c877c8c0b67d579db5241bf9ead49eac6808d2e7a68c302',
  '591eaa668817d907df11311714af23031411d5f9e9d9a761e11a4012dcf88fde6cebba97',
  'ffa642ce1b5a8dbfb97abe77d0ec820f09a4fbf4d63540317fbac016d8706e4fc0088d87',
  '37b6df598486d09d259c981ea640574a9bd2e24f36500e0b317cef397a7275b41d4bd053',
  '954fb1ed01a8aa650394b21fac1a28fb8b906c8e19e07551b3d5f9a5a696047c49273ba8',
  'b256204945aafa7e27fa064e7a11f1249191f6929ec3f803db80a7eee6a8c9a9287f0ee8',
  '769a1e3b72497101a1534b19b053008cd7b1a3626d03ef2dac364ecef05f88aa1c3487a8',
  '19aa265ece6b2a7f2611a030b939630c8ca2da3b36e566131d64a431a9ebdabb36e4e7df',
  '53ff51fe0145919b7ea58daf70d0cafe7bd4582a35955869a2e1a8b766548c32b3a0c4d3',
  'b986fcfb07a1633fb2002037ba07da4e010b182486485474247572ab1a03deb0637d173e',
  '7b7e4fa281608071b164e04eddbb89eac7e1ed1c2d632e6071ff9c2764b49866db11af24',
  '441e57f5d96881f5437611d2c526809f7a5ea3fe256a0db49dce6055faacd6a45621b8dd',
  '2650d44c1b67d04268c2dae716852aa5accbea4006b5527bc34220fa0a39ab4d3f5d3dbd',
  'f2f0a7836dca12d1805d0120f88da62dec0c72a2f7898b2479aceedf9526d47703a8bca5',
  '24128d07f67f568069cc6fbc7210b1c4b598a22f35234079a0900bfa91e1609abd1a49d0',
  '81f74c81a5c4b59fff9d294f92b7010b4a1850f12e1fb0a9fdd10a9d49c985c85697592e',
  '8a7fbe35b7045a474f06cac3868bb6a2660b00685f5240b8fac3560544affda9a67cc7ef',
  '47ad17d13d5c409e1ccb06bbecff65391fe5aad277849149d65ed137225161347a8bf90b',
  '605ac7cd84a260292d3210d9acb66e2285df260e9ba06534a4ccd46fba8c8a5913ae02b6',
  '7bb388591995552e20a153261e042fa5a51ca798d9caf4a45c42bc126f0162e75a5df8ed',
  'f04ced1e5081d8d747163ea13682a2d708e7544c9fe6318a987de582baff804b3a857918',
  '6dd542aa826b8a8d6878841e340b48463c76983f519a0f2b6ecaa26941903d201e869854',
  '04478b10dc2a8f8c7e122c46e3ab9a6c58e6c5c1fda18ab4c6612acb12306c56dc84dedb',
  '867ed48d1390c6f48c8441d09d88982e640e81af9b7805b5ef4aa9831f8a1d7c7a22e4a2',
  '663257db1417f2b3b494b8e48f5527c2b73662d223b2f16159a1695345ca20d1a943db8e',
  'ae522aa218846201560b720b9831fca7f6e957393272aac88a075c7b38f509b0157d1915',
  '0295ff1b72101c08487beff2595665b541182b722ea94060e3945b665e59a697fda2056e',
  '54de4e859c96ae19604ad826de017b8c6df641d8358b34145f18f0859020a4bdad183824',
  'f8efbb5591efa91a89509d69de9885eaee43122018a7891d55f00f181ddb0b2eac357b31',
  '45f3248c40475acb561ad21783b9cce2442c867656053fbeba6b25da1de6674465a60d43',
  '7444858025eedcd96a96fd232de10b1ca0a1b5f81995858d7f110eaaf8',
].join('');
const FALCON_V2_ADDRESS =
  'ZEJ4BLG3XWAUUZQGCEDJLYIC6D2NCWHRSX5DJMDPE54PXXR7G3PCQTARXU';
const FALCON_V2_SALT = 5;

const GENESIS_HASH = new Uint8Array(32).fill(42);
// Above 2^53, so the msgpack and signing paths must carry a real BigInt.
const PAYMENT_AMOUNT = BigInt('9007199254740993');

function suggestedParams(): algosdk.SuggestedParams {
  return {
    fee: 1000,
    minFee: 1000,
    firstValid: 1000,
    lastValid: 2000,
    genesisID: 'voi-test-v1',
    genesisHash: GENESIS_HASH,
    flatFee: true,
  };
}

function payment(
  sender: string,
  receiver: string,
  amount: bigint
): algosdk.Transaction {
  return algosdk.makePaymentTxnWithSuggestedParamsFromObject({
    sender,
    receiver,
    amount,
    note: utf8ToBytes('dr-18 self-test'),
    suggestedParams: suggestedParams(),
  });
}

const b64 = (u: Uint8Array): string => Buffer.from(u).toString('base64');

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function check(condition: boolean): void {
  if (!condition) {
    throw new Error('self-test invariant failed');
  }
}

// ---------------------------------------------------------------------------
// Vectors: each returns the bytes or text whose sha256 is compared
// ---------------------------------------------------------------------------

function seedAddressMnemonic(): string {
  const a = seededAccount(1);
  const mnemonic = algosdk.secretKeyToMnemonic(a.sk);
  const restored = algosdk.mnemonicToSecretKey(mnemonic);
  check(restored.addr.toString() === a.addr);
  check(bytesEqual(restored.sk, a.sk));
  return `${a.addr}|${mnemonic}|${bytesToHex(restored.sk)}`;
}

function signPayment(): string {
  const a = seededAccount(1);
  const b = seededAccount(8);
  const signed = algosdk.signTransaction(
    payment(a.addr, b.addr, PAYMENT_AMOUNT),
    a.sk
  );
  return `${signed.txID}|${bytesToHex(signed.blob)}`;
}

function msgpackRoundtrip(): string {
  const a = seededAccount(1);
  const b = seededAccount(8);
  const txn = payment(a.addr, b.addr, PAYMENT_AMOUNT);

  const unsigned = algosdk.encodeUnsignedTransaction(txn);
  const decoded = algosdk.decodeUnsignedTransaction(unsigned);
  check(decoded.payment?.amount === PAYMENT_AMOUNT);
  check(decoded.txID() === txn.txID());
  const reencoded = algosdk.encodeUnsignedTransaction(decoded);
  check(bytesEqual(reencoded, unsigned));

  const blob = txn.signTxn(a.sk);
  const stxn = algosdk.decodeSignedTransaction(blob);
  check(stxn.txn.payment?.amount === PAYMENT_AMOUNT);
  const reblob = algosdk.encodeMsgpack(stxn);
  check(bytesEqual(reblob, blob));

  return `${bytesToHex(unsigned)}|${bytesToHex(reblob)}`;
}

async function remoteSignerVerify(): Promise<string> {
  const x = seededAccount(1); // paired remote signer
  const y = seededAccount(8); // receiver
  const w = seededAccount(9); // wrong key
  const requested = payment(x.addr, y.addr, BigInt(1000));
  const substituted = payment(x.addr, y.addr, BigInt(999999));

  const request = {
    txns: [
      {
        i: 0,
        b: b64(algosdk.encodeUnsignedTransaction(requested)),
        s: requested.sender.toString(),
      },
    ],
  };
  const respond = (blob: Uint8Array) => ({
    ok: true as const,
    sigs: [{ i: 0, b: b64(blob) }],
  });
  const deps = {
    resolveExpectedSigner: (sender: string) => sender,
    isPairedRemoteSigner: (address: string) => address === x.addr,
  };

  const valid = await verifyRemoteSignerResponse(
    request,
    respond(requested.signTxn(x.sk)),
    deps
  );
  const contentMismatch = await verifyRemoteSignerResponse(
    request,
    respond(substituted.signTxn(x.sk)),
    deps
  );
  const wrongKey = await verifyRemoteSignerResponse(
    request,
    respond(requested.signTxn(w.sk)),
    deps
  );
  check(valid.valid && !contentMismatch.valid && !wrongKey.valid);
  return `${valid.valid}|${contentMismatch.valid}|${wrongKey.valid}`;
}

function animatedQrRoundtrip(): string {
  const a = seededAccount(1);
  const b = seededAccount(8);
  const unsigned = algosdk.encodeUnsignedTransaction(
    payment(a.addr, b.addr, PAYMENT_AMOUNT)
  );
  // Padded past SINGLE_QR_MAX_BYTES so the multi-frame fountain path runs.
  const payload = JSON.stringify({
    v: 1,
    txn: b64(unsigned),
    pad: 'dr-18'.repeat(300),
  });

  const encoded = AnimatedQRService.encode(payload);
  check(encoded.isAnimated && encoded.frames.length > 1);

  const decoder = AnimatedQRService.createDecoder();
  let data: string | undefined;
  for (const frame of encoded.frames) {
    const state = AnimatedQRService.processFrame(decoder, frame);
    if (state.isComplete) {
      check(state.isSuccess);
      data = state.data;
      break;
    }
  }
  check(data === payload);
  return `${encoded.frames.join('\n')}|${data}`;
}

async function scryptKat(): Promise<string> {
  const out = await scryptAsync(
    utf8ToBytes(SCRYPT_KAT.pw),
    utf8ToBytes(SCRYPT_KAT.salt),
    { ...SCRYPT_KAT.params, maxmem: 256 * 1024 * 1024 }
  );
  const hex = bytesToHex(out);
  check(hex === SCRYPT_KAT.expectedHex);
  return hex;
}

async function pbkdf2Kat(): Promise<string> {
  const out = await pbkdf2Async(
    sha256,
    utf8ToBytes(PBKDF2_KAT.pw),
    hexToBytes(PBKDF2_KAT.saltHex),
    { c: PBKDF2_KAT.iterations, dkLen: PBKDF2_KAT.dkLen }
  );
  const hex = bytesToHex(out);
  check(hex === PBKDF2_KAT.expectedHex);
  return hex;
}

/** Random output can't be hashed, so this reduces the API's SHAPE to text. */
function getRandomValuesShape(): string {
  const parts: string[] = [];
  const typed: [
    string,
    (
      | Uint8Array<ArrayBuffer>
      | Uint16Array<ArrayBuffer>
      | Uint32Array<ArrayBuffer>
      | Int32Array<ArrayBuffer>
    ),
  ][] = [
    ['Uint8Array', new Uint8Array(32)],
    ['Uint16Array', new Uint16Array(16)],
    ['Uint32Array', new Uint32Array(8)],
    ['Int32Array', new Int32Array(8)],
  ];
  for (const [name, arr] of typed) {
    const returned = globalThis.crypto.getRandomValues(arr);
    parts.push(
      `${name}:${arr.length}:${returned === arr}:${arr.some((v) => v !== 0)}`
    );
  }
  const first = globalThis.crypto.getRandomValues(new Uint8Array(32));
  const second = globalThis.crypto.getRandomValues(new Uint8Array(32));
  parts.push(`distinct:${!bytesEqual(first, second)}`);
  return parts.join('|');
}

function bufferAtobUrl(): string {
  const all = new Uint8Array(256);
  for (let i = 0; i < all.length; i++) all[i] = i;

  const buf = Buffer.from(all);
  const asB64 = buf.toString('base64');
  const asHex = buf.toString('hex');
  check(bytesEqual(new Uint8Array(Buffer.from(asB64, 'base64')), all));
  check(bytesEqual(new Uint8Array(Buffer.from(asHex, 'hex')), all));

  const binary = String.fromCharCode(...Array.from(all));
  const viaBtoa = btoa(binary);
  check(viaBtoa === asB64);
  check(atob(viaBtoa) === binary);

  const url = new URL(
    'https://user@example.com:8443/a/b%20c/?amount=1000&note=dr%2D18%20x#frag'
  );
  url.searchParams.append('label', 'voi & co');
  const fields = [
    url.protocol,
    url.username,
    url.hostname,
    url.port,
    url.pathname,
    url.searchParams.get('note'),
    url.hash,
    url.toString(),
  ];
  return `${asB64}|${asHex}|${fields.join('|')}`;
}

/**
 * Post-quantum address derivation through algosdk. The canonical-salt search
 * decodes each candidate as an ed25519 point with BigInt field arithmetic,
 * which is where a Hermes BigInt difference would show.
 */
function falconPqAddress(): string {
  const { address, salt } = algosdk.addressFromPQKey(
    algosdk.FALCON_1024_SCHEME,
    hexToBytes(FALCON_V2_PUBLIC_KEY_HEX)
  );
  check(address.toString() === FALCON_V2_ADDRESS && salt === FALCON_V2_SALT);
  return `${address.toString()}|${salt}`;
}

const VECTORS: Record<VectorName, () => string | Promise<string>> = {
  'seed-address-mnemonic': seedAddressMnemonic,
  'sign-payment': signPayment,
  'msgpack-roundtrip': msgpackRoundtrip,
  'remote-signer-verify': remoteSignerVerify,
  'animated-qr-roundtrip': animatedQrRoundtrip,
  'scrypt-kat': scryptKat,
  'pbkdf2-kat': pbkdf2Kat,
  'get-random-values-shape': getRandomValuesShape,
  'buffer-atob-url': bufferAtobUrl,
  'falcon-pq-address': falconPqAddress,
};

/**
 * Runs one vector and returns the sha256 hex of its output, or null if it threw
 * (an invariant failed). The output itself never leaves this function.
 */
export async function computeVectorDigest(
  name: VectorName
): Promise<string | null> {
  try {
    const output = await VECTORS[name]();
    return bytesToHex(sha256(utf8ToBytes(output)));
  } catch {
    return null;
  }
}

export interface CryptoSelfTestOptions {
  log?: (line: string) => void;
  expected?: Readonly<Record<VectorName, string>>;
}

export interface CryptoSelfTestResult {
  passed: VectorName[];
  failed: VectorName[];
}

/**
 * Runs every vector and logs one `PASS <name>` / `FAIL <name>` line each, then
 * `PASS all` or `FAIL all`. Never rejects.
 */
export async function runCryptoSelfTest(
  options: CryptoSelfTestOptions = {}
): Promise<CryptoSelfTestResult> {
  const log = options.log ?? ((line: string) => console.log(line));
  const expected = options.expected ?? EXPECTED_DIGESTS;
  const result: CryptoSelfTestResult = { passed: [], failed: [] };

  for (const name of VECTOR_NAMES) {
    const digest = await computeVectorDigest(name);
    const ok = digest !== null && digest === expected[name];
    (ok ? result.passed : result.failed).push(name);
    log(`[${CRYPTO_SELFTEST_MARKER}] ${ok ? 'PASS' : 'FAIL'} ${name}`);
  }
  log(
    `[${CRYPTO_SELFTEST_MARKER}] ${result.failed.length === 0 ? 'PASS' : 'FAIL'} all`
  );
  return result;
}
