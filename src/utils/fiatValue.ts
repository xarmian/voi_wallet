import type { NetworkConfiguration } from '@/types/network';
import type { AccountBalance } from '@/types/wallet';

/** A whole-unit number from base units, converting a BigInt explicitly. */
function toUnits(amount: number | bigint, decimals: number): number {
  const base = typeof amount === 'bigint' ? Number(amount) : amount;
  return base / 10 ** decimals;
}

/** Price services can return zero when a quote is unavailable. */
export function usableNativePrice(
  price: number | undefined
): number | undefined {
  return price !== undefined && Number.isFinite(price) && price > 0
    ? price
    : undefined;
}

export function fiatValueOfNative(
  { amount, nativePrice }: Pick<AccountBalance, 'amount' | 'nativePrice'>,
  cfg: Pick<NetworkConfiguration, 'nativeDecimals'>
): number | null {
  const price = usableNativePrice(nativePrice);
  if (price === undefined) return amount > 0 ? null : 0;
  return toUnits(amount, cfg.nativeDecimals) * price;
}

/**
 * Returns the balance in USD, or null if a positive native amount has no
 * usable price. Assets without usable USD unit prices count as nothing.
 */
export function fiatValueOfBalance(
  balance: Pick<AccountBalance, 'amount' | 'assets' | 'nativePrice'>,
  cfg: Pick<NetworkConfiguration, 'nativeDecimals'>
): number | null {
  let total = fiatValueOfNative(balance, cfg);
  if (total === null) return null;
  for (const asset of balance.assets ?? []) {
    const unitPrice = asset.usdValue ? parseFloat(asset.usdValue) : NaN;
    if (Number.isFinite(unitPrice))
      total += toUnits(asset.amount, asset.decimals) * unitPrice;
  }
  return total;
}
