/**
 * The display-only key-type row on Account Info. Mimir indexes Voi only, and
 * its account info carries the indexer's key type; "pqsig" means the account
 * signs with a post-quantum (Falcon) key. Nothing gates on it. Read
 * defensively: anything but the string "pqsig", or another network, shows no
 * row, and a missing or malformed body never throws.
 */
import { NetworkId } from '@/types/network';
import type { MimirAccountInfoResponse } from '@/services/mimir';

export const POST_QUANTUM_KEY_TYPE_LABEL = 'Key type: post-quantum (Falcon)';

export function accountKeyTypeLabel(
  data: MimirAccountInfoResponse | null | undefined,
  networkId: NetworkId
): string | null {
  if (networkId !== NetworkId.VOI_MAINNET) return null;
  if (!data || typeof data !== 'object') return null;
  const account = data.account;
  if (!account || typeof account !== 'object') return null;
  return account.key_type === 'pqsig' ? POST_QUANTUM_KEY_TYPE_LABEL : null;
}
