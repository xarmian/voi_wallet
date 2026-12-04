/**
 * Starts the shared Falcon self-test (falconReady.ts) at app start when the
 * wallet it loaded holds a post-quantum account. The run itself waits for an
 * idle slot. Otherwise the screens that offer post-quantum accounts (Create
 * Account, phrase import, Rekey, Experimental Features) start it on mount.
 */
import { AccountType } from '@/types/wallet';
import { startFalconSelfTest } from './falconReady';

/**
 * Starts the shared run when one of these accounts is post-quantum, so
 * Receive, the phrase and backups find it already done. True when started.
 */
export function startFalconSelfTestIfHeld(
  accounts: readonly { type: AccountType | string }[] | null | undefined
): boolean {
  if (!accounts?.some((account) => account.type === AccountType.FALCON)) {
    return false;
  }
  void startFalconSelfTest();
  return true;
}
