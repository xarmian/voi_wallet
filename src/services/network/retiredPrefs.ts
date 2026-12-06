import AsyncStorage from '@react-native-async-storage/async-storage';
import { redactError } from '@/utils/logRedaction';
import { withTimeout } from '@/utils/withTimeout';

/**
 * Storage the combined (all-networks) view kept, which nothing reads since the
 * wallet shows one network at a time. Each key is named here as a literal, so
 * the wipe's storage census still sees it: the five are removed by exactly
 * these names, never by a prefix match or a scan of every key.
 */
const MULTI_NETWORK_BALANCE_CACHE_KEY =
  '@voi_wallet_multi_network_balance_cache';
const ASSET_NETWORK_FILTER_KEY = '@wallet-asset-network-filter';
const TOKEN_MAPPINGS_KEY = '@voi_wallet_token_mappings';
const TOKEN_MAPPINGS_TIMESTAMP_KEY = '@voi_wallet_token_mappings_timestamp';
const TOKEN_MAPPINGS_VERSION_KEY = '@voi_wallet_token_mappings_version';

export const RETIRED_NETWORK_PREF_KEYS: readonly string[] = Object.freeze([
  MULTI_NETWORK_BALANCE_CACHE_KEY,
  ASSET_NETWORK_FILTER_KEY,
  TOKEN_MAPPINGS_KEY,
  TOKEN_MAPPINGS_TIMESTAMP_KEY,
  TOKEN_MAPPINGS_VERSION_KEY,
]);

/** A slow storage read must not hold up the launch. */
const REMOVE_TIMEOUT_MS = 2000;

/**
 * Remove the retired keys. Never throws: a failure is logged, and the next
 * launch tries again (removing a key that is already gone is a no-op).
 */
export async function removeRetiredNetworkPrefs(): Promise<void> {
  try {
    await withTimeout(
      AsyncStorage.multiRemove([...RETIRED_NETWORK_PREF_KEYS]),
      REMOVE_TIMEOUT_MS,
      () => new Error('Removing retired network preferences timed out')
    );
  } catch (error) {
    console.warn(
      '[retiredPrefs] Could not remove retired network preferences:',
      redactError(error)
    );
  }
}
