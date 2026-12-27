import { formatTokenAmount } from '../formatTokenAmount';

jest.mock('@/store/walletStore', () => ({
  useWalletStore: {
    getState: () => ({ wallet: { settings: { numberLocale: 'en-US' } } }),
  },
}));

it('groups large amounts when bigint toLocaleString returns plain digits', () => {
  const spy = jest
    .spyOn(BigInt.prototype, 'toLocaleString')
    .mockImplementation(function (this: bigint) {
      return this.toString();
    });

  try {
    expect(formatTokenAmount(12_345_678_000_000n, 6)).toBe('12,345,678');
    expect(formatTokenAmount(1_234_567_891_234n, 6)).toBe('1,234,567.891234');
  } finally {
    spy.mockRestore();
  }
});
