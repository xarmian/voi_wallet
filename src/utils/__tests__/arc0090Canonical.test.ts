import { parseArc0090Uri } from '../arc0090Uri';
import { addressSpellings } from './addressSpellings';

describe('ARC-0090 address spelling', () => {
  it.each([
    ['payment', '?amount=100'],
    ['keyreg', '?type=keyreg'],
    ['appl', '?type=appl&app=123'],
  ])('canonicalizes the %s address', (type, suffix) => {
    const { canonical, alternatives } = addressSpellings();
    expect(parseArc0090Uri(`voi://${alternatives[0]}${suffix}`)).toMatchObject({
      type,
      address: canonical,
    });
  });

  it('canonicalizes foreign accounts in order and drops invalid entries', () => {
    const first = addressSpellings();
    const second = addressSpellings();
    const parsed = parseArc0090Uri(
      `voi://${first.canonical}?type=appl&app=123&account=${first.alternatives[1]}&account=invalid&account=${second.alternatives[2]}`
    );
    expect(parsed).toMatchObject({
      params: { account: [first.canonical, second.canonical] },
    });
  });

  it('canonicalizes the local state address in an app query', () => {
    const { canonical, alternatives } = addressSpellings();
    expect(
      parseArc0090Uri(`voi://app/123?algorandaddress=${alternatives[0]}`)
    ).toMatchObject({
      params: { algorandaddress: canonical },
    });
  });

  it('still rejects invalid payment, keyreg, and appl addresses', () => {
    for (const suffix of ['', '?type=keyreg', '?type=appl&app=123']) {
      expect(parseArc0090Uri(`voi://invalid${suffix}`)).toBeNull();
    }
  });
});
