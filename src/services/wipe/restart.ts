import { Platform } from 'react-native';
import { reloadAppAsync } from 'expo';
import { redactError } from '@/utils/logRedaction';

let inFlight: Promise<void> | null = null;

/** Restart the JS runtime after a finished wipe is acknowledged. Never rejects. */
export function restartAfterWipe(): Promise<void> {
  if (Platform.OS === 'web') return Promise.resolve();
  if (inFlight) return inFlight;
  // Defer the call so even a synchronous throw shares the in-flight promise.
  inFlight = Promise.resolve()
    .then(async () => {
      try {
        await reloadAppAsync('Delete Everything finished');
      } catch (error) {
        console.warn(
          'Restart after Delete Everything failed:',
          redactError(error)
        );
      }
    })
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}
