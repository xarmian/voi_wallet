/**
 * Read-only checks for an account saved twice: two wallet entries with the
 * same address, each with its own copy of the key. They only decide what a
 * screen says or whether it goes on; the deletes check again themselves,
 * inside the key mutex.
 */
import { AccountCopyExistsError, type AccountMetadata } from '@/types/wallet';
import { AccountSecureStorage } from '@/services/secure/AccountSecureStorage';
import { keyKindOf } from '@/utils/keyIdentity';
import { MultiAccountWalletService } from './index';
import { isOwnKeyType } from './ownKeyCustody';

const REGISTRY_READ_TIMEOUT_MS = 1500;

const isOtherEntryOf = (account: AccountMetadata) => (entry: AccountMetadata) =>
  entry.id !== account.id && entry.address === account.address;

/**
 * The id of another entry with this address that holds the key now, or null.
 * Null also covers every failure and means: show the full warning. Never
 * throws.
 */
export async function findKeyCopy(
  account: AccountMetadata
): Promise<string | null> {
  if (!isOwnKeyType(account)) return null;
  try {
    const wallet = await MultiAccountWalletService.readWalletStrict();
    const quarantined = await AccountSecureStorage.readQuarantinedIdsStrict({
      timeoutMs: REGISTRY_READ_TIMEOUT_MS,
    });
    const others = (wallet?.accounts ?? []).filter(isOtherEntryOf(account));
    for (const entry of others) {
      if (!isOwnKeyType(entry) || quarantined.includes(entry.id)) continue;
      try {
        const slot = await AccountSecureStorage.inspectSecretSlot(
          entry.id,
          entry.address,
          'ed25519'
        );
        if (slot.state === 'key-matches') return entry.id;
      } catch {
        // Not known to hold the key: try the next one.
      }
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Throws AccountCopyExistsError unless the slot of every other entry with this
 * address, of any type, is proven empty. A failed read is not proof.
 */
export async function assertNoKeyCopy(account: AccountMetadata): Promise<void> {
  const wallet = await MultiAccountWalletService.readWalletStrict().catch(
    () => null
  );
  if (!wallet) {
    throw new Error(
      "Couldn't check for another copy of this account, so nothing was changed. Please try again."
    );
  }
  for (const entry of wallet.accounts.filter(isOtherEntryOf(account))) {
    const slot = await AccountSecureStorage.inspectSecretSlot(
      entry.id,
      entry.address,
      keyKindOf(entry.type)
    ).catch(() => null);
    if (slot?.state !== 'empty') throw new AccountCopyExistsError();
  }
}
