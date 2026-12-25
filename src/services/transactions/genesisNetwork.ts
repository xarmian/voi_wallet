import { Buffer } from 'buffer';
import type { NetworkId } from '@/types/network';
import { networkByGenesisHashHex } from '@/services/network/config';

/**
 * Resolve the network a DECODED transaction belongs to from its genesis hash.
 * Returns `null` for an absent, malformed, or unsupported genesis hash — the
 * caller must treat that as a rejection, never as "assume the active network".
 * In a module of its own so the check before a review reads the same rule as
 * the signer without loading the signer.
 */
export function networkFromGenesisHash(
  genesisHash: Uint8Array | undefined
): NetworkId | null {
  if (!genesisHash || genesisHash.length === 0) {
    return null;
  }
  // Every network the wallet knows, custom ones included (DR-7 binding).
  return (
    networkByGenesisHashHex(Buffer.from(genesisHash).toString('hex'))?.id ??
    null
  );
}
