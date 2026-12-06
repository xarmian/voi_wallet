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
 * What Mimir said about the key type: the key type it reported (null: none),
 * or `read: false` when the read failed or its body was malformed.
 */
export type MimirKeyType =
  { read: true; keyType: string | null } | { read: false };

const MIMIR_NOT_READ: MimirKeyType = Object.freeze({ read: false });

/**
 * The key type Mimir's account info reports ("pqsig" is a post-quantum
 * Falcon key). Read defensively: it never throws. An account of null is
 * Mimir's "no record" answer, a read with no key type, as is an account
 * without a key type. A body that is not an object, one without an account,
 * an account that is neither an object nor null, or a key type that is
 * neither a string nor null, is not a read.
 */
export function mimirKeyTypeOf(data: unknown): MimirKeyType {
  if (!data || typeof data !== 'object') return MIMIR_NOT_READ;
  const account = (data as { account?: unknown }).account;
  if (account === null) return { read: true, keyType: null };
  if (!account || typeof account !== 'object') return MIMIR_NOT_READ;
  const keyType = (account as { key_type?: unknown }).key_type;
  if (keyType === undefined || keyType === null) {
    return { read: true, keyType: null };
  }
  return typeof keyType === 'string' ? { read: true, keyType } : MIMIR_NOT_READ;
}

/**
 * The label for one network, or null while its status is loading.
 * `account` is this wallet's record for the address, if it holds one.
 * `mimir` is passed only for a network with the `mimir` capability that is
 * the active one; otherwise it is left out. A failed Mimir read makes a
 * self-controlled account unknown: only Mimir could show a post-quantum key.
 */
export function accountKeyTypeLabel({
  account,
  rekey,
  accounts,
  mimir,
  networkName,
}: {
  account: AccountMetadata | undefined;
  rekey: KeyTypeRekey;
  accounts: readonly AccountMetadata[];
  mimir?: MimirKeyType;
  networkName: string;
}): string | null {
  if (account?.type === AccountType.FALCON) return 'Post-quantum (Falcon)';
  const unknown = `Unknown: couldn't check ${networkName}`;
  const postQuantum = mimir?.read === true && mimir.keyType === 'pqsig';
  switch (rekey.status) {
    case 'loading':
      return null;
    case 'failed':
      return unknown;
    case 'delegated': {
      const signer = accounts.find(
        (candidate) => candidate.address === rekey.authAddress
      );
      if (signer?.type === AccountType.FALCON) return 'Post-quantum (rekeyed)';
      if (postQuantum) return 'Post-quantum (key not in this wallet)';
      return `Rekeyed to ${shortAddress(rekey.authAddress)}`;
    }
    case 'self':
      if (mimir?.read === false) return unknown;
      return postQuantum ? 'Post-quantum (Falcon)' : 'Standard';
  }
}
