import type { NetworkConfiguration } from '@/types/network';
import type { AccountBalance } from '@/types/wallet';

/** A whole-unit number from base units, converting a BigInt explicitly. */
function toUnits(amount: number | bigint, decimals: number): number {
  const base = typeof amount === 'bigint' ? Number(amount) : amount;
  return base / 10 ** decimals;
}

/**
 * The fiat (USD) value of one network's balance: the native amount at its
 * price, plus each asset at its unit price. Unpriced parts count as nothing.
 */
export function fiatValueOfBalance(
  balance: Pick<AccountBalance, 'amount' | 'assets' | 'nativePrice'>,
  cfg: Pick<NetworkConfiguration, 'nativeDecimals'>
): number {
  let total = 0;
  if (balance.nativePrice)
    total += toUnits(balance.amount, cfg.nativeDecimals) * balance.nativePrice;
  for (const asset of balance.assets ?? []) {
    const unitPrice = asset.usdValue ? parseFloat(asset.usdValue) : NaN;
    if (Number.isFinite(unitPrice))
      total += toUnits(asset.amount, asset.decimals) * unitPrice;
  }
  return total;
}
