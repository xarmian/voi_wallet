import type { AccountBalance } from '@/types/wallet';

/** Says that `balance` lacks assets it could not name or count, or null. */
export function unresolvedAssetsText(
  balance: Pick<AccountBalance, 'unresolvedAssets'> | undefined
): string | null {
  const count = balance?.unresolvedAssets ?? 0;
  if (count <= 0) return null;
  return count === 1
    ? '1 asset is still loading'
    : `${count} assets are still loading`;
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
