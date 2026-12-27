import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { AccountSecureStorage, type PinThrottleState } from '@/services/secure';

export function pinLockoutMsLeft(
  state: PinThrottleState | null,
  now = Date.now()
) {
  return Math.max(0, (state?.lockedUntil ?? 0) - now);
}

export function usePinThrottle(active: boolean) {
  const [state, setState] = useState<PinThrottleState | null>(null);
  const [now, setNow] = useState(Date.now);
  const session = useRef<symbol | null>(null);

  const refresh = useCallback(async () => {
    const current = session.current;
    let next: PinThrottleState | null;
    try {
      next = await AccountSecureStorage.getPinThrottleState();
    } catch {
      // checkPin still enforces the stored lockout if its status is unavailable.
      next = null;
    }
    if (current !== null && current === session.current) {
      setState(next);
      setNow(Date.now());
    }
    return next;
  }, []);

  useLayoutEffect(() => {
    if (!active) return;
    // A read from a previous open must stay stale even after a quick reopen.
    session.current = Symbol();
    void refresh();
    return () => {
      session.current = null;
    };
  }, [active, refresh]);

  const msLeft = pinLockoutMsLeft(state, now);
  const locked = msLeft > 0;
  useEffect(() => {
    if (!active || !locked) return;
    const timer = setInterval(() => {
      const tick = Date.now();
      setNow(tick);
      if (pinLockoutMsLeft(state, tick) === 0) {
        clearInterval(timer);
        void refresh();
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [active, locked, state, refresh]);

  return {
    locked,
    msLeft,
    attemptsRemaining: state?.attemptsRemaining ?? null,
    refresh,
  };
}
