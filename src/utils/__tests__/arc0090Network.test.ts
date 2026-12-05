import {
  createPaymentSummary,
  parseArc0090Uri,
  resolveNetworkFromAuthority,
} from '../arc0090Uri';
import { NetworkId } from '@/types/network';

it.each([
  ['algorand', NetworkId.ALGORAND_MAINNET],
  ['voi', NetworkId.VOI_MAINNET],
  ['perawallet', NetworkId.ALGORAND_MAINNET],
  [undefined, NetworkId.VOI_MAINNET],
] as const)('resolves net:mainnet relative to %s', (scheme, network) => {
  expect(
    resolveNetworkFromAuthority(
      { type: 'network-alias', value: 'mainnet' },
      scheme
    )
  ).toBe(network);
});

it.each([
  ['algorand', NetworkId.ALGORAND_MAINNET],
  ['voi', NetworkId.VOI_MAINNET],
  ['perawallet', NetworkId.ALGORAND_MAINNET],
  [undefined, NetworkId.VOI_MAINNET],
] as const)('resolves no authority relative to %s', (scheme, network) => {
  expect(resolveNetworkFromAuthority({ type: 'none' }, scheme)).toBe(network);
});

it.each([
  ['algorand', NetworkId.ALGORAND_MAINNET],
  ['voi', NetworkId.VOI_MAINNET],
  ['perawallet', NetworkId.ALGORAND_MAINNET],
  [undefined, NetworkId.VOI_MAINNET],
] as const)(
  'resolves a mixed-case mainnet alias relative to %s',
  (scheme, network) => {
    expect(
      resolveNetworkFromAuthority(
        { type: 'network-alias', value: 'MaInNeT' },
        scheme
      )
    ).toBe(network);
  }
);

it.each([
  ['algorand', 'Algos'],
  ['perawallet', 'Algos'],
  ['voi', 'VOI'],
] as const)(
  'labels the native token for %s in payment summaries',
  (scheme, token) => {
    expect(
      createPaymentSummary({
        type: 'payment',
        scheme,
        network: { type: 'none' },
        address: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAY5HFKQ',
        params: { amount: '1000000', label: 'Alice' },
      })
    ).toBe(`Send to Alice 1 ${token}`);
  }
);

const genesisHashes = [
  {
    network: NetworkId.VOI_MAINNET,
    hash: 'r20fSQI8gWe/kFZziNonSPCXLwcQmH/nxROvnnueWOk=',
  },
  {
    network: NetworkId.ALGORAND_MAINNET,
    hash: 'wGHE2Pwdvd7S12BL5FaOP20EGYesN73ktiC1qzkkit8=',
  },
];
const base64url = (hash: string) =>
  hash.replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');

describe.each(genesisHashes)(
  '$network genesis authority',
  ({ network, hash }) => {
    it.each([
      ['full base64url', base64url(hash)],
      ['32-character base64url', base64url(hash).slice(0, 32)],
      ['padded base64', hash],
      ['33-character prefix', base64url(hash).slice(0, 33)],
    ])('resolves %s', (_name, value) => {
      expect(resolveNetworkFromAuthority({ type: 'genesis-hash', value })).toBe(
        network
      );
    });

    it('resolves a payment URI carrying the full hash', () => {
      const parsed = parseArc0090Uri(
        `algorand://gh:${base64url(hash)}/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAY5HFKQ?amount=1`
      );
      expect(parsed?.type).toBe('payment');
      expect(resolveNetworkFromAuthority(parsed!.network)).toBe(network);
    });

    it('refuses a known prefix longer than 43 characters', () => {
      expect(
        resolveNetworkFromAuthority({
          type: 'genesis-hash',
          value: base64url(hash).slice(0, 32) + 'x'.repeat(12),
        })
      ).toBeNull();
    });
  }
);

it.each(['unknown', 'x'.repeat(43), 'wGHE2Pwdvd7S12BL5FaOP20EGYesN73'])(
  'refuses unknown or incomplete hash %s',
  (value) => {
    expect(
      resolveNetworkFromAuthority({ type: 'genesis-hash', value })
    ).toBeNull();
  }
);
