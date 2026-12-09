import { readVerifyContext, verifyVerdict } from '../verifyContext';

const context = (verified: unknown) => ({ verified });

describe('readVerifyContext', () => {
  it('keeps the validation, origin and scam flag of a full context', () => {
    expect(
      readVerifyContext(
        context({
          origin: 'https://good.example',
          validation: 'VALID',
          verifyUrl: 'https://verify.walletconnect.org',
          isScam: false,
        })
      )
    ).toEqual({
      validation: 'VALID',
      origin: 'https://good.example',
      isScam: false,
    });
  });

  it.each([
    ['undefined', undefined],
    ['null', null],
    ['a string', 'VALID'],
    ['an empty object', {}],
    ['a null verified', { verified: null }],
    ['a string verified', { verified: 'VALID' }],
    [
      'an unknown validation',
      context({ origin: 'https://good.example', validation: 'MAYBE' }),
    ],
    [
      'a lower-case validation',
      context({ origin: 'https://good.example', validation: 'valid' }),
    ],
    ['no validation', context({ origin: 'https://good.example' })],
  ])('reads %s as no verdict', (_name, raw) => {
    expect(readVerifyContext(raw)).toBeUndefined();
  });

  it('never throws on a context whose fields throw when read', () => {
    const hostile = {
      get verified() {
        throw new Error('boom');
      },
    };
    expect(() => readVerifyContext(hostile)).not.toThrow();
    expect(readVerifyContext(hostile)).toBeUndefined();
  });

  it('treats only a boolean true as a scam flag', () => {
    expect(
      readVerifyContext(
        context({
          origin: 'https://x.example',
          validation: 'VALID',
          isScam: 'true',
        })
      )?.isScam
    ).toBe(false);
    expect(
      readVerifyContext(
        context({ origin: 'https://x.example', validation: 'VALID', isScam: 1 })
      )?.isScam
    ).toBe(false);
    expect(
      readVerifyContext(
        context({
          origin: 'https://x.example',
          validation: 'VALID',
          isScam: true,
        })
      )?.isScam
    ).toBe(true);
  });

  it('strips bidi overrides and zero-width characters from the origin', () => {
    expect(
      readVerifyContext(
        context({
          origin: 'https://ev​il.example‮',
          validation: 'INVALID',
        })
      )?.origin
    ).toBe('https://evil.example');
  });

  it('reads a non-string origin as empty', () => {
    expect(
      readVerifyContext(context({ origin: 42, validation: 'INVALID' }))
    ).toEqual({ validation: 'INVALID', origin: '', isScam: false });
  });
});

describe('verifyVerdict', () => {
  const claimed = 'https://good.example';
  const verify = (
    validation: 'VALID' | 'INVALID' | 'UNKNOWN',
    origin: string,
    isScam = false
  ) => ({ validation, origin, isScam });

  it.each([
    ['no context', undefined, { kind: 'none' }],
    ['UNKNOWN', verify('UNKNOWN', claimed), { kind: 'none' }],
    ['VALID', verify('VALID', claimed), { kind: 'verified' }],
    [
      'INVALID from another origin',
      verify('INVALID', 'https://evil.example'),
      { kind: 'mismatch', origin: 'https://evil.example' },
    ],
    [
      'INVALID with the same origin as the claim',
      verify('INVALID', 'https://good.example/'),
      { kind: 'mismatch', origin: '' },
    ],
    [
      'INVALID with no origin',
      verify('INVALID', ''),
      { kind: 'mismatch', origin: '' },
    ],
    [
      'isScam with UNKNOWN',
      verify('UNKNOWN', 'https://evil.example', true),
      { kind: 'scam', origin: 'https://evil.example' },
    ],
    [
      'isScam with INVALID',
      verify('INVALID', 'https://evil.example', true),
      { kind: 'scam', origin: 'https://evil.example' },
    ],
    [
      'isScam with VALID',
      verify('VALID', claimed, true),
      { kind: 'scam', origin: '' },
    ],
  ])('%s', (_name, input, expected) => {
    expect(verifyVerdict(input, claimed)).toEqual(expected);
  });

  it('compares the strings when either URL does not parse', () => {
    expect(verifyVerdict(verify('INVALID', 'not a url'), 'not a url')).toEqual({
      kind: 'mismatch',
      origin: '',
    });
    expect(verifyVerdict(verify('INVALID', 'not a url'), '')).toEqual({
      kind: 'mismatch',
      origin: 'not a url',
    });
  });
});
