import algosdk from 'algosdk';

/**
 * The canonical spelling of an Algorand address, or null when `input` is not
 * a valid address. A 58-character address carries 2 unused bits in its last
 * character, so up to four spellings decode to the same key; only the one
 * re-encoded from the key is canonical. Never throws. Does not trim or change
 * case: callers decide that.
 */
export function canonicalAddress(input: string): string | null {
  try {
    if (typeof input !== 'string' || !algosdk.isValidAddress(input))
      return null;
    return algosdk.encodeAddress(algosdk.decodeAddress(input).publicKey);
  } catch {
    return null;
  }
}
