/**
 * The Toast that says how a send ended. A send that was already issued runs to
 * its end when the wallet locks or the app goes to the background, and a Toast
 * shown then could time out before the person is back. So the outcome waits
 * until the wallet is unlocked and in the foreground, and gets its full time
 * there. Only the latest one waits, as a new Toast replaces the one shown.
 */
import { AppState } from 'react-native';
import Toast, { type ToastShowParams } from 'react-native-toast-message';
import { AppLockSignal } from '@/services/secure/appLockState';
import { registerWipeReset } from '@/services/wipe/gate';

let held: { params: ToastShowParams; unsubscribe: () => void } | null = null;

/** React Native updates `currentState` before it calls any 'change' listener. */
const isInView = () =>
  AppLockSignal.isUnlocked() &&
  AppState.currentState !== 'background' &&
  AppState.currentState !== 'inactive';

function dropHeld(): void {
  held?.unsubscribe();
  held = null;
}

function showHeldOnceInView(): void {
  if (!held || !isInView()) return;
  const { params } = held;
  dropHeld();
  Toast.show(params);
}

/** Shows `params` now, or once the wallet is unlocked and in the foreground. */
export function showOutcomeToast(params: ToastShowParams): void {
  dropHeld();
  if (isInView()) {
    Toast.show(params);
    return;
  }
  const unsubscribeLock = AppLockSignal.subscribe(showHeldOnceInView);
  // The order matters: AuthContext adds its AppState listener at launch, so it
  // runs before this one, and its lock() sets AppLockSignal synchronously. On a
  // return after the grace period the signal already reads locked here.
  const appState = AppState.addEventListener('change', showHeldOnceInView);
  held = {
    params,
    unsubscribe: () => {
      unsubscribeLock();
      appState.remove();
    },
  };
}

// A wipe drops the outcome that is waiting. A send still running then can report
// its outcome afterward.
registerWipeReset('outcome-toast', dropHeld);

export function resetOutcomeToastForTests(): void {
  dropHeld();
}
