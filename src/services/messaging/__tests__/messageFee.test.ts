import { messageFeeFor } from '../messageFee';

jest.mock('@/services/secure/keyManager', () => ({}));

describe('messageFeeFor', () => {
  it.each([
    [419, 1000n],
    [420, 1001n],
    [850, 1077n],
  ] as const)('quotes the full fee for %i ASCII bytes', (bytes, expected) => {
    expect(
      messageFeeFor({ fee: 1000n, minFee: 1000n }, 'x'.repeat(bytes))
    ).toBe(expected);
  });

  it('uses the network minimum for the surcharge on a Falcon message', () => {
    expect(messageFeeFor({ fee: 3000n, minFee: 1000n }, 'é'.repeat(300))).toBe(
      3033n
    );
  });
});
