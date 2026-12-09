/**
 * OfflineBanner tests (TASK-40 / R-03).
 *
 * The banner is the app's only passive connectivity signal, so the two things
 * that matter are: it appears when — and only when — the adapter reports
 * offline, and it reacts to transitions without a remount.
 */

import React from 'react';
import { StyleSheet } from 'react-native';
import { act, render } from '@testing-library/react-native';

import OfflineBanner from '../OfflineBanner';
import type { ConnectivityState } from '@/platform';
import { contrastRatio } from '@/utils/colorContrast';

const ONLINE: ConnectivityState = {
  isConnected: true,
  isInternetReachable: true,
  type: 'wifi',
};
const OFFLINE: ConnectivityState = {
  isConnected: false,
  isInternetReachable: false,
  type: 'none',
};

let mockCurrent: ConnectivityState = ONLINE;
let mockEmit: ((state: ConnectivityState) => void) | null = null;

jest.mock('@/platform', () => ({
  connectivity: {
    getState: () => Promise.resolve(mockCurrent),
    subscribe: (listener: (state: ConnectivityState) => void) => {
      mockEmit = listener;
      listener(mockCurrent);
      return () => {
        mockEmit = null;
      };
    },
  },
  isOffline: (state: ConnectivityState) =>
    state.isInternetReachable !== null
      ? !state.isInternetReachable
      : !state.isConnected,
}));

let mockThemeMode: 'light' | 'dark' = 'light';

jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({
    theme:
      mockThemeMode === 'dark'
        ? require('@/constants/themes').darkTheme
        : require('@/constants/themes').lightTheme,
  }),
}));

jest.mock(
  '@expo/vector-icons',
  () => ({
    Ionicons: () => null,
  }),
  { virtual: true }
);

jest.mock('react-native-safe-area-context', () => ({
  initialWindowMetrics: {
    frame: { x: 0, y: 0, width: 390, height: 844 },
    insets: { top: 47, left: 0, right: 0, bottom: 34 },
  },
}));

beforeEach(() => {
  mockCurrent = ONLINE;
  mockEmit = null;
  mockThemeMode = 'light';
});

// The hook also primes itself with an async `getState()`; settle it so the
// assertions run against a quiesced tree.
const settle = () => act(async () => {});

describe('OfflineBanner', () => {
  it('renders nothing while online', async () => {
    const { queryByTestId } = await render(<OfflineBanner />);
    await settle();
    expect(queryByTestId('offline-banner')).toBeNull();
  });

  it('renders while offline', async () => {
    mockCurrent = OFFLINE;
    const { getByTestId } = await render(<OfflineBanner />);
    await settle();
    expect(getByTestId('offline-banner')).toBeTruthy();
  });

  it('appears and disappears as connectivity changes', async () => {
    const { queryByTestId } = await render(<OfflineBanner />);
    await settle();
    expect(queryByTestId('offline-banner')).toBeNull();

    await act(() => {
      mockEmit?.(OFFLINE);
    });
    expect(queryByTestId('offline-banner')).toBeTruthy();

    await act(() => {
      mockEmit?.(ONLINE);
    });
    expect(queryByTestId('offline-banner')).toBeNull();
  });

  // The banner is filled with theme.colors.warning; its ink must meet WCAG AA
  // on that fill in both modes (light-mode warning is a dark orange).
  it.each(['light', 'dark'] as const)(
    'draws its text at 4.5:1 or better on the warning fill (%s)',
    async (mode) => {
      mockThemeMode = mode;
      mockCurrent = OFFLINE;
      const { getByTestId, getByText } = await render(<OfflineBanner />);
      await settle();
      const fill = StyleSheet.flatten(getByTestId('offline-banner').props.style)
        .backgroundColor as string;
      const ink = StyleSheet.flatten(getByText(/offline/).props.style)
        .color as string;
      expect(contrastRatio(ink, fill)).toBeGreaterThanOrEqual(4.5);
    }
  );

  it('unsubscribes on unmount', async () => {
    const { unmount } = await render(<OfflineBanner />);
    await settle();
    expect(mockEmit).not.toBeNull();

    await unmount();
    expect(mockEmit).toBeNull();
  });
});
