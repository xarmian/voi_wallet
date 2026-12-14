import algosdk from 'algosdk';
import { getNetworkConfig } from '@/services/network/config';
import type { TransactionParams } from '@/services/transactions';
import { sameBytes } from '@/services/transactions/groupAssembly';
import { MessageFeeChangedError } from './types';

/**
 * The payment in `txns` if it is exactly the message in `params`, at no more
 * than `maxFee`. A message has no review screen, so this is what decides that
 * the transaction may be signed.
 *
 * @throws MessageFeeChangedError if only the fee is wrong
 */
export function assertMessagePayment(
  txns: algosdk.Transaction[],
  params: TransactionParams & { networkId: string; note: string },
  maxFee: bigint
): algosdk.Transaction {
  const [txn] = txns;
  const { genesisHash } = getNetworkConfig(params.networkId);
  const isMessage =
    txns.length === 1 &&
    txn.type === algosdk.TransactionType.pay &&
    txn.group === undefined &&
    txn.sender.toString() === params.from &&
    txn.payment?.receiver.toString() === params.to &&
    txn.payment.amount === 0n &&
    txn.payment.closeRemainderTo === undefined &&
    txn.rekeyTo === undefined &&
    txn.lease === undefined &&
    sameBytes(txn.note, Buffer.from(params.note)) &&
    sameBytes(txn.genesisHash, Buffer.from(genesisHash, 'base64'));
  if (!isMessage)
    throw new Error(
      "The transaction doesn't match this message. Nothing was sent."
    );
  if (txn.fee <= maxFee) return txn;
  throw new MessageFeeChangedError(txn.fee);
}
