import { resolveNetworkFromAuthority } from '../arc0090Uri';
import { NetworkId } from '@/types/network';

it.each([
  ['algorand', NetworkId.ALGORAND_MAINNET],
  ['voi', NetworkId.VOI_MAINNET],
  ['perawallet', NetworkId.VOI_MAINNET],
] as const)('resolves net:mainnet relative to %s', (scheme, network) => {
  expect(
    resolveNetworkFromAuthority(
      { type: 'network-alias', value: 'mainnet' },
      scheme
    )
  ).toBe(network);
});
