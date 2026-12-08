jest.mock('@/store/walletStore', () => ({
  useWalletStore: { getState: () => ({ wallet: undefined }) },
}));
import { signingSummary } from '../signingSummary';
it('formats payments and uint64 amounts exactly', () => {
  expect(
    signingSummary([{ amount: 12500000n, to: 'ABCDEFGH1234WXYZ' }], 'VOI', {})
  ).toBe('Send 12.5 VOI to ABCD…WXYZ');
  expect(
    signingSummary(
      [{ amount: 18446744073709551615n, to: 'ABCDWXYZ' }],
      'VOI',
      {}
    )
  ).toContain('18446744073709.551615');
});
it('never guesses asset decimals', () => {
  expect(
    signingSummary([{ amount: 123n, assetId: 42n, to: 'ABCDWXYZ' }], 'VOI', {})
  ).toContain('123 base units (Asset #42)');
});
it('summarizes groups and unreadable entries and sanitizes dApp text', () => {
  expect(signingSummary([{}, {}], 'VOI', {}, 'example.org')).toBe(
    'Sign 2 transactions for example.org'
  );
  expect(signingSummary([{}], 'VOI', {}, 'a\n' + 'b'.repeat(100))).not.toMatch(
    /\n/
  );
  expect(signingSummary([{}], 'VOI', {}, 'a'.repeat(100)).length).toBeLessThan(
    110
  );
});
it('names no requester for a group the wallet built', () => {
  expect(signingSummary([{}, {}, {}, {}], 'ALGO', {})).toBe(
    'Sign 4 transactions'
  );
  expect(signingSummary([{}], 'ALGO', {})).toBe('Sign 1 transaction');
  expect(signingSummary([{}, {}], 'ALGO', {}, undefined)).not.toMatch(/ for /);
});
it('keeps the requester when one is given, with the dApp fallback', () => {
  expect(signingSummary([{}, {}, {}, {}], 'ALGO', {}, 'example.org')).toBe(
    'Sign 4 transactions for example.org'
  );
  expect(signingSummary([{}, {}], 'ALGO', {}, 'Unknown website')).toBe(
    'Sign 2 transactions for Unknown website'
  );
  expect(signingSummary([{}], 'ALGO', {}, '\u202e')).toBe(
    'Sign 1 transaction for the dApp'
  );
});
it('a single send reads the same with or without a requester', () => {
  const send = [{ amount: 1_000_000n, to: 'ABCDEFGH1234WXYZ' }];
  expect(signingSummary(send, 'ALGO', {})).toBe('Send 1 ALGO to ABCD…WXYZ');
  expect(signingSummary(send, 'ALGO', {}, 'example.org')).toBe(
    'Send 1 ALGO to ABCD…WXYZ'
  );
});
it('strips every bidi control from dApp text, including LRM/RLM/ALM', () => {
  for (const mark of ['؜', '‎', '‏', '‪', '‮', '⁦', '⁩']) {
    expect(signingSummary([{}], 'VOI', {}, `evil${mark}gro.elpmaxe`)).toBe(
      'Sign 1 transaction for evil gro.elpmaxe'
    );
  }
});
