import { errorKind } from '@/utils/logRedaction';

type Activity = Readonly<{ kind: 'chat-key' | 'sign'; deviceId: string }>;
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
  fn: () => Promise<T>
): Promise<T> {
  const activity = Object.freeze({ kind, deviceId });
  try {
    publish(activity);
    return await fn();
  } finally {
    if (current === activity) publish(null);
  }
}
