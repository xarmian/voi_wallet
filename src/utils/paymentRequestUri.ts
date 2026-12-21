import type { NetworkConfiguration } from '@/types/network';

export function paymentRequestPrefix(
  network: Pick<NetworkConfiguration, 'uriSchemes' | 'uriAliases'>
): string | null {
  if (network.uriSchemes.length) return network.uriSchemes[0] + '://';
  if (network.uriAliases.length)
    return 'algorand://net:' + network.uriAliases[0] + '/';
  return null;
}

interface PaymentRequestInput {
  prefix: string;
  address: string;
  amount: string;
  decimals: number;
  assetId?: number;
  label?: string;
  note?: string;
}

type RequestErrors = { amount?: string; label?: string; note?: string };

export function buildPaymentRequestUri(input: PaymentRequestInput): {
  uri: string | null;
  errors: RequestErrors;
} {
  const { amount, decimals, assetId } = input;
  const errors: RequestErrors = {};
  const params: string[] = [];
  let units = '';
  if (
    assetId !== undefined &&
    (!Number.isSafeInteger(assetId) || assetId <= 0)
  ) {
    errors.amount = 'Enter a numeric asset ID above 0.';
  } else if (!Number.isInteger(decimals) || decimals < 0 || decimals > 19) {
    errors.amount = 'Enter a whole number from 0 to 19.';
  } else if (amount) {
    const [whole, fraction = ''] = amount.split('.');
    if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(amount)) {
      errors.amount = 'Enter an amount of zero or more, such as 25.5.';
    } else if (fraction.length > decimals) {
      errors.amount =
        decimals === 0
          ? 'Enter a whole number.'
          : `Use at most ${decimals} decimal ${decimals === 1 ? 'place' : 'places'}.`;
    } else {
      // Keep all digits exact, including values above Number.MAX_SAFE_INTEGER.
      units = (whole + fraction.padEnd(decimals, '0')).replace(/^0+(?=\d)/, '');
      if (units.length > 17 || BigInt(units) > 10_000_000_000_000_000n) {
        errors.amount = 'The amount exceeds 10,000,000,000,000,000 base units.';
      } else {
        params.push('amount=' + units);
      }
    }
  }
  if (assetId !== undefined) params.push('asset=' + assetId);
  for (const field of ['label', 'note'] as const) {
    const value = input[field];
    if (!value) continue;
    const limit = field === 'label' ? 100 : 1000;
    if (value.includes('%')) errors[field] = "A % sign can't be used here.";
    else if (/[\uD800-\uDFFF]/u.test(value))
      errors[field] = 'Remove the incomplete character.';
    else if (Array.from(value).length > limit)
      errors[field] = `Use at most ${limit} characters.`;
    else params.push(field + '=' + encodeURIComponent(value));
  }
  if (!units || units === '0' || Object.keys(errors).length)
    return { uri: null, errors };

  const uri = input.prefix + input.address + '?' + params.join('&');
  // The escaped URI is ASCII. A version 40 QR at level M holds 2,331 bytes.
  if (uri.length > 2331) {
    errors.note = 'This link is too long for a QR code. Shorten the entry.';
    return { uri: null, errors };
  }
  return { uri, errors };
}
