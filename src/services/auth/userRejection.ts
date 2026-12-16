import { LedgerUserRejectedError } from '@/types/wallet';

export const SIGNING_CANCELED = 'Signing cancelled';

export function isSigningCanceled(error: unknown): boolean {
  return error instanceof Error && error.message === SIGNING_CANCELED;
}

const LEDGER_USER_REJECTED = 'LEDGER_USER_REJECTED';

/**
 * The exact messages this codebase produces when the user rejects a request or
 * the flow aborts its own signing, compared trimmed and lower-cased:
 * - 'Transaction cancelled by user': TransactionService's Ledger rejection
 *   rethrows and the controller's cancel();
 * - 'Transaction rejected on Ledger device' / 'Action rejected on Ledger
 *   device': LedgerAlgorandService.normalizeLedgerError;
 * - 'Ledger device rejected the request': LedgerUserRejectedError's default;
 * - 'Signing cancelled': the signers after an abort.
 */
const USER_REJECTION_MESSAGES: ReadonlySet<string> = new Set([
  'transaction cancelled by user',
  'transaction rejected on ledger device',
  'action rejected on ledger device',
  'ledger device rejected the request',
  SIGNING_CANCELED.toLowerCase(),
]);

function messageOf(error: unknown): string | null {
  if (typeof error === 'string') return error;
  if (typeof error !== 'object' || error === null) return null;
  const message = (error as { message?: unknown }).message;
  return typeof message === 'string' ? message : null;
}

/**
 * True only for a user rejection or our own abort: a LedgerUserRejectedError
 * (or its code, when the prototype was lost) or one of the known messages
 * above, matched whole. A build, simulate or custody error that merely
 * contains "cancel", "reject", "denied" or "refused" is not a rejection.
 */
export function isUserRejection(error: unknown): boolean {
  if (error instanceof LedgerUserRejectedError) return true;
  if (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === LEDGER_USER_REJECTED
  ) {
    return true;
  }
  const message = messageOf(error);
  return (
    message !== null &&
    USER_REJECTION_MESSAGES.has(message.trim().toLowerCase())
  );
}
