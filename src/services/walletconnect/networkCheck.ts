import algosdk from 'algosdk';
import { Buffer } from 'buffer';
import { getNetworkConfig } from '@/services/network/config';
import { networkFromGenesisHash } from '@/services/transactions/genesisNetwork';
import type { NetworkId } from '@/types/network';
import type { WalletTransaction } from './types';
import { UNSTATED_V1_CHAIN_ID, v1ProposalChains } from './v1/config';

export interface NetworkMismatch {
  /** The transaction's network, or null when the wallet doesn't know it. */
  networkId: NetworkId | null;
}

/** An entry as the signer reads it: unsigned, else already signed, else null. */
function decodeEntry(entry: WalletTransaction): algosdk.Transaction | null {
  let bytes: Uint8Array;
  try {
    bytes = Buffer.from(entry.txn, 'base64');
  } catch {
    return null;
  }
  try {
    const txn = algosdk.decodeUnsignedTransaction(bytes);
    if (txn.sender?.publicKey) return txn;
  } catch {
    // Not unsigned: it may be signed already.
  }
  try {
    return algosdk.decodeSignedTransaction(bytes).txn;
  } catch {
    return null;
  }
}

/**
 * The first entry that is not for `networkId`, or null when none differs. The
 * rule is the signer's own chain binding (`assertChainBinding`), so a request
 * the signer would refuse for its network ends before its review. The signer
 * still checks every entry. Entries that don't decode are left to it.
 */
export function findNetworkMismatch(
  transactions: readonly WalletTransaction[],
  networkId: NetworkId
): NetworkMismatch | null {
  const { genesisId } = getNetworkConfig(networkId);
  for (const entry of transactions) {
    const txn = decodeEntry(entry);
    if (!txn) continue;
    const actual = networkFromGenesisHash(txn.genesisHash);
    if (actual !== networkId) return { networkId: actual };
    // The hash of one network with the ID of another belongs to neither.
    if (txn.genesisID && txn.genesisID !== genesisId)
      return { networkId: null };
  }
  return null;
}

/**
 * What the person reads about a mismatch. `v1ChainId` is a v1 session's own
 * id: when that request stated no network, the other one can still be chosen.
 */
export function describeNetworkMismatch(
  mismatch: NetworkMismatch,
  networkId: NetworkId,
  v1ChainId?: unknown
): string {
  const { networkId: actual } = mismatch;
  const expectedName = getNetworkConfig(networkId).name;
  if (actual === null)
    return `This connection is for ${expectedName}, but the dApp sent a transaction for a network this wallet doesn't know. Nothing was signed.`;
  const actualName = getNetworkConfig(actual).name;
  const message = `This connection is for ${expectedName}, but the dApp sent a transaction for ${actualName}. Nothing was signed.`;
  const canChoose =
    v1ChainId === UNSTATED_V1_CHAIN_ID &&
    v1ProposalChains(v1ChainId).some((chain) => chain.networkId === actual);
  return canChoose
    ? `${message} To use ${actualName}, disconnect, connect again and choose it.`
    : message;
}
