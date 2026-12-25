import type { AccountBalance } from '@/types/wallet';

export const TOKENS_UNAVAILABLE_TEXT = "Some tokens couldn't be loaded";

/** Shown in place of an amount whose decimals are not known. */
export const UNKNOWN_AMOUNT_TEXT = 'Unknown amount';

/**
 * Whether an asset missing from `balance` may still be held: some are still
 * loading, or the token service could not be read.
 */
export function isAssetListIncomplete(
  balance:
    | Pick<AccountBalance, 'unresolvedAssets' | 'tokensUnavailable'>
    | null
    | undefined
): boolean {
  return !!balance?.unresolvedAssets || !!balance?.tokensUnavailable;
}

/** Says that `balance` lacks assets it could not name or count, or null. */
export function unresolvedAssetsText(
  balance:
    Pick<AccountBalance, 'unresolvedAssets' | 'tokensUnavailable'> | undefined
): string | null {
  const count = balance?.unresolvedAssets ?? 0;
  const parts: string[] = [];
  if (count > 0)
    parts.push(
      count === 1
        ? '1 asset is still loading'
        : `${count} assets are still loading`
    );
  if (balance?.tokensUnavailable) parts.push(TOKENS_UNAVAILABLE_TEXT);
  return parts.join('. ') || null;
}

/** The base-unit amount of a held asset `balance` could not name, if it is one. */
export function unresolvedAssetAmount(
  balance: Pick<AccountBalance, 'unresolvedHoldings'> | null | undefined,
  assetId: number
): bigint | undefined {
  const holding = balance?.unresolvedHoldings?.find(
    (h) => h.assetId === assetId
  );
  return holding && BigInt(holding.amount);
}
