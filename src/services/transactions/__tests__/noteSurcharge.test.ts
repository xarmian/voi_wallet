import { noteSurcharge } from '../pqFees';

it.each([
  [0, 0n],
  [1024, 0n],
  [1025, 1n],
  [1075, 6n],
  [1927, 91n],
  [3359, 234n],
  [4096, 308n],
] as const)(
  'charges the excess over 1024 bytes for %i bytes',
  (size, extra) => {
    expect(noteSurcharge(size, 1000n)).toBe(extra);
  }
);
it('rounds up only after multiplying by the network minimum', () => {
  expect(noteSurcharge(1034, 1001n)).toBe(2n);
});
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('@/services/network', () => ({
  NetworkService: { getInstance: () => ({}) },
}));
jest.mock('@/services/supabase', () => ({ getSupabaseClient: () => null }));
