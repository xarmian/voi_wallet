/**
 * Before Receive or a QR shows a post-quantum address, check that the key
 * this device holds for the record really derives that address. A record
 * whose stored entropy derives another address would take funds nobody here
 * can spend, so anything but a pass blocks Receive.
 *
 * The slot is read through the vault gate with no side effects
 * (AccountSecureStorage.inspectSecretSlot: no key cache, no re-wrap, no fresh
 * PIN prompt). The derived address covers the salt too, since the address is
 * built from the public key and the canonical salt. A pass is remembered per
 * account id for the session; a lock or a wipe forgets it, and a check that
 * a lock or wipe interrupts is not a pass.
 */
import { AccountType } from '@/types/wallet';
import { AccountSecureStorage } from '@/services/secure/AccountSecureStorage';
import { whenFalconReady } from '@/services/secure/falcon/falconReady';
import { MultiAccountWalletService } from './index';
import {
  falconRecordCheckGeneration,
  falconRecordPassed,
  rememberFalconRecordPass,
} from './falconRecordCheckCache';

/**
 *  - 'ok': the stored entropy derives the record's address;
 *  - 'mismatch': it derives another address;
 *  - 'missing': the slot is empty;
 *  - 'unreadable': it could not be checked (a locked vault, a read failure, or
 *    something in the slot that is not 32 bytes of entropy);
 *  - 'unavailable': this device can't use post-quantum accounts.
 */
export type FalconRecordCheck =
  'ok' | 'mismatch' | 'missing' | 'unreadable' | 'unavailable';

/**
 * `expectedAddress` is the address the caller will show, copy or share. A
 * record stored at another address is a 'mismatch', with no slot read and no
 * pass remembered: a pass for the record's address says nothing about it.
 *
 * @throws when the id is not a post-quantum record in this wallet
 */
export async function verifyFalconRecord(
  accountId: string,
  expectedAddress?: string
): Promise<FalconRecordCheck> {
  // A lock or wipe during the check voids it (falconRecordCheckCache).
  const checkedAt = falconRecordCheckGeneration();
  const wallet = await MultiAccountWalletService.readWalletStrict();
  const account = wallet?.accounts.find((a) => a.id === accountId);
  if (!account || account.type !== AccountType.FALCON) {
    throw new Error('Not a post-quantum account in this wallet');
  }
  if (expectedAddress !== undefined && account.address !== expectedAddress) {
    return 'mismatch';
  }
  if (falconRecordPassed(account.id, account.address)) return 'ok';
  if (!(await whenFalconReady())) return 'unavailable';

  let state;
  try {
    state = (
      await AccountSecureStorage.inspectSecretSlot(
        account.id,
        account.address,
        'falcon'
      )
    ).state;
  } catch {
    return 'unreadable';
  }
  switch (state) {
    case 'key-matches':
      // The session ended while the key was read: this pass doesn't count.
      return rememberFalconRecordPass(account.id, account.address, checkedAt)
        ? 'ok'
        : 'unreadable';
    case 'key-other':
      return 'mismatch';
    case 'empty':
      return 'missing';
    default:
      return 'unreadable';
  }
}
