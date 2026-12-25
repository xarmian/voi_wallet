// WalletConnect Verify's verdict on the website a proposal or request came
// from. Pure: reads the SDK's context, never throws, logs nothing.
import { stripDappText } from '@/utils/dappText';
import type { DappVerify, VerifyValidation } from './types';

const VALIDATIONS: readonly string[] = ['VALID', 'INVALID', 'UNKNOWN'];

/**
 * The SDK's `verifyContext` as a DappVerify, or undefined when it is missing
 * or malformed. The origin is cleaned for display; only a boolean true counts
 * as a scam report.
 */
export function readVerifyContext(raw: unknown): DappVerify | undefined {
  try {
    if (!raw || typeof raw !== 'object') return undefined;
    const verified: unknown = (raw as { verified?: unknown }).verified;
    if (!verified || typeof verified !== 'object') return undefined;
    const { validation, origin, isScam } = verified as Record<string, unknown>;
    if (typeof validation !== 'string' || !VALIDATIONS.includes(validation))
      return undefined;
    return {
      validation: validation as VerifyValidation,
      origin: stripDappText(origin),
      isScam: isScam === true,
    };
  } catch {
    return undefined;
  }
}

/**
 * This request's own Verify result, re-read through readVerifyContext from the
 * `verify` the service put on it. Undefined for WalletConnect v1 (no Verify),
 * when the request has none, or on malformed input. Never throws.
 */
export function requestVerifyOf(
  requestEvent: unknown,
  version: number | undefined
): DappVerify | undefined {
  try {
    if (version === 1) return undefined;
    if (!requestEvent || typeof requestEvent !== 'object') return undefined;
    const verify: unknown = (requestEvent as { verify?: unknown }).verify;
    return readVerifyContext({ verified: verify });
  } catch {
    return undefined;
  }
}

/** What the connect and signing reviews show for a Verify result. */
export type VerifyVerdict =
  | { kind: 'none' }
  | { kind: 'verified' }
  /** The connection has no way to verify a website (WalletConnect v1). */
  | { kind: 'unverified' }
  | { kind: 'mismatch'; origin: string }
  | { kind: 'scam'; origin: string };

export const NO_VERDICT: VerifyVerdict = { kind: 'none' };
/** The verdict for every v1 proposal and request, whatever its payload says. */
export const V1_VERDICT: VerifyVerdict = { kind: 'unverified' };

/**
 * The origin Verify saw, or '' when it is empty or the same website as the
 * one the dApp names (so the copy does not name one website twice).
 */
function distinctOrigin(origin: string, claimedUrl: string): string {
  if (!origin) return '';
  try {
    if (new URL(origin).origin === new URL(claimedUrl).origin) return '';
  } catch {
    if (origin === claimedUrl) return '';
  }
  return origin;
}

/**
 * The verdict for `verify` against the URL the dApp names. A scam report wins
 * over every validation; UNKNOWN reads as no verdict, because its origin is
 * only the dApp's own claim.
 */
export function verifyVerdict(
  verify: DappVerify | undefined,
  claimedUrl: string
): VerifyVerdict {
  if (!verify) return NO_VERDICT;
  if (verify.isScam)
    return { kind: 'scam', origin: distinctOrigin(verify.origin, claimedUrl) };
  if (verify.validation === 'INVALID')
    return {
      kind: 'mismatch',
      origin: distinctOrigin(verify.origin, claimedUrl),
    };
  if (verify.validation === 'VALID') return { kind: 'verified' };
  return NO_VERDICT;
}
