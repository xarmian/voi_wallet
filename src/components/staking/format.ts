/**
 * Display formatting for staking amounts and rates, from bigints without
 * converting them to numbers.
 */
import { COMMISSION_DENOMINATOR } from '@/services/reti/abi';

interface Separators {
  group: string;
  decimal: string;
}

const separatorCache = new Map<string, Separators>();

function separators(locale: string | undefined): Separators {
  const key = locale ?? '';
  const cached = separatorCache.get(key);
  if (cached) return cached;
  let group = ',';
  let decimal = '.';
  try {
    const parts = new Intl.NumberFormat(locale).formatToParts(1234567.5);
    group = parts.find((p) => p.type === 'group')?.value ?? group;
    decimal = parts.find((p) => p.type === 'decimal')?.value ?? decimal;
  } catch {
    // Keep the defaults.
  }
  const result = { group, decimal };
  separatorCache.set(key, result);
  return result;
}

/**
 * `base` base units shown with `decimals`, grouped, cut (not rounded) to at
 * most `maxFraction` fraction digits.
 */
export function formatBaseUnits(
  base: bigint,
  decimals: number,
  maxFraction = 2,
  locale?: string
): string {
  const { group, decimal } = separators(locale);
  const negative = base < 0n;
  const abs = negative ? -base : base;
  const scale = 10n ** BigInt(decimals);
  const whole = (abs / scale)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, group);
  const fraction =
    decimals > 0
      ? (abs % scale)
          .toString()
          .padStart(decimals, '0')
          .slice(0, maxFraction)
          .replace(/0+$/, '')
      : '';
  return `${negative ? '-' : ''}${whole}${fraction ? decimal + fraction : ''}`;
}

/** Hundredths of a percent (basis points) as "12.34%". */
export function formatBps(bps: bigint, locale?: string): string {
  return `${formatBaseUnits(bps, 2, 2, locale)}%`;
}

/** A validator's commission (out of 1,000,000) as "5%" or "7.5%". */
export function formatCommission(
  percentToValidator: bigint,
  locale?: string
): string {
  // Four decimals of a percent: 50,000 of 1,000,000 is 5%.
  const hundredths = (percentToValidator * 10_000n) / COMMISSION_DENOMINATOR;
  return formatBps(hundredths, locale);
}

/** "ABCDEF…WXYZ" for an address. */
export function shortAddress(address: string): string {
  return address.length > 12
    ? `${address.slice(0, 6)}…${address.slice(-4)}`
    : address;
}

/**
 * A moment in milliseconds as whole seconds, the contracts' timestamp unit.
 * The screens pass when the list was read, so a render stays pure.
 */
export function toSeconds(ms: number | null): bigint {
  return BigInt(Math.floor((ms ?? 0) / 1000));
}
