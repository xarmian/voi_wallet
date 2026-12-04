import { useEffect, useState, useSyncExternalStore } from 'react';
import { AccountType } from '@/types/wallet';
import {
  verifyFalconRecord,
  type FalconRecordCheck,
} from '@/services/wallet/falconRecordCheck';
import {
  falconRecordCheckGeneration,
  subscribeFalconRecordChecks,
} from '@/services/wallet/falconRecordCheckCache';
import { SessionKeyVault } from '@/services/secure/SessionKeyVault';
import { AppLockSignal } from '@/services/secure/appLockState';

/**
 * Whether Receive may show this account's address:
 *  - 'not-post-quantum': an ed25519 account, never checked;
 *  - 'checking': a post-quantum account whose record check is running;
 *  - a FalconRecordCheck result, of which only 'ok' shows the address.
 */
export type FalconReceiveGate =
  'not-post-quantum' | 'checking' | FalconRecordCheck;

function subscribeSession(onChange: () => void): () => void {
  const unsubscribers = [
    subscribeFalconRecordChecks(onChange),
    SessionKeyVault.subscribe(onChange),
    AppLockSignal.subscribe(onChange),
  ];
  return () => unsubscribers.forEach((unsubscribe) => unsubscribe());
}

/**
 * The session security state a check belongs to. It changes on a lock, an
 * unlock (PIN or biometric), a PIN change and a wipe, and not on a repeated
 * signal that changes nothing.
 */
function sessionSnapshot(): string {
  return [
    falconRecordCheckGeneration(),
    SessionKeyVault.currentEpoch(),
    AppLockSignal.isUnlocked() ? 1 : 0,
  ].join(':');
}

/**
 * Runs verifyFalconRecord for a post-quantum account (a pass is cached for the
 * session by the service). A result belongs to the account id and address it
 * checked and to the session it ran in, so switching accounts, a lock and an
 * unlock each read 'checking' until a new check ends. A check that ran while
 * the app was locked therefore runs again once it is unlocked. A check that
 * throws reads 'unreadable'.
 */
export function useFalconRecordCheck(
  account:
    | { id: string; address: string; type: AccountType | string }
    | null
    | undefined
): FalconReceiveGate {
  const session = useSyncExternalStore(subscribeSession, sessionSnapshot);
  const key =
    account?.type === AccountType.FALCON
      ? `${account.id}\n${account.address}\n${session}`
      : null;
  const [checked, setChecked] = useState<{
    key: string;
    result: FalconRecordCheck;
  } | null>(null);

  useEffect(() => {
    if (key === null) return;
    // The record is checked against the address this gate will show.
    const [id, address] = key.split('\n');
    let live = true;
    verifyFalconRecord(id, address).then(
      (result) => {
        if (live) setChecked({ key, result });
      },
      () => {
        if (live) setChecked({ key, result: 'unreadable' });
      }
    );
    return () => {
      live = false;
    };
  }, [key]);

  if (key === null) return 'not-post-quantum';
  return checked?.key === key ? checked.result : 'checking';
}
