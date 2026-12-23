/**
 * The network list (the pill's sheet and Settings > Network). A network whose
 * health hasn't been checked yet shows a neutral status dot, never the red of
 * a failed check; and the TESTNET tag reads clearly on a light surface.
 */
import React from 'react';
import { StyleSheet } from 'react-native';
import { render, within } from '@testing-library/react-native';
import { lightTheme } from '@/constants/themes';
import { useNetworkStore } from '@/store/networkStore';
import { NetworkId, type NetworkStatus } from '@/types/network';
import NetworkList from '../NetworkList';
import { setCustomNetworks } from '@/services/network/config';
import { customConfig } from '@/__tests__/fixtures/customNetwork';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));

const VOI = NetworkId.VOI_MAINNET;
const ALGO = NetworkId.ALGORAND_MAINNET;
const TESTNET = 'algorand-testnet';
const colors = lightTheme.colors;

const unchecked: NetworkStatus = {
  isConnected: false,
  lastSync: 0,
  algodHeight: 0,
  indexerHealth: false,
};
const healthy: NetworkStatus = {
  isConnected: true,
  lastSync: 1_000,
  algodHeight: 10,
  indexerHealth: true,
};
const failed: NetworkStatus = { ...unchecked, lastSync: 1_000 };

const initial = useNetworkStore.getState();
afterEach(() => {
  useNetworkStore.setState({
    currentNetwork: initial.currentNetwork,
    availableNetworks: initial.availableNetworks,
    selectableNetworks: initial.selectableNetworks,
    status: initial.status,
  });
  setCustomNetworks([]);
});

const dotColor = (
  view: Awaited<ReturnType<typeof render>>,
  networkId: string
) =>
  StyleSheet.flatten(
    view.getByTestId(`network-health-${networkId}`).props.style
  ).backgroundColor;

it('shows an unchecked network as neutral, a checked one as healthy or not', async () => {
  useNetworkStore.setState({
    currentNetwork: VOI,
    availableNetworks: [VOI, ALGO, TESTNET],
    selectableNetworks: [VOI, ALGO, TESTNET],
    status: { [VOI]: healthy, [ALGO]: unchecked, [TESTNET]: failed },
  });
  const view = await render(<NetworkList onSelect={jest.fn()} />);
  expect(dotColor(view, VOI)).toBe(colors.success);
  expect(dotColor(view, ALGO)).toBe(colors.textMuted);
  expect(dotColor(view, TESTNET)).toBe(colors.error);
});

it('shows a network with no status entry as neutral', async () => {
  useNetworkStore.setState({
    currentNetwork: VOI,
    availableNetworks: [VOI, ALGO],
    selectableNetworks: [VOI, ALGO],
    status: { [VOI]: healthy },
  });
  const view = await render(<NetworkList onSelect={jest.fn()} />);
  expect(dotColor(view, ALGO)).toBe(colors.textMuted);
});

it('draws the TESTNET tag in the theme text colour on the warning tint', async () => {
  useNetworkStore.setState({
    currentNetwork: VOI,
    availableNetworks: [VOI, TESTNET],
    selectableNetworks: [VOI, TESTNET],
  });
  const view = await render(<NetworkList onSelect={jest.fn()} />);
  const tag = StyleSheet.flatten(view.getByText('TESTNET').props.style);
  expect(tag.color).toBe(colors.text);
  expect(tag.backgroundColor).toBe(colors.warningLight);
});

it('lists a custom network after the built-ins, marked UNVERIFIED and not TESTNET', async () => {
  const custom = customConfig();
  setCustomNetworks([custom]);
  useNetworkStore.setState({ currentNetwork: VOI, availableNetworks: [VOI] });
  const view = await render(<NetworkList onSelect={jest.fn()} />);
  expect(view.getByLabelText('Fixture (Unverified)')).toBeTruthy();
  expect(view.getByText('UNVERIFIED')).toBeTruthy();
  expect(view.queryByText('TESTNET')).toBeNull();
});

describe('the Names chip', () => {
  const renderRow = async (name: string) => {
    const custom = customConfig();
    setCustomNetworks([custom]);
    useNetworkStore.setState({
      currentNetwork: VOI,
      availableNetworks: [VOI, ALGO, TESTNET],
      selectableNetworks: [VOI, ALGO, TESTNET, custom.id],
    });
    const view = await render(<NetworkList onSelect={jest.fn()} />);
    return within(view.getByLabelText(name));
  };

  it('shows once on Voi Mainnet, whose name service is Envoi', async () => {
    const row = await renderRow('Voi Network');
    expect(row.getAllByText('Names')).toHaveLength(1);
  });

  it('shows once on Algorand Mainnet, whose name service is NFD, beside Pricing', async () => {
    const row = await renderRow('Algorand');
    expect(row.getAllByText('Names')).toHaveLength(1);
    expect(row.getAllByText('Pricing')).toHaveLength(1);
  });

  it('shows once on Algorand Testnet, whose name service is NFD', async () => {
    const row = await renderRow('Algorand Testnet');
    expect(row.getAllByText('Names')).toHaveLength(1);
  });

  it('does not show on a custom network, which has no name service', async () => {
    const row = await renderRow('Fixture (Unverified)');
    expect(row.getByText('UNVERIFIED')).toBeTruthy();
    expect(row.queryByText('Names')).toBeNull();
  });
});
