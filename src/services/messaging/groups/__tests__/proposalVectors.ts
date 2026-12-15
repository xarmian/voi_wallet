import algosdk from 'algosdk';
import nacl from 'tweetnacl';
import { sha512_256 } from '@noble/hashes/sha2';
import { concatBytes as join, utf8ToBytes as utf8 } from '@noble/hashes/utils';

const seed = (n: number) => new Uint8Array(32).fill(n);
const alice = nacl.sign.keyPair.fromSeed(seed(1));
const bob = nacl.sign.keyPair.fromSeed(seed(2));
const signers = [alice, bob].map((k) => algosdk.encodeAddress(k.publicKey));
const group = algosdk.multisigAddress({
  version: 1,
  threshold: 2,
  addrs: signers,
});
const key = seed(5),
  nonce = seed(7).slice(0, 24);
const commit = sha512_256(
  join(utf8('voi-grp-v1-commit'), group.publicKey, key)
);
const list = sha512_256(
  join(
    utf8('voi-grp-v1-list'),
    group.publicKey,
    Uint8Array.of(9),
    utf8('Trip fund'),
    Uint8Array.of(2),
    alice.publicKey,
    alice.publicKey,
    nacl.scalarMult.base(seed(3)),
    bob.publicKey,
    bob.publicKey,
    nacl.scalarMult.base(seed(4))
  )
);
const tx = algosdk.makePaymentTxnWithSuggestedParamsFromObject({
  sender: group,
  receiver: signers[1],
  amount: 1234,
  suggestedParams: {
    flatFee: true,
    fee: 1000,
    minFee: 1000,
    firstValid: 10,
    lastValid: 1010,
    genesisID: 'test',
    genesisHash: seed(3),
  },
});
const raw = tx.toByte(),
  id = tx.rawTxID();
const propose = nacl.sign.detached(tx.bytesToSign(), alice.secretKey);
const approve = nacl.sign.detached(tx.bytesToSign(), bob.secretKey);
export const vectors = [
  {
    body: {
      type: 6,
      proposal: {
        window: 1,
        txns: [raw],
        signatures: [propose],
        description: 'Trip',
      },
    },
    data: join(
      Uint8Array.of(1, 1, raw.length >> 8, raw.length),
      raw,
      propose,
      Uint8Array.of(4),
      utf8('Trip')
    ),
  },
  {
    body: { type: 7, proposalId: id, signatures: [approve] },
    data: join(id, approve),
  },
  {
    body: { type: 8, proposalId: id, reason: 'Later' },
    data: join(id, utf8('Later')),
  },
  { body: { type: 9, proposalId: id }, data: id },
] as const;
export function vector(type: number, data: Uint8Array) {
  const header = Uint8Array.of(type, 0, 0);
  const context = sha512_256(
    join(
      utf8('voi-grp-v1-context'),
      header,
      group.publicKey,
      alice.publicKey,
      commit,
      list
    )
  );
  const sealed = join(nonce, nacl.secretbox(join(context, data), nonce, key));
  return {
    sealed,
    note:
      'voi-grp:v1:' +
      algosdk.bytesToBase64(join(header, commit.slice(0, 16), sealed)),
  };
}
