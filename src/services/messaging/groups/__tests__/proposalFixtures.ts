import type { AcceptedCreate } from '../trust';
import { sha512_256 } from '@noble/hashes/sha2';
import { concatBytes, utf8ToBytes } from '@noble/hashes/utils';
import type { ProposalBody } from '../types';
import { a, b, list, bytes, key, nonce, payment } from './fixtures';
import { messagingNetworkId } from '../../messagingNetwork';
import { getNetworkConfig } from '@/services/network/config';
import nacl from 'tweetnacl';
import algosdk from 'algosdk';

export const signers = list.members.map((m) => m.signer);
export const group = algosdk
  .multisigAddress({ version: 1, threshold: 2, addrs: signers })
  .toString();
const network = getNetworkConfig(messagingNetworkId());
export const params = {
  genesisID: network.genesisId,
  genesisHash: algosdk.base64ToBytes(network.genesisHash),
  fee: 1000n,
  minFee: 1000n,
  flatFee: true,
  firstValid: 20n,
  lastValid: 1020n,
};
export const ctx = { group, ...params };
export const pay = (
  options: Partial<
    Parameters<typeof algosdk.makePaymentTxnWithSuggestedParamsFromObject>[0]
  > = {}
) =>
  algosdk.makePaymentTxnWithSuggestedParamsFromObject({
    sender: group,
    receiver: b.addr,
    amount: 123456789n,
    suggestedParams: params,
    ...options,
  });
export const args = [
  algosdk.ABIMethod.fromSignature(
    'arc200_transfer(address,uint256)bool'
  ).getSelector(),
  b.pk,
  algosdk.ABIType.from('uint256').encode(1n << 132n),
];
export const call = (
  options: Partial<
    Parameters<typeof algosdk.makeApplicationNoOpTxnFromObject>[0]
  > = {}
) =>
  algosdk.makeApplicationNoOpTxnFromObject({
    sender: group,
    appIndex: 42,
    appArgs: args,
    boxes: [{ appIndex: 42, name: bytes(1) }],
    suggestedParams: params,
    ...options,
  });
export const funded = (
  amount = 28500,
  receiver = algosdk.getApplicationAddress(42).toString()
) => algosdk.assignGroupID([pay({ amount, receiver }), call()]);
export const signatures = (txns: algosdk.Transaction[], signer = a) =>
  txns.map((tx) => nacl.sign.detached(tx.bytesToSign(), signer.sk));
export function bodies(txns = [pay()], sender = a) {
  const proposalId = txns[0].rawTxID();
  return [
    {
      type: 6,
      proposal: {
        window: 1 as 1 | 2,
        txns: txns.map((t) => t.toByte()),
        signatures: signatures(txns, sender),
        description: 'Private trip amount',
      },
    },
    { type: 7, proposalId, signatures: signatures(txns, b) },
    { type: 8, proposalId, reason: 'Private refusal' },
    { type: 9, proposalId },
  ] satisfies [
    Extract<ProposalBody, { type: 6 }>,
    Extract<ProposalBody, { type: 7 }>,
    Extract<ProposalBody, { type: 8 }>,
    Extract<ProposalBody, { type: 9 }>,
  ];
}

export function carried(
  create: AcceptedCreate,
  body: ProposalBody,
  owner = a,
  signer = owner,
  round = body.type >= 8 ? 25 : 24
) {
  const header = Uint8Array.of(body.type, 0, 0);
  const context = sha512_256(
    concatBytes(
      utf8ToBytes('voi-grp-v1-context'),
      header,
      algosdk.decodeAddress(group).publicKey,
      owner.pk,
      create.commit,
      create.listHash
    )
  );
  let data;
  if (body.type === 6) {
    const { txns, window, description, signatures } = body.proposal;
    const text = utf8ToBytes(description);
    data = concatBytes(
      Uint8Array.of(window, txns.length),
      ...txns.flatMap((t) => [Uint8Array.of(t.length >> 8, t.length), t]),
      ...signatures,
      Uint8Array.of(text.length),
      text
    );
  } else
    data = concatBytes(
      body.proposalId,
      ...(body.type === 7
        ? body.signatures
        : body.type === 8
          ? [utf8ToBytes(body.reason)]
          : [])
    );
  return payment(
    'voi-grp:v1:' +
      algosdk.bytesToBase64(
        concatBytes(
          header,
          create.keyId,
          nonce,
          nacl.secretbox(concatBytes(context, data), nonce, key)
        )
      ),
    group,
    owner.addr,
    signer,
    round
  );
}

export function raisedScalar(signature: Uint8Array) {
  const copy = signature.slice();
  let carry = (1n << 252n) + 27742317777372353535851937790883648493n;
  for (let i = 32; i < 64; i++) {
    carry += BigInt(copy[i]);
    copy[i] = Number(carry & 255n);
    carry >>= 8n;
  }
  return copy;
}
