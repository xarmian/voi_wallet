import type { V1PairingState } from '@/services/walletconnect/v1/types';

/** The followed v1 link as the screens see it, set by the test. */
export function fakePairing() {
  let state: V1PairingState = null;
  const listeners = new Set<() => void>();
  const set = (next: V1PairingState) => {
    state = next;
    listeners.forEach((listener) => listener());
  };
  return {
    set,
    listenerCount: () => listeners.size,
    getPairing: () => state,
    subscribePairing: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    cancelPairing: jest.fn(() => set(null)),
    retryPairing: jest.fn(() => set({ phase: 'connecting' })),
  };
}
