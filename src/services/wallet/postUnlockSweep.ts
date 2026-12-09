// The work that follows a PIN or biometric unlock, fire-and-forget from
// AuthContext. It never blocks the unlock and never throws.
//
// TASK-690: first release the quarantine-registry ids a wallet account now owns
// (AccountSecureStorage.releaseWalletOwnedQuarantinedIds). On a PIN device the
// boot reconcile runs with the vault locked, so a slot that holds the account's
// own key reads unreadable there and only this post-unlock call can release
// it. Then the v2 sweep (migrateAllAccountsToV2), which skips registry ids, so
// a released id is migrated in the same pass. A failed release keeps every id
// quarantined, logs without detail, and the sweep still runs.

import { AccountSecureStorage } from '@/services/secure';
import { redactError } from '@/utils/logRedaction';

import { MultiAccountWalletService } from './index';

export async function runPostUnlockSweep(): Promise<void> {
  try {
    await AccountSecureStorage.releaseWalletOwnedQuarantinedIds(
      async () =>
        (await MultiAccountWalletService.readWalletStrict())?.accounts ?? []
    );
  } catch (error) {
    console.warn('[unlock] quarantine release failed:', redactError(error));
  }
  try {
    await AccountSecureStorage.migrateAllAccountsToV2();
  } catch (error) {
    // migrateAllAccountsToV2 swallows its own failures; this catch only keeps
    // the fire-and-forget caller free of an unhandled rejection.
    console.warn('[unlock] v2 sweep failed:', redactError(error));
  }
}
