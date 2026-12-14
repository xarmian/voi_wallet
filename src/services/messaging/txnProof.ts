import algosdk from 'algosdk';
import { getNetworkConfig } from '@/services/network/config';
import { verifyFalconSignature } from '@/services/secure/falcon/falconKeys';
import { whenFalconReady } from '@/services/secure/falcon/falconReady';
import { verifyEd25519 } from '@/utils/ed25519';
import { messagingNetworkId } from './messagingNetwork';

export type ProofResult = 'valid' | 'invalid' | 'unsupported';

export function unsupportedReason(txn: algosdk.indexerModels.Transaction) {
  return txn.signature?.pqsig?.scheme === 'f1' ? 'falcon' : 'unsupported';
}

/**
 * Checks that signer signed this payment on the messaging network.
 * This cannot detect an omitted newer registration or a node and indexer
 * that lie together.
 */
export async function checkPaymentSignature(
  txn: algosdk.indexerModels.Transaction,
  signer: string
): Promise<ProofResult> {
  try {
    const { signature, paymentTransaction } = txn;
    if (txn.txType !== 'pay' || !signature) return 'unsupported';
    const { sig, pqsig } = signature;
    if (sig === undefined && pqsig === undefined) return 'unsupported';
    if (!paymentTransaction || (sig !== undefined && pqsig !== undefined))
      return 'invalid';

    const { receiver, amount, closeRemainderTo } = paymentTransaction;
    const { genesisHash } = getNetworkConfig(messagingNetworkId());
    const rebuilt = new algosdk.Transaction({
      type: algosdk.TransactionType.pay,
      sender: txn.sender,
      note: txn.note,
      lease: txn.lease,
      rekeyTo: txn.rekeyTo,
      paymentParams: { receiver, amount, closeRemainderTo },
      suggestedParams: {
        flatFee: true,
        fee: txn.fee,
        minFee: 1000n,
        firstValid: txn.firstValid,
        lastValid: txn.lastValid,
        genesisID: txn.genesisId,
        genesisHash: algosdk.base64ToBytes(genesisHash),
      },
    });
    if (txn.group !== undefined) {
      if (!(txn.group instanceof Uint8Array) || txn.group.length !== 32)
        return 'invalid';
      rebuilt.group = txn.group;
    }
    if (
      rebuilt.txID() !== txn.id ||
      typeof txn.confirmedRound !== 'bigint' ||
      txn.confirmedRound < rebuilt.firstValid ||
      txn.confirmedRound > rebuilt.lastValid ||
      rebuilt.lastValid - rebuilt.firstValid > 1000n
    )
      return 'invalid';

    if (sig !== undefined) {
      const { publicKey } = algosdk.decodeAddress(signer);
      return verifyEd25519(rebuilt.bytesToSign(), sig, publicKey)
        ? 'valid'
        : 'invalid';
    }
    if (!pqsig || typeof pqsig.scheme !== 'string' || !pqsig.scheme)
      return 'invalid';
    if (pqsig.scheme !== 'f1' || !(await whenFalconReady()))
      return 'unsupported';
    return verifyFalconSignature(rebuilt.bytesToSign(), pqsig, signer)
      ? 'valid'
      : 'invalid';
  } catch {
    return 'invalid';
  }
}
