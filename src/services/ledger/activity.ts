import { errorKind } from '@/utils/logRedaction';
import { ledgerTransportService } from './transport';

export type LedgerActivityStep = 'first' | 'repeat';
type Activity = Readonly<{
  kind: 'chat-key' | 'sign';
  deviceId: string;
  step: LedgerActivityStep;
  cancel: () => void;
}>;
let current: Activity | null = null;
const listeners = new Set<() => void>();
export const getLedgerActivity = () => current;
export function subscribeLedgerActivity(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
function publish(activity: Activity | null) {
  current = activity;
  for (const listener of listeners) {
    try {
      listener();
    } catch (error) {
      console.warn('Ledger activity listener failed', errorKind(error));
    }
  }
}

export async function withLedgerActivity<T>(
  kind: Activity['kind'],
  deviceId: string,
  fn: (signal: AbortSignal) => Promise<T>,
  outerSignal?: AbortSignal,
  step: LedgerActivityStep = 'first'
): Promise<T> {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  const activity = Object.freeze({ kind, deviceId, step, cancel });
  const disconnect = () => {
    if (current !== activity) return;
    void ledgerTransportService.disconnect().catch((error) => {
      console.warn('Ledger disconnect failed', errorKind(error));
    });
  };
  controller.signal.addEventListener('abort', disconnect, { once: true });
  outerSignal?.addEventListener('abort', cancel);
  try {
    publish(activity);
    if (outerSignal?.aborted) cancel();
    return await fn(controller.signal);
  } finally {
    outerSignal?.removeEventListener('abort', cancel);
    controller.signal.removeEventListener('abort', disconnect);
    if (current === activity) publish(null);
  }
}
