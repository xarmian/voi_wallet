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
