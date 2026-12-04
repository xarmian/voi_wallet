/**
 * The read-only Falcon self-test row. Post-quantum accounts have no toggle;
 * the row is shown on every device but a signer (airgap) device, joins the shared, idle-scheduled self-test run on
 * mount, and never runs the self-test itself.
 */

import React from 'react';
import { render } from '@testing-library/react-native';
import ExperimentalFeaturesScreen from '../ExperimentalFeaturesScreen';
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
});

it('shows no self-test row on a signer device, and starts no self-test', async () => {
  settleWith('never');
  mockSignerMode = true;
  const view = await render(<ExperimentalFeaturesScreen />);

  expect(view.queryByText(/Falcon self-test/)).toBeNull();
  expect(mockStart).not.toHaveBeenCalled();
});

it('has no post-quantum toggle; the self-test row shows on mount', async () => {
  settleWith('never');
  const view = await render(<ExperimentalFeaturesScreen />);

  expect(view.queryByText('Post-quantum accounts')).toBeNull();
  // Swap, messaging and unsupported networks only.
  expect(view.getAllByRole('switch')).toHaveLength(3);
  expect(view.getByText('Falcon self-test: running…')).toBeTruthy();
  expect(mockStart).toHaveBeenCalledTimes(1);
  expect(mockSelfTest).not.toHaveBeenCalled();
});

it('shows the passed state with rounded timings', async () => {
  settleWith({ ok: true, keygenMs: 41.6, signMs: 7.2 });

  const view = await render(<ExperimentalFeaturesScreen />);

  expect(
    await view.findByText('Falcon self-test: passed, keygen 42 ms, sign 7 ms')
  ).toBeTruthy();
  expect(mockStart).toHaveBeenCalledTimes(1);
  // The row joins the shared run; it never runs the self-test itself.
  expect(mockSelfTest).not.toHaveBeenCalled();
});

it('shows the unavailable state when the self-test fails', async () => {
  settleWith({ ok: false });

  const view = await render(<ExperimentalFeaturesScreen />);

  expect(
    await view.findByText('Falcon self-test: unavailable on this device')
  ).toBeTruthy();
});

it('shows the running state while the self-test is pending', async () => {
  settleWith('never');

  const view = await render(<ExperimentalFeaturesScreen />);

  expect(view.getByText('Falcon self-test: running…')).toBeTruthy();
});
