import { errorKind } from '@/utils/logRedaction';

// Shared by the network cache and aggregation cache, without store imports.
let epoch = 0;
const listeners = new Set<() => void>();
export const getRekeyStatusEpoch = () => epoch;
export function invalidateRekeyStatus(): void {
  epoch++;
  // Runs right after a rekey is sent: a throwing listener must not reach the
  // sender and report the sent transaction as failed.
  for (const listener of Array.from(listeners)) {
    try {
      listener();
    } catch (error) {
      console.warn(
        '[rekeyStatusInvalidation] listener failed',
        errorKind(error)
      );
    }
  }
}
export function subscribeRekeyInvalidation(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
