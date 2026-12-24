import {
  TransactionExpiredError,
  TransactionRejectedError,
} from '@/types/network';

/** Provably not on chain. After any other error the payment may still land. */
export function cannotLand(error: unknown) {
  const cause = error instanceof Error ? error.cause : undefined;
  return (
    cause instanceof TransactionRejectedError ||
    cause instanceof TransactionExpiredError
  );
}
