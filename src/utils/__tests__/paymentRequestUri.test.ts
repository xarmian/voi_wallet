import {
  buildCustomNetworkConfig,
  getNetworkConfig,
} from '@/services/network/config';
import {
  parseAlgorandUri,
  parseArc0090Uri,
  resolveNetworkFromAuthority,
} from '../arc0090Uri';
import {
  buildPaymentRequestUri,
  paymentRequestPrefix,
} from '../paymentRequestUri';

const networks = [
  ['voi-mainnet', 'voi://'],
  ['algorand-mainnet', 'algorand://'],
  ['algorand-testnet', 'algorand://net:algorand-testnet/'],
] as const;

it.each(networks)('uses the registry prefix for %s', (id, prefix) => {
  expect(paymentRequestPrefix(getNetworkConfig(id))).toBe(prefix);
});

it('has no prefix for a custom network', () => {
  const custom = buildCustomNetworkConfig({
    id: 'custom',
    name: 'Custom',
    nativeToken: 'TEST',
    genesisId: 'custom',
    genesisHash: '',
    algodUrl: 'https://node.example',
    indexerUrl: 'https://indexer.example',
  });
  expect(paymentRequestPrefix(custom)).toBeNull();
});

const base = { prefix: 'voi://', address: 'ADDR', amount: '1', decimals: 6 };
const address = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAY5HFKQ';
const label = 'Cafe & =#+?/ 🥐';
const note = 'Line 1\n&=#+?/ ☕';
const valid = [
  { amount: '25.5', units: '25500000' },
  { amount: '.5', units: '500000' },
  { amount: '1.', units: '1000000' },
  { amount: '007', units: '7000000' },
  { amount: '1.25', units: '1250000', assetId: 31566704 },
  { amount: '10000000000', units: '10000000000000000' },
  { amount: '1', units: '1000000', assetId: 7, label, note },
  {
    amount: '2',
    units: '2000000',
    label: '😀'.repeat(100),
    note: 'a'.repeat(999) + '😀',
  },
];

it.each(valid)(
  'matches the generator for $amount ($units base units)',
  ({ units, ...input }) => {
    const params = ['amount=' + units];
    if (input.assetId) params.push('asset=' + input.assetId);
    if (input.label) params.push('label=' + encodeURIComponent(input.label));
    if (input.note) params.push('note=' + encodeURIComponent(input.note));
    expect(buildPaymentRequestUri({ ...base, ...input })).toEqual({
      uri: 'voi://ADDR?' + params.join('&'),
      errors: {},
    });
  }
);

describe.each(networks)('reading requests on %s', (id) => {
  it.each(valid)(
    'round trips $amount through both payment readers',
    ({ units, ...input }) => {
      const prefix = paymentRequestPrefix(getNetworkConfig(id))!;
      const { uri } = buildPaymentRequestUri({
        ...base,
        ...input,
        address,
        prefix,
      });
      expect(uri).toBeTruthy();
      const parsed = parseArc0090Uri(uri!);
      expect(parsed?.type).toBe('payment');
      if (parsed?.type !== 'payment') throw new Error('Expected a payment');
      const params = {
        amount: units,
        asset: input.assetId?.toString(),
        label: input.label,
        note: input.note,
      };
      expect(parsed.address).toBe(address);
      expect(parsed.params).toEqual(params);
      expect(resolveNetworkFromAuthority(parsed.network, parsed.scheme)).toBe(
        id
      );
      const sent = parseAlgorandUri(uri!);
      expect(sent).toMatchObject({ isValid: true, address });
      expect(sent?.params).toEqual({ address, ...params });
    }
  );
});

it.each(['', '0', '0.000'])(
  'does not request "%s" even with metadata',
  (amount) => {
    expect(
      buildPaymentRequestUri({ ...base, amount, label, note, assetId: 7 })
    ).toEqual({ uri: null, errors: {} });
  }
);

it.each(['abc', '-1', '1e5', '1,5', '.', ' 1'])(
  'rejects invalid amount "%s"',
  (amount) => {
    expect(buildPaymentRequestUri({ ...base, amount })).toEqual({
      uri: null,
      errors: { amount: 'Enter an amount of zero or more, such as 25.5.' },
    });
  }
);

it.each([
  ['1.5', 0, 'Enter a whole number.'],
  ['1.00', 1, 'Use at most 1 decimal place.'],
  ['1.1234567', 6, 'Use at most 6 decimal places.'],
  [
    '10000000000.000001',
    6,
    'The amount exceeds 10,000,000,000,000,000 base units.',
  ],
  ['9'.repeat(100), 6, 'The amount exceeds 10,000,000,000,000,000 base units.'],
] as const)('rejects %s with %i decimals', (amount, decimals, error) => {
  expect(
    buildPaymentRequestUri({ ...base, amount, decimals, assetId: 7 })
  ).toEqual({
    uri: null,
    errors: { amount: error },
  });
});

describe.each([
  ['label', 100],
  ['note', 1000],
] as const)('%s validation', (field, limit) => {
  it.each([
    ['50%', "A % sign can't be used here."],
    ['\ud800', 'Remove the incomplete character.'],
    ['\udfff', 'Remove the incomplete character.'],
    ['😀'.repeat(limit + 1), `Use at most ${limit} characters.`],
  ])('reports the field error for case %#', (value, error) => {
    expect(buildPaymentRequestUri({ ...base, [field]: value })).toEqual({
      uri: null,
      errors: { [field]: error },
    });
  });
});

it('accepts 2,331 encoded characters and rejects one more', () => {
  const start = 'voi://' + address + '?amount=1000000&note=';
  const room = 2331 - start.length;
  const text = ' '.repeat(Math.floor(room / 3)) + 'x'.repeat(room % 3);
  expect(buildPaymentRequestUri({ ...base, address, note: text }).uri).toBe(
    start + encodeURIComponent(text)
  );
  expect(
    buildPaymentRequestUri({ ...base, address, note: text + 'x' })
  ).toEqual({
    uri: null,
    errors: { note: 'This link is too long for a QR code. Shorten the entry.' },
  });
});

it.each([0, -1, Number.MAX_SAFE_INTEGER + 1])(
  'rejects invalid ASA ID %s',
  (assetId) => {
    expect(buildPaymentRequestUri({ ...base, assetId })).toEqual({
      uri: null,
      errors: { amount: 'Enter a numeric asset ID above 0.' },
    });
  }
);

it.each([-1, 1.5, 20])('rejects an unsupported precision of %s', (decimals) => {
  expect(buildPaymentRequestUri({ ...base, assetId: 7, decimals })).toEqual({
    uri: null,
    errors: { amount: 'Enter a whole number from 0 to 19.' },
  });
});
