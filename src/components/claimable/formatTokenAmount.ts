import { formatBaseUnits } from '@/components/staking/format';
import { resolveLocale } from '@/utils/formatting';

/** Hermes leaves digits ungrouped when calling toLocaleString on a bigint. */
export function formatTokenAmount(amount: bigint, decimals: number): string {
  return formatBaseUnits(amount, decimals, 6, resolveLocale());
}
