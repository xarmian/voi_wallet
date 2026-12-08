import { parseValidatorReference } from '../links';

describe('parseValidatorReference', () => {
  it.each([
    ['1', 1n],
    ['42', 42n],
    [' 228 ', 228n],
    ['18446744073709551615', 18446744073709551615n],
    ['https://reti.nodely.io/validators/42', 42n],
    ['https://reti.nodely.io/validators/42/', 42n],
    ['https://example.com/app/validators/7?tab=pools#top', 7n],
  ])('accepts %s', (input, id) => {
    expect(parseValidatorReference(input)).toBe(id);
  });

  it.each([
    '0',
    '-1',
    '1e3',
    '1.5',
    '007',
    '18446744073709551616',
    '99999999999999999999999',
    '',
    'abc',
    'javascript:alert(1)//validators/1',
    'http://reti.nodely.io/validators/42',
    'https://reti.nodely.io/validators/0',
    'https://reti.nodely.io/validators/42/pools/2',
    'https://reti.nodely.io/pools/2714622967',
    'https://user:pw@reti.nodely.io/validators/4',
    'https://reti.nodely.io/validators/RSV2YCHXA7MWGFTX3WYI7TVGAS5W5XH5M7ZQVXPPRQ7DNTNW36OW2TRR6I',
  ])('rejects %s', (input) => {
    expect(parseValidatorReference(input)).toBeNull();
  });
});
