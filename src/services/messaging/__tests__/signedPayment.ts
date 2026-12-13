import algosdk from 'algosdk';
import type { TestAccount } from '@/__tests__/fixtures/algorand';
import { getNetworkConfig } from '@/services/network/config';
import { messagingNetworkId } from '../messagingNetwork';

export function indexedPayment(blob: Uint8Array, round: number, intra = 0) {
  const { txn, sgnr, sig, pqsig } = algosdk.decodeSignedTransaction(blob);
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
  signer: TestAccount,
  note: string,
  round = 1,
  genesisHash?: Uint8Array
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
      lastValid: round + 200,
      genesisID: network.genesisId,
      genesisHash: genesisHash ?? algosdk.base64ToBytes(network.genesisHash),
    },
  });
  return indexedPayment(txn.signTxn(signer.sk), round);
}

export const decodePayment = (raw: unknown) =>
  algosdk.decodeJSON(JSON.stringify(raw), algosdk.indexerModels.Transaction);
