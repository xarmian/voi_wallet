/**
 * Starts the shared Falcon self-test (falconReady.ts) when the post-quantum
 * flag is on: once the persisted settings have loaded with the flag on, and
 * whenever the flag is turned on. The run itself waits for an idle slot.
 * App start calls this once; a wallet that already holds a post-quantum
 * account calls startFalconSelfTest() directly.
 */
import { useExperimentalStore } from '@/store/experimentalStore';
import { startFalconSelfTest } from './falconReady';

/** Installs the flag triggers; returns the uninstaller. */
export function installFalconReadyTriggers(): () => void {
  // Hydration sets the persisted flag through the store, so the subscription
  // sees it turn on the same way a toggle does.
  const unsubscribe = useExperimentalStore.subscribe((state, previous) => {
    if (state.postQuantumEnabled && !previous.postQuantumEnabled) {
      void startFalconSelfTest();
    }
  });
  if (useExperimentalStore.getState().postQuantumEnabled) {
    void startFalconSelfTest();
  }
  return unsubscribe;
}
