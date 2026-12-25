import { chainIdFor, getNetworkConfig } from '@/services/network/config';
import { NetworkId } from '@/types/network';
import {
  dappFromMetadata,
  proposalArrival,
  requestArrival,
} from '../arrivalItems';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

describe('dappFromMetadata return scheme', () => {
  it("keeps the validated scheme of the dApp's native redirect", () => {
    expect(
      dappFromMetadata({
        name: 'Sample dApp',
        redirect: { native: 'mydapp://x' },
      })
    ).toEqual({ name: 'Sample dApp', returnScheme: 'mydapp' });
  });

  it.each([
    ['a denied scheme', { native: 'voi://' }],
    ['a web link', { native: 'https://dapp.example' }],
    ['a non-string', { native: 7 }],
    ['no native', {}],
    ['a non-object redirect', 'mydapp://'],
  ])('leaves it out for %s', (_name, redirect) => {
    const dapp = dappFromMetadata({ name: 'Sample dApp', redirect });
    expect(dapp).toEqual({ name: 'Sample dApp' });
    expect(dapp).not.toHaveProperty('returnScheme');
  });

  it('carries it on a proposal arrival', () => {
    const item = proposalArrival({
      ref: { version: 2, kind: 'proposal', topic: 'p', id: 1 },
      payload: {},
      metadata: { name: 'Sample dApp', redirect: { native: 'MyDapp://' } },
      firstSeenMs: 0,
    });
    expect(item.dapp?.returnScheme).toBe('mydapp');
  });
});

describe('the network of a signing request', () => {
  const networkOf = (chainId: unknown) =>
    requestArrival({
      ref: { version: 1, kind: 'request', topic: 't', id: 1 },
      requestEvent: { params: { chainId } },
      firstSeenMs: 0,
      sessions: () => [],
    }).network;

  it.each([
    [5656393, NetworkId.VOI_MAINNET],
    [416001, NetworkId.ALGORAND_MAINNET],
    [4160, NetworkId.ALGORAND_MAINNET],
  ])('v1 chain id %s is that network', (chainId, id) => {
    expect(networkOf(chainId)).toBe(chainIdFor(getNetworkConfig(id)));
  });

  it('a number no network has stays as it is, and a missing one is left out', () => {
    expect(networkOf(416101)).toBe('416101');
    expect(networkOf(undefined)).toBeUndefined();
  });
});
