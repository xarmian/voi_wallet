/**
 * The header badge is compact: a network's short name, and for a test
 * network the short name plus the TESTNET mark, never the full name and the
 * mark together. Screen readers still hear the full name.
 */
import React from 'react';
import { render } from '@testing-library/react-native';
import { NETWORK_REGISTRY, setCustomNetworks } from '@/services/network/config';
import { customConfig } from '@/__tests__/fixtures/customNetwork';
import { NetworkId } from '@/types/network';
import NetworkBadge from '../NetworkBadge';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

it.each([
  [NetworkId.VOI_MAINNET, 'Voi'],
  [NetworkId.ALGORAND_MAINNET, 'Algorand'],
  ['algorand-testnet', 'Algorand'],
])('the compact badge for %s reads %s', async (networkId, shortName) => {
  const view = await render(<NetworkBadge networkId={networkId} compact />);
  expect(view.getByText(shortName)).toBeTruthy();
  const name = NETWORK_REGISTRY.find((cfg) => cfg.id === networkId)!.name;
  expect(view.getByLabelText(`Network: ${name}`)).toBeTruthy();
  if (name !== shortName) expect(view.queryByText(name)).toBeNull();
});

it('marks a test network TESTNET next to its short name', async () => {
  const view = await render(
    <NetworkBadge networkId="algorand-testnet" compact />
  );
  expect(view.getByText('TESTNET')).toBeTruthy();
  expect(view.queryByText('Algorand Testnet')).toBeNull();
});

it('the full badge still names the network in full', async () => {
  const view = await render(<NetworkBadge networkId={NetworkId.VOI_MAINNET} />);
  expect(view.getByText('Voi Network')).toBeTruthy();
});

it('every network in the registry has a short name no longer than its name', () => {
  for (const cfg of NETWORK_REGISTRY) {
    expect(cfg.shortName.length).toBeGreaterThan(0);
    expect(cfg.shortName.length).toBeLessThanOrEqual(cfg.name.length);
  }
});

describe('a custom network', () => {
  const custom = customConfig();
  beforeEach(() => setCustomNetworks([custom]));
  afterEach(() => setCustomNetworks([]));

  it.each([false, true])(
    'is marked UNVERIFIED, not TESTNET, beside its short name (compact %s)',
    async (compact) => {
      const view = await render(
        <NetworkBadge networkId={custom.id} compact={compact} />
      );
      expect(view.getByText('UNVERIFIED')).toBeTruthy();
      expect(view.queryByText('TESTNET')).toBeNull();
      expect(view.getByText('Fixture')).toBeTruthy();
      expect(view.getByLabelText('Network: Fixture (Unverified)')).toBeTruthy();
    }
  );

  it('leaves a test network marked TESTNET only', async () => {
    const view = await render(<NetworkBadge networkId="algorand-testnet" />);
    expect(view.getByText('TESTNET')).toBeTruthy();
    expect(view.queryByText('UNVERIFIED')).toBeNull();
  });
});
