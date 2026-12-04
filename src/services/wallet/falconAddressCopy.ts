/**
 * The copy and share actions outside Receive (the account list row, My
 * Profile's copy and share, the profile card's address) hand out a
 * post-quantum address only after the same record check Receive runs: this
 * device's key for the account must derive the address. An ed25519 address,
 * or one this wallet doesn't hold, is handed out unchecked, as before.
 */
import { AccountType } from '@/types/wallet';
import { FALCON_RECORD_CHECK_COPY } from '@/services/secure/falcon/postQuantum';

export const FALCON_COPY_BLOCKED_TITLE = "Can't copy this address";
export const FALCON_SHARE_BLOCKED_TITLE = "Can't share this address";

/**
 * The account of `accounts` at `address`, for a surface that only knows the
 * address (the profile card). Undefined for an address this wallet doesn't
 * hold, which is copied unchecked like any other.
 */
export function walletAccountAt<T extends { address: string }>(
  accounts: readonly T[] | null | undefined,
  address: string
): T | undefined {
  return accounts?.find((account) => account.address === address);
}

/**
 * null when `account.address` may be copied; otherwise the copy that says why
 * not (a check that throws reads as 'unreadable'). The record is checked
 * against this address, the one the caller copies or shares, not whatever
 * address the record holds by the time the check runs.
 */
export async function falconAddressCopyRefusal(account: {
  id: string;
  address: string;
  type?: AccountType | string;
}): Promise<string | null> {
  if (account.type !== AccountType.FALCON) return null;
  let result;
  try {
    // Loaded on use: the list row and My Profile render for every account,
    // and only a post-quantum copy needs the wallet service behind the check.
    const { verifyFalconRecord } = await import('./falconRecordCheck');
    result = await verifyFalconRecord(account.id, account.address);
  } catch {
    result = 'unreadable' as const;
  }
  return result === 'ok' ? null : FALCON_RECORD_CHECK_COPY[result];
}
