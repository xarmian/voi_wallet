/**
 * Réti errors and the mapping of a simulate failure to what the person is
 * told.
 */
import { withTimeout } from '@/utils/withTimeout';

export type RetiErrorKind =
  | 'belowMinimum'
  | 'noPoolRoom'
  | 'validatorCapped'
  | 'gatingNotMet'
  | 'sunsetted'
  | 'insufficientBalance'
  | 'withdrawBelowMinimum'
  | 'simulateFailed'
  | 'timeout'
  | 'notConfigured'
  | 'readFailed'
  | 'nodeTooOld'
  | 'feeTooHigh'
  | 'unverifiedPool'
  | 'groupInvalid';

export class RetiError extends Error {
  constructor(
    public readonly kind: RetiErrorKind,
    message: string
  ) {
    super(message);
    this.name = 'RetiError';
  }
}

const FAILURES: [RegExp, RetiErrorKind, string][] = [
  [
    /must stake at least the minimum/i,
    'belowMinimum',
    'The amount is below the minimum stake.',
  ],
  [/no pool available/i, 'noPoolRoom', 'No pool of this validator has room.'],
  [
    /hard cap/i,
    'validatorCapped',
    'This validator has reached its stake limit.',
  ],
  [
    /minimum balance of validator defined token|must be created by|identical to the asset|\bnfd\b/i,
    'gatingNotMet',
    "This account doesn't meet the validator's entry requirement.",
  ],
  [
    /past its sunsetting/i,
    'sunsetted',
    'This validator is no longer taking stake.',
  ],
  [/overspend/i, 'insufficientBalance', 'The balance is too low.'],
  [
    /cannot reduce balance below minimum/i,
    'withdrawBelowMinimum',
    'That would leave less than the pool minimum.',
  ],
];

/**
 * Untrusted text made safe to show: control and direction-override characters
 * become spaces, and it is cut to 60 characters (as safeDappText does; kept
 * here so the read modules don't load the signing summary's dependencies).
 */
export function safeText(value: string): string {
  return value
    .replace(
      /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g,
      ' '
    )
    .trim()
    .slice(0, 60);
}

/**
 * A node's failure message without the wrapping that hides its reason: the
 * leading "transaction <id>:" and every "logic eval error:" and
 * "inner tx N failed:".
 */
function failureReason(message: string): string {
  return message
    .replace(/^\s*transaction [A-Z2-7]{52}:\s*/, '')
    .replace(/(logic eval error|inner tx \d+ failed):\s*/g, '');
}

/** The RetiError a simulate failure message stands for. */
export function mapSimulateFailure(message: string): RetiError {
  for (const [pattern, kind, text] of FAILURES)
    if (pattern.test(message)) return new RetiError(kind, text);
  return new RetiError(
    'simulateFailed',
    `The network refused this: ${safeText(failureReason(message))}`
  );
}

/** Every node read gives up after this long. */
export const READ_TIMEOUT_MS = 15_000;

/** A node read bounded by READ_TIMEOUT_MS. */
export function timed<T>(request: Promise<T>): Promise<T> {
  return withTimeout(
    request,
    READ_TIMEOUT_MS,
    () => new RetiError('timeout', 'The node took too long to answer.')
  );
}

/** True for a node's "not found" answer. */
export function isNotFound(error: unknown): boolean {
  const status =
    (error as { status?: unknown; response?: { status?: unknown } })?.status ??
    (error as { response?: { status?: unknown } })?.response?.status;
  return status === 404;
}
