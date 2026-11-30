import AsyncStorage from '@react-native-async-storage/async-storage';
import { withTimeout } from '@/utils/withTimeout';
import { WRITE_TIMEOUT_MS } from '@/services/secure/boundedWrites';
import { redactError } from '@/utils/logRedaction';
import { WC_WIPE_SWEEP_MARKER_KEY } from '@/services/wipe/constants';

export { WC_WIPE_SWEEP_MARKER_KEY } from '@/services/wipe/constants';

/** SDK records only; app-owned WalletConnect records are swept by the wipe. */
export function isWalletConnectSdkKey(key: string): boolean {
  return (
    key.startsWith('wc@2:') ||
    key.startsWith('wc@1.5:') ||
    key === 'WALLETCONNECT_CLIENT_ID' ||
    key === 'WALLETCONNECT_LINK_MODE_APPS' ||
    key === 'WALLETCONNECT_DEEPLINK_CHOICE'
  );
}

const timedOut = () =>
  new Error('WalletConnect wipe residue storage timed out');

/** A Core that lived through a wipe must be swept on the next cold launch. */
export async function markWipeResidue(): Promise<void> {
  await withTimeout(
    AsyncStorage.setItem(WC_WIPE_SWEEP_MARKER_KEY, '1'),
    WRITE_TIMEOUT_MS,
    timedOut
  );
}

/** Run only before Core exists. Never read SDK values, including on failure. */
export async function sweepWipeResidue(): Promise<'none' | 'swept' | 'failed'> {
  let removed = 0;
  try {
    const marker = await withTimeout(
      AsyncStorage.getItem(WC_WIPE_SWEEP_MARKER_KEY),
      WRITE_TIMEOUT_MS,
      timedOut
    );
    if (marker === null) return 'none';
    const keys = await withTimeout(
      AsyncStorage.getAllKeys(),
      WRITE_TIMEOUT_MS,
      timedOut
    );
    const doomed = keys.filter(isWalletConnectSdkKey);
    await withTimeout(
      AsyncStorage.multiRemove(doomed),
      WRITE_TIMEOUT_MS,
      timedOut
    );
    const remaining = await withTimeout(
      AsyncStorage.getAllKeys(),
      WRITE_TIMEOUT_MS,
      timedOut
    );
    removed = doomed.filter((key) => !remaining.includes(key)).length;
    if (remaining.some(isWalletConnectSdkKey))
      throw new Error('SDK records remain');
    await withTimeout(
      AsyncStorage.removeItem(WC_WIPE_SWEEP_MARKER_KEY),
      WRITE_TIMEOUT_MS,
      timedOut
    );
    console.log('WalletConnect wipe residue sweep:', {
      removed,
      outcome: 'swept',
    });
    return 'swept';
  } catch {
    // Storage errors may include key names or values. Report only the outcome.
    console.warn(redactError('WalletConnect wipe residue sweep failed'), {
      removed,
      outcome: 'failed',
    });
    return 'failed';
  }
}
