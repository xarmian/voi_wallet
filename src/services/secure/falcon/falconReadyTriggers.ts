/**
 * Starts the shared Falcon self-test (falconReady.ts) when the post-quantum
 * flag is on: once the persisted settings have loaded with the flag on, and
 * whenever the flag is turned on. The run itself waits for an idle slot.
 * App start installs these once, and also starts the run when the wallet it
 * loaded holds a post-quantum account, whatever the flag says.
 */
import { useExperimentalStore } from '@/store/experimentalStore';
import { AccountType } from '@/types/wallet';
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

/**
 * Starts the shared run when one of these accounts is post-quantum, so
 * Receive, the phrase and backups find it already done. True when started.
 */
export function startFalconSelfTestIfHeld(
  accounts: readonly { type: AccountType | string }[] | null | undefined
): boolean {
  if (!accounts?.some((account) => account.type === AccountType.FALCON)) {
    return false;
  }
  void startFalconSelfTest();
  return true;
}
