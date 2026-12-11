/**
 * The header badge is compact: a network's short name, and for a test
 * network the short name plus the TESTNET mark, never the full name and the
 * mark together. Screen readers still hear the full name.
 */
import React from 'react';
import { StyleSheet } from 'react-native';
import { render } from '@testing-library/react-native';
import { NETWORK_REGISTRY, setCustomNetworks } from '@/services/network/config';
import { customConfig } from '@/__tests__/fixtures/customNetwork';
import { NetworkId } from '@/types/network';
import NetworkBadge from '../NetworkBadge';
import NetworkPill from '../NetworkPill';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('../NetworkSwitcherSheet', () => () => null);

let mockFontScale = 1;
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true,
  default: () => ({
    width: 390,
    height: 844,
    scale: 3,
    fontScale: mockFontScale,
  }),
}));

afterEach(() => {
  mockFontScale = 1;
});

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

// Above the default text size a chip wider than its line stays on it: the
// name truncates, the mark stays whole.
it.each([
  [1, undefined, undefined],
  [2, 1, '100%'],
])(
  'at font scale %s the pill has flexShrink %s and its badge maxWidth %s',
  async (fontScale, flexShrink, maxWidth) => {
    mockFontScale = fontScale;
    const view = await render(<NetworkPill />);
    const badge = view.getByLabelText('Network: Voi Network');
    const pill = view.getByLabelText(/^Switch network/);

    expect(StyleSheet.flatten(badge.props.style).maxWidth).toBe(maxWidth);
    expect(StyleSheet.flatten(pill.props.style)?.flexShrink).toBe(flexShrink);
    const name = view.getByText('Voi');
    expect(name.props.numberOfLines).toBe(1);
    expect(StyleSheet.flatten(name.props.style).flexShrink).toBe(1);
  }
);
