/**
 * OfflineBanner tests (TASK-40 / R-03).
 *
 * The banner is the app's only passive connectivity signal, so the two things
 * that matter are: it appears when — and only when — the adapter reports
 * offline, and it reacts to transitions without a remount.
 */

import React from 'react';
import {
  AccessibilityInfo,
  Keyboard,
  Platform,
  StyleSheet,
} from 'react-native';
import { act, render } from '@testing-library/react-native';

import OfflineBanner from '../OfflineBanner';
import type { ConnectivityState } from '@/platform';
import { darkTheme, lightTheme } from '@/constants/themes';
import { FILL_INK_THEME } from '@/__tests__/fixtures/fillInkTheme';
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

let mockTheme = lightTheme;
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: mockTheme }),
}));

jest.mock(
  '@expo/vector-icons',
  () => ({
    Ionicons: 'Ionicons',
  }),
  { virtual: true }
);

jest.mock('react-native-safe-area-context', () => ({
  initialWindowMetrics: {
    frame: { x: 0, y: 0, width: 390, height: 844 },
    insets: { top: 47, left: 0, right: 0, bottom: 34 },
  },
}));

let keyboardListeners: { event: string; listener: () => void }[] = [];

const emitKeyboard = (event: string) =>
  act(() => {
    keyboardListeners
      .filter((entry) => entry.event === event)
      .forEach((entry) => entry.listener());
  });

beforeEach(() => {
  mockCurrent = ONLINE;
  mockEmit = null;
  mockTheme = lightTheme;
  keyboardListeners = [];
  jest.spyOn(Keyboard, 'addListener').mockImplementation(((
    event: string,
    listener: () => void
  ) => {
    const entry = { event, listener };
    keyboardListeners.push(entry);
    return {
      remove: () => {
        keyboardListeners = keyboardListeners.filter((e) => e !== entry);
      },
    };
  }) as unknown as typeof Keyboard.addListener);
});

afterEach(() => {
  jest.restoreAllMocks();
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
  it.each([
    ['light', lightTheme],
    ['dark', darkTheme],
  ])(
    'draws its text at 4.5:1 or better on the warning fill (%s)',
    async (_mode, theme) => {
      mockTheme = theme;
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

  it('draws its icon and text in the ink for the warning fill', async () => {
    mockTheme = FILL_INK_THEME;
    mockCurrent = OFFLINE;
    const { getByTestId, getByText } = await render(<OfflineBanner />);
    await settle();
    const [icon] = getByTestId('offline-banner').queryAll(
      (node) => node.type === 'Ionicons'
    );
    expect(icon.props.color).toBe(FILL_INK_THEME.colors.onWarning);
    expect(StyleSheet.flatten(getByText(/offline/).props.style).color).toBe(
      FILL_INK_THEME.colors.onWarning
    );
  });

  it('unsubscribes on unmount', async () => {
    const { unmount } = await render(<OfflineBanner />);
    await settle();
    expect(mockEmit).not.toBeNull();

    await unmount();
    expect(mockEmit).toBeNull();
  });

  it('is laid out in flow and fills the bottom inset', async () => {
    mockCurrent = OFFLINE;
    const { getByTestId } = await render(<OfflineBanner />);
    await settle();
    const style = StyleSheet.flatten(getByTestId('offline-banner').props.style);
    expect(style.position).not.toBe('absolute');
    expect(style.top).toBeUndefined();
    expect(style.paddingTop).toBe(lightTheme.spacing.sm);
    expect(style.paddingBottom).toBe(34 + lightTheme.spacing.sm);
  });

  it.each([
    ['ios', 'keyboardWillShow'],
    ['android', 'keyboardDidShow'],
  ] as const)(
    'is hidden while the keyboard is open (%s)',
    async (os, showEvent) => {
      jest.replaceProperty(Platform, 'OS', os);
      mockCurrent = OFFLINE;
      const { queryByTestId } = await render(<OfflineBanner />);
      await settle();
      expect(queryByTestId('offline-banner')).toBeTruthy();

      await emitKeyboard(showEvent);
      expect(queryByTestId('offline-banner')).toBeNull();

      await emitKeyboard('keyboardDidHide');
      expect(queryByTestId('offline-banner')).toBeTruthy();
    }
  );

  it('stays hidden when the keyboard closes while online', async () => {
    const { queryByTestId } = await render(<OfflineBanner />);
    await settle();

    await emitKeyboard('keyboardWillShow');
    await emitKeyboard('keyboardDidHide');
    expect(queryByTestId('offline-banner')).toBeNull();
  });

  it('removes both keyboard listeners on unmount', async () => {
    const { unmount } = await render(<OfflineBanner />);
    await settle();
    expect(keyboardListeners.map((entry) => entry.event).sort()).toEqual([
      'keyboardDidHide',
      'keyboardWillShow',
    ]);

    await unmount();
    expect(keyboardListeners).toEqual([]);
  });

  it('is said once each time the device goes offline, not when the keyboard closes', async () => {
    const speak = jest.mocked(
      AccessibilityInfo.announceForAccessibilityWithOptions
    );
    const { getByTestId, getByText } = await render(<OfflineBanner />);
    await settle();
    expect(speak).not.toHaveBeenCalled();

    await act(() => {
      mockEmit?.(OFFLINE);
    });
    const sentence = "You're offline — balances may be out of date";
    expect(getByText(sentence)).toBeTruthy();
    expect(speak.mock.calls).toEqual([[sentence, { queue: true }]]);
    expect(getByTestId('offline-banner').props.accessibilityLiveRegion).toBe(
      'polite'
    );

    await emitKeyboard('keyboardWillShow');
    await emitKeyboard('keyboardDidHide');
    expect(getByTestId('offline-banner')).toBeTruthy();
    expect(speak).toHaveBeenCalledTimes(1);

    await act(() => {
      mockEmit?.(ONLINE);
    });
    await act(() => {
      mockEmit?.(OFFLINE);
    });
    expect(speak).toHaveBeenCalledTimes(2);
  });
});

it('keeps the offline message on the highlighted warning bar', async () => {
  mockCurrent = OFFLINE;
  const view = await render(<OfflineBanner />);
  await settle();
  expect(
    view.getByText("You're offline — balances may be out of date")
  ).toBeTruthy();
  expect(view.getByTestId('offline-banner')).toHaveStyle({
    borderTopColor: lightTheme.glassLevels[2].highlight,
  });
});
