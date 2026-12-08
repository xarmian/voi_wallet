/**
 * The Experimental Features screen. Staking is a toggle backed by the
 * experimental store. Post-quantum accounts have no toggle: a read-only
 * "Quantum-safe accounts" status row is shown on every device but a signer
 * (airgap) device, joins the shared, idle-scheduled self-test run on mount,
 * never runs the self-test itself, and shows no timings.
 */

import React from 'react';
import { act, fireEvent, render } from '@testing-library/react-native';
import ExperimentalFeaturesScreen from '../ExperimentalFeaturesScreen';
import { useExperimentalStore } from '@/store/experimentalStore';
import { runFalconSelfTest } from '@/services/secure/falcon/selfTest';
import type { FalconSelfTestResult } from '@/services/secure/falcon/selfTest';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
let mockSignerMode = false;
jest.mock('@/store/remoteSignerStore', () => ({
  useIsSignerMode: () => mockSignerMode,
}));
jest.mock('@/services/secure/falcon/selfTest', () => ({
  runFalconSelfTest: jest.fn(),
}));
// The shared run: startFalconSelfTest settles it with the test's result.
let mockResult: FalconSelfTestResult | undefined;
let mockState = 'idle';
const mockListeners = new Set<() => void>();
const mockStart = jest.fn();
function mockNotify() {
  mockListeners.forEach((listener) => listener());
}
jest.mock('@/services/secure/falcon/falconReady', () => ({
  startFalconSelfTest: () => mockStart(),
  falconReadyState: () => mockState,
  falconSelfTestResult: () => mockResult,
  subscribeFalconReadyState: (listener: () => void) => {
    mockListeners.add(listener);
    return () => mockListeners.delete(listener);
  },
}));
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ goBack: jest.fn() }),
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('react-native-safe-area-context', () => {
  const { View } = require('react-native');
  return {
    SafeAreaView: View,
    useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  };
});
jest.mock('@/components/common/UniversalHeader', () => () => null);
jest.mock('@/components/common/NFTBackground', () => ({
  NFTBackground: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/components/common/GlassCard', () => ({
  GlassCard: ({ children }: { children: React.ReactNode }) => children,
}));

const mockSelfTest = runFalconSelfTest as jest.MockedFunction<
  typeof runFalconSelfTest
>;

/** The shared run settles with this result, after the current tick. */
function settleWith(result: FalconSelfTestResult | 'never') {
  mockStart.mockImplementation(() => {
    if (mockState === 'idle') {
      mockState = 'pending';
      mockNotify();
      if (result !== 'never') {
        setTimeout(() => {
          mockResult = result;
          mockState = result.ok ? 'ready' : 'unavailable';
          mockNotify();
        }, 0);
      }
    }
    return Promise.resolve(result !== 'never' && result.ok);
  });
}

beforeEach(() => {
  mockSelfTest.mockReset();
  mockStart.mockReset();
  mockResult = undefined;
  mockState = 'idle';
  mockListeners.clear();
  mockSignerMode = false;
  useExperimentalStore.setState({ stakingEnabled: false });
});

afterEach(() => {
  useExperimentalStore.setState({ stakingEnabled: false });
});

it('shows no quantum row on a signer device, and starts no self-test', async () => {
  settleWith('never');
  mockSignerMode = true;
  const view = await render(<ExperimentalFeaturesScreen />);

  expect(view.queryByText('Quantum-safe accounts')).toBeNull();
  expect(mockStart).not.toHaveBeenCalled();
});

it('has no post-quantum toggle; the quantum row shows on mount', async () => {
  settleWith('never');
  const view = await render(<ExperimentalFeaturesScreen />);

  expect(view.queryByText('Post-quantum accounts')).toBeNull();
  // Swap, messaging, staking and unsupported networks only.
  expect(view.getAllByRole('switch')).toHaveLength(4);
  expect(view.getByText('Quantum-safe accounts')).toBeTruthy();
  expect(view.getByText('Checking this device…')).toBeTruthy();
  expect(mockStart).toHaveBeenCalledTimes(1);
  expect(mockSelfTest).not.toHaveBeenCalled();
});

it('shows the staking toggle, off by default, and it sets the store', async () => {
  settleWith('never');
  const view = await render(<ExperimentalFeaturesScreen />);

  expect(view.getByText('Staking')).toBeTruthy();
  expect(
    view.getByText(
      'Stake ALGO on Algorand with independent Réti staking pools. Pools are run by their operators, not by Voi Wallet.'
    )
  ).toBeTruthy();
  // Swap, messaging, then staking.
  const toggle = view.getAllByRole('switch')[2];
  expect(toggle.props.value).toBe(false);

  await act(async () => {
    fireEvent(toggle, 'valueChange', true);
  });
  expect(useExperimentalStore.getState().stakingEnabled).toBe(true);
  expect(view.getAllByRole('switch')[2].props.value).toBe(true);

  await act(async () => {
    fireEvent(view.getAllByRole('switch')[2], 'valueChange', false);
  });
  expect(useExperimentalStore.getState().stakingEnabled).toBe(false);
});

it('shows available, without timings, when the self-test passes', async () => {
  settleWith({ ok: true, keygenMs: 41.6, signMs: 7.2 });

  const view = await render(<ExperimentalFeaturesScreen />);

  expect(await view.findByText('Available on this device')).toBeTruthy();
  expect(view.getByText('Quantum-safe accounts')).toBeTruthy();
  expect(view.queryByText(/\bms\b/)).toBeNull();
  expect(view.queryByText(/42|7\.2/)).toBeNull();
  expect(mockStart).toHaveBeenCalledTimes(1);
  // The row joins the shared run; it never runs the self-test itself.
  expect(mockSelfTest).not.toHaveBeenCalled();
});

it('shows not available when the self-test fails', async () => {
  settleWith({ ok: false });

  const view = await render(<ExperimentalFeaturesScreen />);

  expect(await view.findByText('Not available on this device')).toBeTruthy();
  expect(view.queryByText(/\bms\b/)).toBeNull();
});

it('shows checking while the self-test is pending', async () => {
  settleWith('never');

  const view = await render(<ExperimentalFeaturesScreen />);

  expect(view.getByText('Checking this device…')).toBeTruthy();
  expect(view.queryByText(/\bms\b/)).toBeNull();
});
