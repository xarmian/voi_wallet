import { useEffect, useState } from 'react';
import { AccountType } from '@/types/wallet';
import {
  verifyFalconRecord,
  type FalconRecordCheck,
} from '@/services/wallet/falconRecordCheck';

/**
 * Whether Receive may show this account's address:
 *  - 'not-post-quantum': an ed25519 account, never checked;
 *  - 'checking': a post-quantum account whose record check is running;
 *  - a FalconRecordCheck result, of which only 'ok' shows the address.
 */
export type FalconReceiveGate =
  'not-post-quantum' | 'checking' | FalconRecordCheck;

/**
 * Runs verifyFalconRecord for a post-quantum account (a pass is cached for the
 * session by the service). A result belongs to the account id and address it
 * checked, so switching accounts reads 'checking' until the new check ends.
 * A check that throws reads 'unreadable'.
 */
export function useFalconRecordCheck(
  account:
    | { id: string; address: string; type: AccountType | string }
    | null
    | undefined
): FalconReceiveGate {
  const key =
    account?.type === AccountType.FALCON
      ? `${account.id}\n${account.address}`
      : null;
  const [checked, setChecked] = useState<{
    key: string;
    result: FalconRecordCheck;
  } | null>(null);

  useEffect(() => {
    if (key === null) return;
    const [id] = key.split('\n');
    let live = true;
    verifyFalconRecord(id).then(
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
