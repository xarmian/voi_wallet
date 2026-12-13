import { probeOwnKey } from '@/services/wallet/ownKeyCustody';
import { AccountType, type AccountMetadata } from '@/types/wallet';

/**
 * Whether an account gets message notifications by default: if its own key,
 * software or post-quantum, is 'present' here. An account that can chat only
 * because another key signs for it doesn't, but its user can turn them on.
 */
export async function probeMessagesDefault(
  account: AccountMetadata
): Promise<'present' | 'absent' | 'unresolved'> {
  // Like a software account's record, a post-quantum one stands for its key.
  return account.type === AccountType.FALCON ? 'present' : probeOwnKey(account);
}
