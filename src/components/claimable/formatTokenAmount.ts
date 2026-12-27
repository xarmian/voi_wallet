import { formatBaseUnits } from '@/components/staking/format';
import { resolveLocale } from '@/utils/formatting';

const MAX_FRACTION = 6;

/**
 * Cut to six decimal places, except that a positive amount too small for them
 * keeps all its digits instead of reading as zero.
 *
 * Hermes leaves digits ungrouped when calling toLocaleString on a bigint.
 */
export function formatTokenAmount(amount: bigint, decimals: number): string {
  const readsAsZero =
    amount > 0n &&
    decimals > MAX_FRACTION &&
    amount < 10n ** BigInt(decimals - MAX_FRACTION);
  return formatBaseUnits(
    amount,
    decimals,
    readsAsZero ? decimals : MAX_FRACTION,
    resolveLocale()
  );
}
