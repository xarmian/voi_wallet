import { MultiAccountWalletService } from '@/services/wallet';

/**
 * A QR upgrade deletes the watch entry, then imports the full account. When
 * the delete is refused because the record is already gone (an earlier
 * attempt deleted it, then its import failed), the upgrade may continue.
 * True only when the strict wallet read succeeds and holds no account with
 * this id and none at this address.
 */
export async function watchEntryAlreadyRemoved(
  existingAccountId: string,
  address: string
): Promise<boolean> {
  const wallet = await MultiAccountWalletService.readWalletStrict();
  if (!wallet) return false;
  return !wallet.accounts.some(
    (a) => a.id === existingAccountId || a.address === address
  );
}
