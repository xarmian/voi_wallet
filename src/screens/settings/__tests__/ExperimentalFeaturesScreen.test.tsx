/**
 * The post-quantum experimental toggle and its read-only Falcon self-test row.
 */

import React from 'react';
import { act, fireEvent, render } from '@testing-library/react-native';
import ExperimentalFeaturesScreen from '../ExperimentalFeaturesScreen';
import { useExperimentalStore } from '@/store/experimentalStore';
import { runFalconSelfTest } from '@/services/secure/falcon/selfTest';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('@/services/secure/falcon/selfTest', () => ({
  runFalconSelfTest: jest.fn(),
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

beforeEach(() => {
  mockSelfTest.mockReset();
  useExperimentalStore.setState({ postQuantumEnabled: false });
});

it('shows the toggle and no self-test row while it is off', async () => {
  const view = await render(<ExperimentalFeaturesScreen />);

  expect(view.getByText('Post-quantum accounts')).toBeTruthy();
  expect(view.queryByText(/Falcon self-test/)).toBeNull();
  expect(mockSelfTest).not.toHaveBeenCalled();
});

it('shows the passed state with rounded timings when on', async () => {
  mockSelfTest.mockResolvedValue({ ok: true, keygenMs: 41.6, signMs: 7.2 });
  useExperimentalStore.setState({ postQuantumEnabled: true });

  const view = await render(<ExperimentalFeaturesScreen />);

  expect(
    await view.findByText('Falcon self-test: passed, keygen 42 ms, sign 7 ms')
  ).toBeTruthy();
  expect(mockSelfTest).toHaveBeenCalledTimes(1);
});

it('shows the unavailable state when the self-test fails', async () => {
  mockSelfTest.mockResolvedValue({ ok: false });
  useExperimentalStore.setState({ postQuantumEnabled: true });

  const view = await render(<ExperimentalFeaturesScreen />);

  expect(
    await view.findByText('Falcon self-test: unavailable on this device')
  ).toBeTruthy();
});

it('shows the running state while the self-test is pending', async () => {
  mockSelfTest.mockReturnValue(new Promise(() => {}));
  useExperimentalStore.setState({ postQuantumEnabled: true });

  const view = await render(<ExperimentalFeaturesScreen />);

  expect(view.getByText('Falcon self-test: running…')).toBeTruthy();
});

it('the switch turns the flag on and runs the self-test', async () => {
  mockSelfTest.mockResolvedValue({ ok: false });
  const view = await render(<ExperimentalFeaturesScreen />);

  // Fourth row: swap, messaging, unsupported networks, post-quantum.
  const toggle = view.getAllByRole('switch')[3];
  await act(async () => {
    fireEvent(toggle, 'valueChange', true);
  });

  expect(useExperimentalStore.getState().postQuantumEnabled).toBe(true);
  expect(
    await view.findByText('Falcon self-test: unavailable on this device')
  ).toBeTruthy();
});
