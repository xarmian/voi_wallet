/**
 * TASK-593: the deadline a screen puts on one wipe, and the timeout helper both
 * wipe screens (the lock screen and the recovery screen) share. Dependency-free,
 * so either screen can import it without loading native storage.
 */

/**
 * TASK-469: the longest a wipe screen shows "Resetting…" for one wipe (the
 * recovery screen and the lock screen's Delete Everything). The wipe bounds each
 * of its own steps (5 s or 15 s) and runs many of them; on the recovery screen
 * the keychain is failing, so those bounds can run out and the wipe can take far
 * longer than the step bound and still complete. So a screen never calls a wipe
 * that is merely slow incomplete before this deadline. clearAll's own storage
 * reads are bounded (TASK-593), but the key-mutex wait and the throttle-chain
 * wait are not, and one that never settles keeps the wipe running for good.
 * Past this deadline the screen reports the wipe incomplete and frees its
 * buttons, and keeps following the same wipe: a late success shows the complete
 * notice and re-runs the check (a late result with only library caches left
 * does the same with the caches notice, TASK-597). It is longer than the boot's
 * 30 s finish bound, so a wipe the boot stopped waiting on gets more time here.
 */
export const WIPE_SCREEN_DEADLINE_MS = 120000;

/** Thrown by withTimeout when the deadline passes before the promise settles. */
export class StepTimeoutError extends Error {}

/**
 * Reject with a StepTimeoutError if `promise` has not settled within `ms`. The
 * promise itself is not cancelled; its late result is ignored.
 */
export const withTimeout = <T>(
  promise: Promise<T>,
  ms: number,
  label: string
): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new StepTimeoutError(`${label} timed out after ${ms}ms`));
    }, ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
