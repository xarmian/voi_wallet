/**
 * Splits at the first '?' only: a query may hold more of them, and what follows
 * must not be lost.
 */
export function splitQuery(uri: string): [string, string | undefined] {
  const start = uri.indexOf('?');
  return start === -1
    ? [uri, undefined]
    : [uri.slice(0, start), uri.slice(start + 1)];
}

/**
 * False when a payment link names an asset that can't be read exactly, or more
 * than one. Dropping it instead would turn the request into a payment in the
 * native currency.
 */
export function hasValidPaymentAsset(params: URLSearchParams): boolean {
  const assets = params.getAll('asset');
  return (
    assets.length <= 1 &&
    assets.every(
      (value) => /^\d+$/.test(value) && Number.isSafeInteger(Number(value))
    )
  );
}
