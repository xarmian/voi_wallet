import React from 'react';
import { AccessibilityInfo, Platform, Text } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { Easing, ReduceMotion, withTiming } from 'react-native-reanimated';
import { HoldToApproveButton } from '../HoldToApproveButton';

jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
let mockReduced = false;
jest.mock('@/hooks/useReducedMotion', () => ({
  useReducedMotion: () => mockReduced,
}));
jest.mock('react-native-reanimated', () => {
  const mock = require('react-native-reanimated/mock');
  const { useRef } = require('react');
  return {
    ...mock,
    __esModule: true,
    default: mock.default ?? mock,
    withTiming: jest.fn(mock.withTiming),
    // Keep the same shared value across hint and disabled state updates.
    useSharedValue: (value: number) =>
      useRef(mock.useSharedValue(value)).current,
  };
});

const confirm = jest.fn();
const button = (disabled = false) => (
  <HoldToApproveButton
    testID="approval"
    accessibilityLabel="Sign"
    accessibilityState={{ disabled, busy: disabled }}
    onConfirm={confirm}
    disabled={disabled}
  >
    <Text>Sign</Text>
  </HoldToApproveButton>
);
const target = () => screen.getByTestId('approval');
const advance = (ms: number) =>
  act(() => {
    jest.advanceTimersByTime(ms);
  });
const activate = () =>
  fireEvent(target(), 'accessibilityAction', {
    nativeEvent: { actionName: 'activate' },
  });

beforeEach(() => {
  mockReduced = false;
  jest.useFakeTimers();
  jest
    .spyOn(AccessibilityInfo, 'announceForAccessibility')
    .mockImplementation(() => {});
});
afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

it('confirms at 950 ms once per press and allows a second hold', async () => {
  await render(button());
  await fireEvent(target(), 'pressIn');
  await advance(949);
  expect(confirm).not.toHaveBeenCalled();
  await advance(1);
  expect(confirm).toHaveBeenCalledTimes(1);
  await advance(950);
  await fireEvent(target(), 'pressOut');
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(screen.queryByText('Hold to approve')).toBeNull();
  await fireEvent(target(), 'pressIn');
  await advance(950);
  expect(confirm).toHaveBeenCalledTimes(2);
});

it('cancels an early release and briefly shows and announces the hint', async () => {
  await render(button());
  await fireEvent(target(), 'pressIn');
  await advance(500);
  await fireEvent(target(), 'pressOut');
  expect(screen.getByText('Hold to approve')).toBeTruthy();
  expect(AccessibilityInfo.announceForAccessibility).toHaveBeenCalledWith(
    'Hold to approve'
  );
  await advance(3000);
  expect(screen.queryByText('Hold to approve')).toBeNull();
  expect(confirm).not.toHaveBeenCalled();
});

it('exposes the label, state, action and hold hint and supports direct activation', async () => {
  await render(button());
  expect(screen.getByRole('button', { name: 'Sign' })).toBe(target());
  expect(target().props.accessibilityState).toMatchObject({
    disabled: false,
    busy: false,
  });
  expect(target().props.accessibilityHint).toBe('Press and hold to approve');
  expect(target().props.accessibilityActions).toEqual([{ name: 'activate' }]);
  await activate();
  expect(confirm).toHaveBeenCalledTimes(1);
});

it('ignores holds and activation while disabled', async () => {
  await render(button(true));
  expect(target()).toBeDisabled();
  await fireEvent(target(), 'pressIn');
  await activate();
  await advance(950);
  expect(confirm).not.toHaveBeenCalled();
});

it.each(['disable', 'unmount'])(
  'cancels an outstanding hold on %s',
  async (change) => {
    const view = await render(button());
    await fireEvent(target(), 'pressIn');
    await advance(500);
    if (change === 'disable') {
      await view.rerender(button(true));
      await view.rerender(button());
    } else await view.unmount();
    await advance(950);
    expect(confirm).not.toHaveBeenCalled();
  }
);

it('accepts a plain press on web', async () => {
  jest.replaceProperty(Platform, 'OS', 'web');
  await render(button());
  await fireEvent.press(target());
  expect(confirm).toHaveBeenCalledTimes(1);
});

it('keeps linear progress and the full delay with reduced motion', async () => {
  mockReduced = true;
  await render(button());
  await fireEvent(target(), 'pressIn');
  expect(withTiming).toHaveBeenCalledWith(
    1,
    expect.objectContaining({
      duration: 950,
      easing: Easing.linear,
      reduceMotion: ReduceMotion.Never,
    })
  );
  await advance(949);
  expect(confirm).not.toHaveBeenCalled();
  await advance(1);
  expect(confirm).toHaveBeenCalledTimes(1);
});

it('does not repeat an activation when the pending hold would finish', async () => {
  await render(button());
  await fireEvent(target(), 'pressIn');
  await advance(500);
  await activate();
  await advance(950);
  await fireEvent(target(), 'pressOut');
  expect(confirm).toHaveBeenCalledTimes(1);
});
