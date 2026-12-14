import algosdk from 'algosdk';
import type { TestAccount } from '@/__tests__/fixtures/algorand';
import { getNetworkConfig } from '@/services/network/config';
import { messagingNetworkId } from '../messagingNetwork';

export function indexedPayment(blob: Uint8Array, round: number, intra = 0) {
  const { txn, sgnr, sig, pqsig, lsig } = algosdk.decodeSignedTransaction(blob);
  const base64 = algosdk.bytesToBase64;
  return {
    id: txn.txID(),
    sender: txn.sender.toString(),
    'auth-addr': sgnr?.toString(),
    'confirmed-round': round,
    'intra-round-offset': intra,
    'tx-type': 'pay' as const,
    fee: Number(txn.fee),
    'first-valid': Number(txn.firstValid),
    'last-valid': Number(txn.lastValid),
    'genesis-id': txn.genesisID,
    'genesis-hash': txn.genesisHash && base64(txn.genesisHash),
    group: txn.group && base64(txn.group),
    'payment-transaction': {
      amount: Number(txn.payment!.amount),
      receiver: txn.payment!.receiver.toString(),
    },
    note: base64(txn.note),
    signature: {
      sig: sig && base64(sig),
      logicsig: lsig && {
        logic: base64(lsig.logic),
        signature: lsig.sig && base64(lsig.sig),
      },
      pqsig: pqsig && {
        scheme: new TextDecoder().decode(pqsig.sch),
        salt: pqsig.slt,
        'public-key': base64(pqsig.pk),
        signature: base64(pqsig.sig),
      },
    },
  };
}

export function signedPayment(
  sender: string,
  signer: TestAccount | algosdk.LogicSigAccount,
  note: string,
  round = 1,
  genesisHash?: Uint8Array,
  window = 200
) {
  const network = getNetworkConfig(messagingNetworkId());
  const txn = algosdk.makePaymentTxnWithSuggestedParamsFromObject({
    sender,
    receiver: sender,
    amount: 0n,
    note: new TextEncoder().encode(note),
    suggestedParams: {
      flatFee: true,
      fee: 1000n,
      minFee: 1000n,
      firstValid: round,
      lastValid: round + window,
      genesisID: network.genesisId,
      genesisHash: genesisHash ?? algosdk.base64ToBytes(network.genesisHash),
    },
  });
  const blob =
    signer instanceof algosdk.LogicSigAccount
      ? algosdk.signLogicSigTransactionObject(txn, signer).blob
      : txn.signTxn(signer.sk);
  return indexedPayment(blob, round);
}

export function programRecords(
  owner: TestAccount,
  first: string,
  other: string
) {
  const program = new algosdk.LogicSigAccount(Uint8Array.of(1, 32, 1, 1, 34));
  program.sign(owner.sk);
  return [first, other].flatMap((pk, i) => {
    const body = JSON.stringify({ pk, auth: owner.addr, m: 'ed25519' });
    const notes = [
      'voi-msg-key:v1:' + pk,
      'voi-msg-key:v3:' + Buffer.from(body).toString('base64'),
    ];
    return notes.map((note, j) =>
      decodePayment(signedPayment(owner.addr, program, note, 25 + 2 * i + j))
    );
  });
}

export const decodePayment = (raw: unknown) =>
  algosdk.decodeJSON(JSON.stringify(raw), algosdk.indexerModels.Transaction);
