/**
 * TASK-469: plain names the wipe reports or deletes by name. Dependency-free so
 * a test can read them without loading native storage.
 */

/** Name reported when the wallet blob (account metadata) could not be cleared. */
export const WALLET_BLOB_NAME = 'wallet_metadata';

/** Name reported when the legacy secure-store copy of the wallet blob could not be deleted. */
export const LEGACY_WALLET_BLOB_NAME = 'wallet_metadata_legacy';

/**
 * The secure-store key an install that never migrated still holds the wallet
 * blob under (MultiAccountWalletService.WALLET_KEY; pinned by a drift test).
 */
export const LEGACY_WALLET_SECURE_KEY = 'voi_wallet_metadata';

/**
 * General-storage record of the secure items a wipe could not confirm deleted
 * (names only, never values). Mobile secure storage removes an item's presence
 * marker even when the native delete fails, so this record is what lets the
 * next wipe find the item again.
 */
export const SECURE_LEFTOVERS_RECORD_KEY = 'voi_wipe_secure_leftovers';

/** TASK-597: the cache name for WebView data (cookies, site storage, caches). */
export const WEB_DATA_CACHE_NAME = 'cache:web-data';

/** A cold launch must sweep SDK records before constructing WalletConnect Core. */
export const WC_WIPE_SWEEP_MARKER_KEY = 'voi_wc_wipe_sweep_pending';

/** The push server has not yet confirmed it dropped this device's subscriptions. */
export const PUSH_UNSUBSCRIBE_MARKER_KEY = 'voi_push_unsubscribe_pending';
