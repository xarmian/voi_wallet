/**
 * Alerts and the lock cover. A native alert draws in its own window, above the
 * cover, and JavaScript cannot dismiss it. So an alert raised while the cover
 * is up, or while the app is in the background, waits and shows once the wallet
 * is back in view. An alert already open when the cover comes up stays
 * readable, but its buttons do nothing: a press brings the alert back after the
 * unlock. Cancel buttons still work.
 *
 * `installCoveredAlerts` puts this behind `Alert.alert` for every caller.
 * Alerts that belong to the locked state itself use `showAlertOverLock`.
 */
import { Alert, AppState, Platform } from 'react-native';
import { AppLockSignal } from '@/services/secure/appLockState';
import { registerWipeReset } from '@/services/wipe/gate';
import { isCovered, subscribeCovered } from './lockCover';

type ShowAlert = typeof Alert.alert;
type AlertArgs = Parameters<ShowAlert>;

/**
 * How long the wallet must be back in view before a waiting alert shows. On
 * Android the app's own Modals come back when the cover lifts, and would draw
 * above an alert shown before them.
 */
const SHOW_DELAY_MS = 300;

/** `previous` is what the wrapper replaced; `show` is the same, bound. */
let installed: { previous: ShowAlert; show: ShowAlert } | null = null;

interface HeldAlert {
  args: AlertArgs;
  /** Raised by `showAlertOverLock`: it waits only for the return to the app. */
  overLock: boolean;
  /**
   * False for one raised in the background with the wallet never unlocked (as
   * in onboarding): it needs only the return to the app.
   */
  needsUnlock: boolean;
}
let held: HeldAlert[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
let stopListening: (() => void) | null = null;

/**
 * The cover alone is not enough: it is also down on the storage recovery
 * screen, where the wallet is still locked.
 */
const mayShow = ({ overLock, needsUnlock }: HeldAlert) =>
  AppState.currentState === 'active' &&
  (overLock || (!isCovered() && (!needsUnlock || AppLockSignal.isUnlocked())));

function stopTimer(): void {
  if (timer) clearTimeout(timer);
  timer = null;
}

function dropHeld(): void {
  held = [];
  stopTimer();
  stopListening?.();
  stopListening = null;
}

/** Starts the delay when something may show, and ends it when nothing may. */
function check(): void {
  if (held.some(mayShow)) timer ??= setTimeout(showReady, SHOW_DELAY_MS);
  else stopTimer();
}

function showReady(): void {
  timer = null;
  const ready = held.filter(mayShow);
  const waiting = held.filter((alert) => !ready.includes(alert));
  if (waiting.length > 0) held = waiting;
  else dropHeld();
  ready.forEach(({ args, overLock }) => raise(args, overLock));
}

function hold(args: AlertArgs, overLock = false): void {
  const needsUnlock = isCovered() || AppLockSignal.isUnlocked();
  held.push({ args, overLock, needsUnlock });
  if (stopListening) return;
  const unsubscribeCover = subscribeCovered(check);
  const unsubscribeLock = AppLockSignal.subscribe(check);
  // The order matters: AuthContext adds its AppState listener at launch, so it
  // runs before this one, and its lock() sets AppLockSignal synchronously. On a
  // return after the grace period the signal already reads locked here, before
  // the cover is up.
  const appState = AppState.addEventListener('change', check);
  stopListening = () => {
    unsubscribeCover();
    unsubscribeLock();
    appState.remove();
  };
}

/** `args` with buttons that hold the alert again when pressed under the cover. */
function guarded(args: AlertArgs): AlertArgs {
  const [title, message, buttons, ...rest] = args;
  if (!buttons) return args;
  const guardedButtons = buttons.map((button) => {
    const { onPress } = button;
    if (!onPress || button.style === 'cancel') return button;
    return {
      ...button,
      onPress: (...pressed: [value?: string]) =>
        isCovered() ? hold(args) : onPress(...pressed),
    };
  });
  return [title, message, guardedButtons, ...rest];
}

function raise(args: AlertArgs, overLock = false): void {
  // Android drops an alert raised in the background. 'inactive' does not wait:
  // it is the state behind a Face ID sheet or a permission prompt.
  const inBackground = AppState.currentState === 'background';
  if (inBackground || (isCovered() && !overLock)) hold(args, overLock);
  else installed?.show(...(overLock ? args : guarded(args)));
}

/** Puts the wrapper in place of `Alert.alert`. Called once, at launch. */
export function installCoveredAlerts(): void {
  if (installed || Platform.OS === 'web') return;
  const previous = Alert.alert;
  installed = { previous, show: previous.bind(Alert) };
  Alert.alert = (...args) => raise(args);
}

/**
 * Shows an alert whatever the cover, and its buttons always run. It waits only
 * while the app is in the background. For alerts that belong to the locked
 * state itself: the lock and recovery screens' own, the Delete Everything
 * notices, and how setting or changing the PIN ended.
 */
export function showAlertOverLock(...args: AlertArgs): void {
  if (installed) raise(args, true);
  else Alert.alert(...args);
}

// A wipe drops the alerts that wait: they are about the wallet it erased.
registerWipeReset('covered-alerts', dropHeld);

export function resetCoveredAlertsForTests(): void {
  dropHeld();
  if (installed) Alert.alert = installed.previous;
  installed = null;
}
