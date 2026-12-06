/**
 * The display-only key-type label on Account Info: the active network's row,
 * and the "On {name}:" line for each other network. It is worked out per
 * network from that network's rekey status, this wallet's records, and (only
 * where the caller passes it) Mimir's key type. Nothing gates on it.
 */
import { AccountType, type AccountMetadata } from '@/types/wallet';

/** One network's rekey status, as far as the screen knows it. */
export type KeyTypeRekey =
  | { status: 'loading' }
  | { status: 'failed' }
  | { status: 'self' }
  | { status: 'delegated'; authAddress: string };

const shortAddress = (address: string) =>
  `${address.slice(0, 6)}...${address.slice(-4)}`;

/**
 * The key type Mimir's account info reports ("pqsig" is a post-quantum
 * Falcon key). Read defensively: a missing or malformed body gives null and
 * never throws.
 */
export function mimirKeyTypeOf(data: unknown): string | null {
  if (!data || typeof data !== 'object') return null;
  const account = (data as { account?: unknown }).account;
  if (!account || typeof account !== 'object') return null;
  const keyType = (account as { key_type?: unknown }).key_type;
  return typeof keyType === 'string' ? keyType : null;
}

/**
 * The label for one network, or null while its status is loading.
 * `account` is this wallet's record for the address, if it holds one.
 * `mimirKeyType` is passed only for a network with the `mimir` capability
 * that is the active one; otherwise it is left out.
 */
export function accountKeyTypeLabel({
  account,
  rekey,
  accounts,
  mimirKeyType,
  networkName,
}: {
  account: AccountMetadata | undefined;
  rekey: KeyTypeRekey;
  accounts: readonly AccountMetadata[];
  mimirKeyType?: string | null;
  networkName: string;
}): string | null {
  if (account?.type === AccountType.FALCON) return 'Post-quantum (Falcon)';
  const postQuantum = mimirKeyType === 'pqsig';
  switch (rekey.status) {
    case 'loading':
      return null;
    case 'failed':
      return `Unknown: couldn't check ${networkName}`;
    case 'delegated': {
      const signer = accounts.find(
        (candidate) => candidate.address === rekey.authAddress
      );
      if (signer?.type === AccountType.FALCON) return 'Post-quantum (rekeyed)';
      if (postQuantum) return 'Post-quantum (key not in this wallet)';
      return `Rekeyed to ${shortAddress(rekey.authAddress)}`;
    }
    case 'self':
      return postQuantum ? 'Post-quantum (Falcon)' : 'Standard';
  }
}
