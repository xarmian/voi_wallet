jest.mock('@/store/walletStore', () => ({
  useWalletStore: { getState: () => ({ wallet: undefined }) },
}));
import { safeDappText, signingSummary, stripDappText } from '../signingSummary';
it('formats payments and uint64 amounts exactly', () => {
  expect(
    signingSummary([{ amount: 12500000n, to: 'ABCDEFGH1234WXYZ' }], 'VOI', {})
  ).toBe('Send 12.5 VOI to ABCDEF...WXYZ');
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
  expect(signingSummary(send, 'ALGO', {})).toBe('Send 1 ALGO to ABCDEF...WXYZ');
  expect(signingSummary(send, 'ALGO', {}, 'example.org')).toBe(
    'Send 1 ALGO to ABCDEF...WXYZ'
  );
});
it('strips every bidi control from dApp text, including LRM/RLM/ALM', () => {
  for (const mark of ['؜', '‎', '‏', '‪', '‮', '⁦', '⁩']) {
    expect(signingSummary([{}], 'VOI', {}, `evil${mark}gro.elpmaxe`)).toBe(
      'Sign 1 transaction for evil gro.elpmaxe'
    );
  }
});

it.each([
  ['ZERO WIDTH SPACE', '\u200b'],
  ['ZERO WIDTH NON-JOINER', '\u200c'],
  ['ZERO WIDTH JOINER', '\u200d'],
  ['WORD JOINER', '\u2060'],
  ['ZERO WIDTH NO-BREAK SPACE', '\ufeff'],
])('removes %s from dApp text', (_name, char) => {
  expect(safeDappText(`pay${char}pal`)).toBe('paypal');
});
it.each([
  ['LINE SEPARATOR', '\u2028'],
  ['PARAGRAPH SEPARATOR', '\u2029'],
])('turns %s in dApp text into a space', (_name, char) => {
  expect(safeDappText(`first${char}second`)).toBe('first second');
});
it('strips zero-width characters and separators before trimming and cutting to 60', () => {
  const hidden = '\u200b\u200c\u200d\u2060\ufeff'.repeat(20);
  expect(
    safeDappText(
      `\u2028\ufeff Swap\u200bDEX\u2029app ${hidden}${'x'.repeat(70)}`
    )
  ).toBe(`SwapDEX app ${'x'.repeat(48)}`);
  expect(safeDappText('\u200b\u2060\ufeff')).toBe('');
});

describe('stripDappText', () => {
  it('cleans like safeDappText but never shortens, so a long URL keeps its domain', () => {
    const url = `https://${'a'.repeat(70)}.example.com/path`;
    expect(stripDappText(url)).toBe(url);
    expect(safeDappText(url)).toHaveLength(60);
    expect(stripDappText(` ${url} `)).toBe(url);
  });
});

describe('invisible format characters a dApp can hide in its text', () => {
  it.each([
    ['soft hyphen', '\u00ad'],
    ['combining grapheme joiner', '\u034f'],
    ['Hangul fillers', '\u115f\u1160\u3164\uffa0'],
    ['Khmer inherent vowels', '\u17b4\u17b5'],
    ['Mongolian selectors', '\u180b\u180e\u180f'],
    ['invisible operators and deprecated format', '\u2061\u2064\u206a\u206f'],
    ['variation selectors', '\ufe00\ufe0f'],
    ['reserved specials', '\ufff0\ufff8'],
    ['shorthand format controls', '\ud82f\udca0\ud82f\udca3'],
    ['musical format controls', '\ud834\udd73\ud834\udd7a'],
    ['tag characters', '\udb40\udc01\udb40\udc7f\udb43\udfff'],
  ])('removes %s', (_name, hidden) => {
    expect(stripDappText(`Te${hidden}st`)).toBe('Test');
    expect(safeDappText(`Te${hidden}st`)).toBe('Test');
  });

  it('keeps ordinary non-ASCII text', () => {
    expect(safeDappText('Caf\u00e9 \u65e5\u672c \ud83d\ude80')).toBe(
      'Caf\u00e9 \u65e5\u672c \ud83d\ude80'
    );
  });

  it.each([[42], [null], [undefined], [{ name: 'x' }], [['a']]])(
    'treats a non-string value (%p) as empty instead of throwing',
    (value) => {
      expect(stripDappText(value)).toBe('');
      expect(safeDappText(value)).toBe('');
    }
  );
});
