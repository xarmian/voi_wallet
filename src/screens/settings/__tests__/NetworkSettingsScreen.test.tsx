/**
 * TASK-435 — Network as a pushed screen: status refreshes on open, a confirmed
 * switch goes through switchNetworkByPerson (which resets navigation to the
 * tab roots and refreshes balances), a failed switch stays, and leaving is
 * blocked while a switch is in flight. Two settings sit under the list: "Show
 * test networks" and "Show total across networks", both off by default.
 */

import React from 'react';
import { Alert, StyleSheet } from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';
import { TabBarInsets } from '@/components/navigation/TabBarInsets';
import { tabBarHeight } from '@/components/navigation/tabBarGeometry';
import NetworkSettingsScreen from '../NetworkSettingsScreen';

type BeforeRemove = (event: { preventDefault: () => void }) => void;
let mockBeforeRemove: BeforeRemove | undefined;
let mockFocused = true;
const mockNavigation = {
  goBack: jest.fn(),
  navigate: jest.fn(),
  setOptions: jest.fn(),
  isFocused: () => mockFocused,
  addListener: jest.fn((name: string, listener: BeforeRemove) => {
    if (name === 'beforeRemove') mockBeforeRemove = listener;
    return () => {};
  }),
};
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => mockNavigation,
}));

let mockIsSwitching = false;
const mockSwitchNetwork = jest.fn();
const mockRefreshNetworkStatus = jest.fn();
jest.mock('@/store/networkStore', () => ({
  useCurrentNetwork: () => 'voi-mainnet',
  useAvailableNetworks: () => ['voi-mainnet', 'algorand-mainnet'],
  useSelectableNetworks: () => ['voi-mainnet', 'algorand-mainnet'],
  useIsNetworkSwitching: () => mockIsSwitching,
  useNetworkStore: Object.assign(
    (selector: (state: object) => unknown) =>
      selector({
        switchNetwork: mockSwitchNetwork,
        refreshNetworkStatus: mockRefreshNetworkStatus,
        status: {},
      }),
    { getState: () => ({ status: {}, isSwitching: mockIsSwitching }) }
  ),
}));
const mockRefreshAllBalances = jest.fn();
jest.mock('@/store/walletStore', () => ({
  useWalletStore: (selector: (state: object) => unknown) =>
    selector({ refreshAllBalances: mockRefreshAllBalances }),
}));
const mockSwitchNetworkByPerson = jest.fn();
jest.mock('@/services/network/switchByPerson', () => ({
  switchNetworkByPerson: (id: string) => mockSwitchNetworkByPerson(id),
}));
jest.mock('@/services/network/config', () => ({
  getNetworkConfig: (id: string) => ({
    name: id === 'voi-mainnet' ? 'Voi' : 'Algorand',
    kind: 'mainnet',
    nativeToken: 'X',
    nativeTokenName: 'X',
    color: '#000',
    capabilities: {},
  }),
  getNetworkDisplayName: (id: string) =>
    id === 'voi-mainnet' ? 'Voi' : 'Algorand',
  MAX_CUSTOM_NETWORKS: 5,
  CUSTOM_NETWORK_COLOR: '#64748B',
}));
let mockShowTestNetworks = false;
const mockSetTestNetworksShown = jest.fn();
jest.mock('@/store/experimentalStore', () => ({
  useShowTestNetworks: () => mockShowTestNetworks,
}));
jest.mock('@/services/network/testNetworks', () => ({
  setTestNetworksShown: (shown: boolean) => mockSetTestNetworksShown(shown),
}));
let mockTotalEnabled = false;
const mockSetTotalEnabled = jest.fn();
jest.mock('@/store/crossNetworkTotalStore', () => ({
  useCrossNetworkTotalStore: (selector: (state: object) => unknown) =>
    selector({ enabled: mockTotalEnabled, setEnabled: mockSetTotalEnabled }),
}));
let mockLoadState = 'loaded';
let mockStorageLocked = false;
jest.mock('@/services/network/customNetworks', () => ({
  getCustomNetworkLoadState: () => mockLoadState,
  isCustomNetworkStorageLocked: () => mockStorageLocked,
  subscribeCustomNetworkLoadState: () => () => {},
  customNetworkRefusal: (state: string, locked?: boolean) =>
    ({ failed: 'Load refusal.', wiped: 'Wipe refusal.' })[state] ??
    (locked ? 'Locked refusal.' : null),
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('react-native-safe-area-context', () => {
  const { View } = require('react-native');
  return {
    SafeAreaView: View,
    useSafeAreaInsets: () => ({ top: 0, bottom: 34, left: 0, right: 0 }),
  };
});
jest.mock('@/components/common/UniversalHeader', () => () => null);
jest.mock('@/components/common/NFTBackground', () => ({
  NFTBackground: ({ children }: { children: React.ReactNode }) => children,
}));

beforeEach(() => {
  mockBeforeRemove = undefined;
  mockFocused = true;
  mockIsSwitching = false;
  mockNavigation.goBack.mockReset();
  mockNavigation.navigate.mockReset();
  mockNavigation.setOptions.mockReset();
  mockSwitchNetwork.mockReset().mockResolvedValue(undefined);
  mockSwitchNetworkByPerson.mockReset().mockResolvedValue(undefined);
  mockRefreshNetworkStatus.mockReset().mockResolvedValue(undefined);
  mockRefreshAllBalances.mockReset().mockResolvedValue(undefined);
  mockShowTestNetworks = false;
  mockSetTestNetworksShown.mockReset().mockResolvedValue(undefined);
  mockTotalEnabled = false;
  mockSetTotalEnabled.mockReset();
  mockLoadState = 'loaded';
  mockStorageLocked = false;
});
afterEach(() => jest.restoreAllMocks());

const confirmSwitch = async (alert: jest.SpyInstance) => {
  const buttons = alert.mock.calls.at(-1)?.[2];
  const confirm = buttons?.find((b: { text: string }) => b.text === 'Switch');
  expect(confirm).toBeDefined();
  await act(async () => {
    await confirm.onPress();
  });
};

it('refreshes every network status once on open', async () => {
  await render(<NetworkSettingsScreen />);

  expect(mockRefreshNetworkStatus).toHaveBeenCalledTimes(2);
  expect(mockRefreshNetworkStatus).toHaveBeenCalledWith('voi-mainnet');
  expect(mockRefreshNetworkStatus).toHaveBeenCalledWith('algorand-mainnet');
});

it('switches through switchNetworkByPerson, which resets navigation to the tab roots', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const view = await render(<NetworkSettingsScreen />);

  await fireEvent.press(view.getByText('Algorand'));
  await confirmSwitch(alert);

  expect(mockSwitchNetworkByPerson).toHaveBeenCalledWith('algorand-mainnet');
  expect(mockSwitchNetworkByPerson).toHaveBeenCalledTimes(1);
  // The reset (inside switchNetworkByPerson) puts Settings at its root; the
  // screen neither switches by itself nor pops itself.
  expect(mockSwitchNetwork).not.toHaveBeenCalled();
  expect(mockNavigation.goBack).not.toHaveBeenCalled();
});

it('stays on the screen when the switch fails', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  mockSwitchNetworkByPerson.mockRejectedValue(new Error('node down'));
  const view = await render(<NetworkSettingsScreen />);

  await fireEvent.press(view.getByText('Algorand'));
  await confirmSwitch(alert);

  expect(alert).toHaveBeenLastCalledWith(
    'Network Switch Failed',
    'node down',
    expect.any(Array)
  );
  expect(mockNavigation.goBack).not.toHaveBeenCalled();
});

it('blocks leaving, and the swipe gesture, while a switch is in flight', async () => {
  mockIsSwitching = true;
  await render(<NetworkSettingsScreen />);

  const preventDefault = jest.fn();
  mockBeforeRemove?.({ preventDefault });
  expect(preventDefault).toHaveBeenCalledTimes(1);
  expect(mockNavigation.setOptions).toHaveBeenLastCalledWith({
    gestureEnabled: false,
  });
});

it('lets the user leave when no switch is in flight', async () => {
  await render(<NetworkSettingsScreen />);

  const preventDefault = jest.fn();
  mockBeforeRemove?.({ preventDefault });
  expect(mockBeforeRemove).toBeDefined();
  expect(preventDefault).not.toHaveBeenCalled();
  expect(mockNavigation.setOptions).toHaveBeenLastCalledWith({
    gestureEnabled: true,
  });
});

describe('the settings under the list', () => {
  it('both are off by default', async () => {
    const view = await render(<NetworkSettingsScreen />);
    expect(view.getByLabelText('Show test networks').props.value).toBe(false);
    expect(view.getByLabelText('Show total across networks').props.value).toBe(
      false
    );
  });

  it.each([true, false])(
    'Show test networks set to %s goes through setTestNetworksShown',
    async (shown) => {
      mockShowTestNetworks = !shown;
      const view = await render(<NetworkSettingsScreen />);
      await act(async () => {
        fireEvent(
          view.getByLabelText('Show test networks'),
          'valueChange',
          shown
        );
      });
      expect(mockSetTestNetworksShown).toHaveBeenCalledWith(shown);
      expect(mockSetTestNetworksShown).toHaveBeenCalledTimes(1);
    }
  );

  it('a failed fallback switch is reported, and the setting stays on', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    mockShowTestNetworks = true;
    mockSetTestNetworksShown.mockRejectedValue(new Error('node down'));
    const view = await render(<NetworkSettingsScreen />);
    await act(async () => {
      fireEvent(
        view.getByLabelText('Show test networks'),
        'valueChange',
        false
      );
    });
    expect(alert).toHaveBeenLastCalledWith(
      'Network Switch Failed',
      'node down',
      expect.any(Array)
    );
    expect(view.getByLabelText('Show test networks').props.value).toBe(true);
  });

  it('Show total across networks sets the preference', async () => {
    const view = await render(<NetworkSettingsScreen />);
    await act(async () => {
      fireEvent(
        view.getByLabelText('Show total across networks'),
        'valueChange',
        true
      );
    });
    expect(mockSetTotalEnabled).toHaveBeenCalledWith(true);
  });
});

describe('Add network', () => {
  it('opens the form when the saved networks loaded', async () => {
    const view = await render(<NetworkSettingsScreen />);
    await fireEvent.press(view.getByLabelText('Add network'));
    expect(mockNavigation.navigate).toHaveBeenCalledWith(
      'CustomNetworkForm',
      {}
    );
  });

  it.each([
    ['failed', 'Load refusal.'],
    ['wiped', 'Wipe refusal.'],
  ])('is disabled with the refusal when the load %s', async (state, text) => {
    mockLoadState = state;
    const view = await render(<NetworkSettingsScreen />);
    expect(
      view.getByLabelText('Add network').props.accessibilityState?.disabled
    ).toBe(true);
    expect(view.getByText(text)).toBeTruthy();
    await fireEvent.press(view.getByLabelText('Add network'));
    expect(mockNavigation.navigate).not.toHaveBeenCalled();
  });

  it('is disabled with the refusal when the saved list is from a newer version', async () => {
    mockStorageLocked = true;
    const view = await render(<NetworkSettingsScreen />);
    expect(
      view.getByLabelText('Add network').props.accessibilityState?.disabled
    ).toBe(true);
    expect(view.getByText('Locked refusal.')).toBeTruthy();
    await fireEvent.press(view.getByLabelText('Add network'));
    expect(mockNavigation.navigate).not.toHaveBeenCalled();
  });
});

it('clears the floating tabs once with a bottom safe area', async () => {
  const view = await render(
    <TabBarInsets bottom={34}>
      <NetworkSettingsScreen />
    </TabBarInsets>
  );
  let list = view.getByText('Show test networks').parent;
  while (list && list.type !== 'RCTScrollView') list = list.parent;
  expect(list).toBeTruthy();
  expect(
    StyleSheet.flatten(list?.props.contentContainerStyle).paddingBottom
  ).toBe(16 + tabBarHeight(34));
});
