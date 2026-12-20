import { canonicalAddress } from '../canonicalAddress';
import { addressSpellings } from './addressSpellings';

describe('canonicalAddress', () => {
  it('preserves a canonical address', () => {
    const { canonical } = addressSpellings();
    expect(canonicalAddress(canonical)).toBe(canonical);
  });

  it('returns the same address for all four valid spellings', () => {
    const { canonical, alternatives } = addressSpellings();
    for (const spelling of [canonical, ...alternatives]) {
      expect(canonicalAddress(spelling)).toBe(canonical);
    }
  });

  it('returns null without throwing, trimming, or changing case', () => {
    const { canonical } = addressSpellings();
    for (const input of [
      'invalid',
      '',
      canonical.slice(1),
      canonical.toLowerCase(),
      ` ${canonical} `,
      null,
      undefined,
      42,
      {},
      Symbol(),
    ]) {
      expect(canonicalAddress(input as string)).toBeNull();
    }
  });
});
