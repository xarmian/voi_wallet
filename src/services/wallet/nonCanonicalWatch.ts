/**
 * The only path from a non-canonical post-quantum address (a salt-scan hit or
 * the Pera Wallet 7.1.0 address of a phrase) to an account: a watch account,
 * labelled with where it came from. This wallet holds no key that signs for
 * such an address, so it never becomes a post-quantum record, a rekey target
 * or a signer (falconImportBoundary.test.ts pins this module's calls).
 */
import { MultiAccountWalletService } from '@/services/wallet';
import type { NonCanonicalPQAddress } from '@/services/secure/falcon/saltScan';
import { AccountType, type WatchAccountMetadata } from '@/types/wallet';
import {
  PERA_LEGACY_WATCH_LABEL,
  PERA_LEGACY_WATCH_NOTES,
  saltScanWatchLabel,
  SALT_SCAN_WATCH_NOTES,
} from '@/services/secure/falcon/postQuantum';

export type NonCanonicalOrigin =
  { origin: 'salt-scan'; salt: number } | { origin: 'pera-7.1.0' };

export async function addNonCanonicalWatchAccount(
  address: NonCanonicalPQAddress,
  from: NonCanonicalOrigin
): Promise<WatchAccountMetadata> {
  return MultiAccountWalletService.addWatchAccount({
    type: AccountType.WATCH,
    address,
    label:
      from.origin === 'salt-scan'
        ? saltScanWatchLabel(from.salt)
        : PERA_LEGACY_WATCH_LABEL,
    notes:
      from.origin === 'salt-scan'
        ? SALT_SCAN_WATCH_NOTES
        : PERA_LEGACY_WATCH_NOTES,
  });
}
