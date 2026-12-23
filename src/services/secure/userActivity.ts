/**
 * UserActivitySignal
 *
 * The inactivity lock measures idleness from AuthContext's lastActivityRef,
 * which tab presses and a few screens refresh. Screens where a user works for
 * minutes without any of those (writing down a recovery phrase, the word quiz,
 * PIN setup, restoring a backup) report their touches here, so a user who is
 * busy on them is not locked out mid-task. AuthContext is the one listener.
 *
 * Reports are throttled: a burst of touches restarts the session timer at most
 * once every THROTTLE_MS, and the lock can lag real activity by no more than
 * that. A report renders nothing: AuthContext keeps the time in a ref. Like
 * AppLockSignal, it is a plain module so screens and their tests need no
 * provider.
 */

const THROTTLE_MS = 10_000;

let lastReport = Number.NEGATIVE_INFINITY;
let listener: (() => void) | null = null;

export const UserActivitySignal = {
  /** A touch on a screen the user is working on. */
  report(now: number = Date.now()): void {
    if (now - lastReport < THROTTLE_MS) return;
    lastReport = now;
    listener?.();
  },
  /** AuthContext registers itself here; returns the unregister. */
  setListener(next: () => void): () => void {
    listener = next;
    return () => {
      if (listener === next) listener = null;
    };
  },
  /** Tests only: forget the last report so the throttle starts fresh. */
  resetForTests(): void {
    lastReport = Number.NEGATIVE_INFINITY;
  },
};

/** For onTouchStart props: reports a touch, ignoring the event. */
export function reportUserActivity(): void {
  UserActivitySignal.report();
}
