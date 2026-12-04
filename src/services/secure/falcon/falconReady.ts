/**
 * One shared Falcon self-test run per process, started when the app is idle.
 *
 * The self-test runs synchronously on the JS thread (two keygens and a BigInt
 * salt search), so it must never start inside a tap handler or a screen
 * transition. It is scheduled with requestIdleCallback (react-native's
 * replacement for the removed InteractionManager), or a zero timer where idle
 * callbacks are missing. Every caller that needs Falcon (create, record check,
 * reveal, restore) awaits whenFalconReady(), which joins the run already
 * started or starts it the same way.
 */
import { isFalconAvailable } from './falconKeys';
import { runFalconSelfTest, type FalconSelfTestResult } from './selfTest';

export type FalconReadyState = 'idle' | 'pending' | 'ready' | 'unavailable';

type IdleCallback = (
  callback: () => void,
  options?: { timeout: number }
) => unknown;

/** Longest wait for an idle slot before the run starts anyway. */
const IDLE_TIMEOUT_MS = 2000;

let started: Promise<void> | undefined;
let settled = false;
let result: FalconSelfTestResult | undefined;
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of [...listeners]) listener();
}

function whenIdle(callback: () => void): void {
  const idle = (globalThis as { requestIdleCallback?: IdleCallback })
    .requestIdleCallback;
  if (typeof idle === 'function') {
    idle(callback, { timeout: IDLE_TIMEOUT_MS });
  } else {
    setTimeout(callback, 0);
  }
}

/**
 * Starts the self-test once, when the app is idle, and resolves whether
 * Falcon is usable on this device. Never rejects.
 */
export function startFalconSelfTest(): Promise<boolean> {
  if (!started) {
    started = new Promise<void>((resolve) => {
      whenIdle(() => {
        // runFalconSelfTest never rejects; the catch is defensive.
        runFalconSelfTest().then(
          (outcome) => {
            result = outcome;
            resolve();
          },
          () => resolve()
        );
      });
    }).then(() => {
      settled = true;
      notify();
    });
    notify();
  }
  return started.then(() => isFalconAvailable());
}

/** Waits for the shared run (starting it if needed): true when usable. */
export function whenFalconReady(): Promise<boolean> {
  return startFalconSelfTest();
}

/** Where the shared run stands, for UI that shows progress. */
export function falconReadyState(): FalconReadyState {
  if (!started) return 'idle';
  if (!settled) return 'pending';
  return isFalconAvailable() ? 'ready' : 'unavailable';
}

/**
 * Calls the listener when the shared run starts and when it settles, so UI
 * can follow falconReadyState(). Returns the unsubscriber.
 */
export function subscribeFalconReadyState(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The settled run's result (pass or fail, with timings), for display. */
export function falconSelfTestResult(): FalconSelfTestResult | undefined {
  return settled ? result : undefined;
}
