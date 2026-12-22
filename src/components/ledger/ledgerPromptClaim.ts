import { useLayoutEffect, useSyncExternalStore } from 'react';

let claims = 0;
const listeners = new Set<() => void>();
const isClaimed = () => claims > 0;
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
function change(by: 1 | -1) {
  claims += by;
  [...listeners].forEach((listener) => listener());
}

/**
 * While active, the app-wide LedgerPromptHost draws nothing, because an inline
 * one draws the prompt. Hold it above the native Modal around the inline host:
 * a lock unmounts that Modal's children, and the app-wide prompt must not
 * appear before the Modal is back.
 */
export function useLedgerPromptClaim(active: boolean): void {
  // A layout effect, so both hosts never reach the screen together.
  useLayoutEffect(() => {
    if (!active) return;
    change(1);
    return () => change(-1);
  }, [active]);
}

export function useLedgerPromptClaimed(): boolean {
  return useSyncExternalStore(subscribe, isClaimed, isClaimed);
}
