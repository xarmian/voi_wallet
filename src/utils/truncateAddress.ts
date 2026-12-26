/**
 * The one short form of an account address: "ABCDEF...WXYZ". It does no
 * checking, so an empty address stays empty and a string too short to shorten
 * comes back whole; `formatAddress` in `utils/address` also validates.
 */
export function truncateAddress(address: string): string {
  if (!address) return '';
  if (address.length <= 10) return address;
  return `${address.slice(0, 6)}...${address.slice(-4)}`;
}
