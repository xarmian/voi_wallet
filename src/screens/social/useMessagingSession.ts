import { useSyncExternalStore } from 'react';
import { AppLockSignal } from '@/services/secure/appLockState';

// Even a lock and unlock batched in one render must discard the composer.
let session = 0;
AppLockSignal.subscribe(() => {
  if (!AppLockSignal.isUnlocked()) session++;
});
function snapshot() {
  return AppLockSignal.isUnlocked() ? session : null;
}
export function useMessagingSession() {
  return useSyncExternalStore(AppLockSignal.subscribe, snapshot);
}
