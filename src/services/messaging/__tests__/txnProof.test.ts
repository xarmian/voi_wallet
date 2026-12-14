import algosdk from 'algosdk';
import { makeAccount } from '@/__tests__/fixtures/algorand';
import * as falcon from '@/services/secure/falcon/falconReady';
import { checkPaymentSignature } from '../txnProof';
import registrations from './fixtures/registrations.json';
import { decodePayment, signedPayment } from './signedPayment';

const owner = makeAccount('proof:owner');
const other = makeAccount('proof:other');
const ed = registrations.find((raw) => raw.signature.sig && raw.group)!;
const pq = registrations.find((raw) => raw.signature.pqsig)!;

afterEach(() => jest.restoreAllMocks());

it.each(registrations)('verifies registration $id', async (raw) => {
  const txn = decodePayment(raw);
  const signer = raw['auth-addr'] ?? raw.sender;
  await expect(checkPaymentSignature(txn, signer)).resolves.toBe('valid');
});

it.each(['note', 'fee', 'group', 'lastValid'] as const)(
  'rejects a changed %s',
  async (field) => {
    const txn = decodePayment(ed);
    if (field === 'note' || field === 'group') txn[field]![0] ^= 1;
    else txn[field] ^= 1n;
    await expect(checkPaymentSignature(txn, txn.sender)).resolves.toBe(
      'invalid'
    );
  }
);

it('checks against the supplied signer even when the indexer names the signing key', async () => {
  const txn = decodePayment(signedPayment(owner.addr, other, 'test'));
  expect(txn.authAddr?.toString()).toBe(other.addr);
  await expect(checkPaymentSignature(txn, owner.addr)).resolves.toBe('invalid');
  await expect(checkPaymentSignature(txn, other.addr)).resolves.toBe('valid');
});

it('rejects a payment signed for another genesis hash', async () => {
  const txn = decodePayment(
    signedPayment(owner.addr, owner, 'test', 1, new Uint8Array(32).fill(8))
  );
  await expect(checkPaymentSignature(txn, owner.addr)).resolves.toBe('invalid');
});

it.each([
  ['before', -1n, 'invalid'],
  ['at the start of', 0n, 'valid'],
  ['at the end of', 200n, 'valid'],
  ['after', 201n, 'invalid'],
] as const)(
  'checks confirmation %s the validity window',
  async (_, offset, result) => {
    const txn = decodePayment(signedPayment(owner.addr, owner, 'test', 10));
    txn.confirmedRound = txn.firstValid + offset;
    await expect(checkPaymentSignature(txn, owner.addr)).resolves.toBe(result);
  }
);

it('does not support multisig', async () => {
  const txn = decodePayment(ed);
  txn.signature = new algosdk.indexerModels.TransactionSignature({
    multisig: new algosdk.indexerModels.TransactionSignatureMultisig({}),
  });
  await expect(checkPaymentSignature(txn, txn.sender)).resolves.toBe(
    'unsupported'
  );
});

it('does not support Falcon when the device cannot verify it', async () => {
  jest.spyOn(falcon, 'whenFalconReady').mockResolvedValue(false);
  const txn = decodePayment(pq);
  await expect(
    checkPaymentSignature(txn, txn.authAddr?.toString() ?? txn.sender)
  ).resolves.toBe('unsupported');
});

it.each(['salt', 'signature', 'signer'] as const)(
  'rejects the wrong Falcon %s',
  async (field) => {
    const txn = decodePayment(pq);
    const proof = txn.signature!.pqsig!;
    if (field === 'salt') proof.salt = proof.salt! ^ 1;
    if (field === 'signature') proof.signature[10] ^= 1;
    const signer =
      field === 'signer'
        ? other.addr
        : (txn.authAddr?.toString() ?? txn.sender);
    await expect(checkPaymentSignature(txn, signer)).resolves.toBe('invalid');
  }
);

it.each([
  { sender: 'bad address' },
  { confirmedRound: undefined },
  { group: new Uint8Array(1) },
  { signature: { sig: new Uint8Array(1) } },
  { signature: { sig: '' } },
  { signature: { pqsig: {} } },
])('returns invalid for malformed fields %#', async (fields) => {
  const txn = Object.assign(decodePayment(ed), fields);
  await expect(checkPaymentSignature(txn, ed.sender)).resolves.toBe('invalid');
});

it('limits a signed payment to a validity window of 1000 rounds', async () => {
  for (const window of [1000, 1001]) {
    const tx = decodePayment(
      signedPayment(owner.addr, owner, 'test', 1, undefined, window)
    );
    expect(await checkPaymentSignature(tx, owner.addr)).toBe(
      window === 1000 ? 'valid' : 'invalid'
    );
  }
});
