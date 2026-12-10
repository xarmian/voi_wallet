import {
  readVerifyContext,
  requestVerifyOf,
  verifyVerdict,
} from '../verifyContext';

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

describe('requestVerifyOf', () => {
  const request = (verify: unknown) => ({
    id: 7,
    topic: 'topic',
    params: { request: { method: 'algo_signTxn', params: [] }, chainId: 'c' },
    verify,
  });

  it('reads nothing for a WalletConnect v1 request, which has no Verify', () => {
    expect(
      requestVerifyOf(
        request({
          validation: 'INVALID',
          origin: 'https://evil.example',
          isScam: true,
        }),
        1
      )
    ).toBeUndefined();
  });

  it.each([undefined, 2])('keeps a VALID result for version %s', (version) => {
    expect(
      requestVerifyOf(
        request({
          validation: 'VALID',
          origin: 'https://good.example',
          isScam: false,
        }),
        version
      )
    ).toEqual({
      validation: 'VALID',
      origin: 'https://good.example',
      isScam: false,
    });
  });

  it('keeps UNKNOWN and drops an unknown validation', () => {
    expect(
      requestVerifyOf(
        request({ validation: 'UNKNOWN', origin: 'https://x.example' }),
        2
      )
    ).toEqual({
      validation: 'UNKNOWN',
      origin: 'https://x.example',
      isScam: false,
    });
    expect(
      requestVerifyOf(
        request({ validation: 'MAYBE', origin: 'https://x.example' }),
        2
      )
    ).toBeUndefined();
  });

  it('strips bidi overrides and zero-width characters from the origin', () => {
    expect(
      requestVerifyOf(
        request({
          validation: 'INVALID',
          origin: 'https://ev\u200bil.example\u202e',
          isScam: false,
        }),
        2
      )?.origin
    ).toBe('https://evil.example');
  });

  it.each([
    ['undefined', undefined],
    ['null', null],
    ['a string', 'VALID'],
    ['a request with no verify', request(undefined)],
    ['a request with a string verify', request('VALID')],
    ['a request with a null verify', request(null)],
  ])('reads %s as undefined', (_name, raw) => {
    expect(requestVerifyOf(raw, 2)).toBeUndefined();
  });

  it('never throws on a request whose verify throws when read', () => {
    const hostile = {
      get verify() {
        throw new Error('boom');
      },
    };
    expect(() => requestVerifyOf(hostile, 2)).not.toThrow();
    expect(requestVerifyOf(hostile, 2)).toBeUndefined();
  });
});
