import React from 'react';
import { AccessibilityInfo, Platform, Text } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { Easing, ReduceMotion, withTiming } from 'react-native-reanimated';
import { holdReleased } from '@/utils/holdRelease';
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
const button = (disabled = false, holdKey?: unknown, onConfirm = confirm) => (
  <HoldToApproveButton
    testID="approval"
    accessibilityLabel="Sign"
    accessibilityState={{ disabled, busy: disabled }}
    onConfirm={onConfirm}
    holdKey={holdKey}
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

it('handles an accessibility tap on the native view once', async () => {
  await render(button());
  expect(target().props.onAccessibilityTap).toEqual(expect.any(Function));
  await fireEvent(target(), 'accessibilityTap');
  expect(confirm).toHaveBeenCalledTimes(1);
});

it('ignores an accessibility tap while disabled', async () => {
  await render(button(true));
  await fireEvent(target(), 'accessibilityTap');
  expect(confirm).not.toHaveBeenCalled();
});

it('confirms only once when an accessibility tap completes a pending hold', async () => {
  await render(button());
  await fireEvent(target(), 'pressIn');
  await advance(500);
  await fireEvent(target(), 'accessibilityTap');
  expect(confirm).toHaveBeenCalledTimes(1);
  await advance(950);
  await fireEvent(target(), 'pressOut');
  await fireEvent(target(), 'press');
  expect(confirm).toHaveBeenCalledTimes(1);
});

it('confirms a native keyboard press without a preceding press-in', async () => {
  jest.replaceProperty(Platform, 'OS', 'android');
  await render(button());
  await fireEvent(target(), 'press');
  expect(confirm).toHaveBeenCalledTimes(1);
});

it('accepts a keyboard click after a canceled touch with no press', async () => {
  jest.replaceProperty(Platform, 'OS', 'android');
  await render(button());
  await fireEvent(target(), 'pressIn');
  await fireEvent(target(), 'pressOut');
  await advance(1);
  await fireEvent(target(), 'click', { nativeEvent: {} });
  expect(confirm).toHaveBeenCalledTimes(1);
});

it.each(['before', 'after'])(
  'treats a short touch press %s press-out as an early release',
  async (order) => {
    await render(button());
    await fireEvent(target(), 'pressIn');
    await advance(500);
    if (order === 'after') await fireEvent(target(), 'pressOut');
    await fireEvent(target(), 'press');
    expect(screen.getByText('Hold to approve')).toBeTruthy();
    await advance(950);
    expect(confirm).not.toHaveBeenCalled();
  }
);

it('cancels a hold when the request changes and accepts a fresh hold', async () => {
  const view = await render(button(false, 'first'));
  await fireEvent(target(), 'pressIn');
  await advance(500);
  await view.rerender(button(false, 'second'));
  await advance(950);
  expect(confirm).not.toHaveBeenCalled();
  await fireEvent(target(), 'pressOut');
  await fireEvent(target(), 'press');
  expect(confirm).not.toHaveBeenCalled();
  await fireEvent(target(), 'pressIn');
  await advance(950);
  expect(confirm).toHaveBeenCalledTimes(1);
});

it('uses the latest handler at 950 ms for the same request', async () => {
  const holdKey = {};
  const latest = jest.fn();
  const view = await render(button(false, holdKey));
  await fireEvent(target(), 'pressIn');
  await advance(500);
  await view.rerender(button(false, holdKey, latest));
  await advance(449);
  expect(latest).not.toHaveBeenCalled();
  await advance(1);
  expect(latest).toHaveBeenCalledTimes(1);
  expect(confirm).not.toHaveBeenCalled();
});

describe('the finger on the button', () => {
  const finger = { identifier: 0 };
  const secondFinger = { identifier: 1 };
  // The handler is called directly: a disabled button still gets the end of a
  // touch from the platform, but fireEvent leaves disabled buttons out.
  const touch = (
    name: 'onTouchStart' | 'onTouchEnd' | 'onTouchCancel',
    touches?: unknown[],
    changedTouches?: unknown[]
  ) =>
    act(() => {
      target().props[name]?.({ nativeEvent: { touches, changedTouches } });
    });
  const watch = () => {
    const released = jest.fn();
    void holdReleased().then(released);
    return released;
  };
  const settle = () => act(async () => {});

  it('stays registered when the hold completes, the button turns disabled and on press-out alone', async () => {
    const view = await render(button());
    await touch('onTouchStart', [finger], [finger]);
    await fireEvent(target(), 'pressIn');
    const released = watch();
    await advance(950);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(released).not.toHaveBeenCalled();
    await fireEvent(target(), 'pressOut');
    expect(released).not.toHaveBeenCalled();
    await view.rerender(button(true));
    expect(released).not.toHaveBeenCalled();
    await touch('onTouchEnd', []);
    expect(released).toHaveBeenCalledTimes(1);
  });

  it.each(['onTouchEnd', 'onTouchCancel'] as const)(
    'is released on %s',
    async (name) => {
      await render(button());
      await touch('onTouchStart', [finger], [finger]);
      const released = watch();
      await settle();
      expect(released).not.toHaveBeenCalled();
      await touch(name, []);
      expect(released).toHaveBeenCalledTimes(1);
    }
  );

  it('is released when the button is removed', async () => {
    const view = await render(button());
    await touch('onTouchStart', [finger], [finger]);
    const released = watch();
    await settle();
    expect(released).not.toHaveBeenCalled();
    await view.unmount();
    await settle();
    expect(released).toHaveBeenCalledTimes(1);
  });

  it('waits for both of two fingers and leaves nothing registered', async () => {
    await render(button());
    await touch('onTouchStart', [finger], [finger]);
    await touch('onTouchStart', [finger, secondFinger], [secondFinger]);
    const released = watch();
    await touch('onTouchEnd', [secondFinger], [finger]);
    expect(released).not.toHaveBeenCalled();
    await touch('onTouchEnd', [], [secondFinger]);
    expect(released).toHaveBeenCalledTimes(1);
    const later = watch();
    await settle();
    expect(later).toHaveBeenCalledTimes(1);
  });

  // iOS lists every finger on the screen, and tells the button only about the
  // ones that went down on it.
  it('does not wait for a finger that rests elsewhere on the screen', async () => {
    await render(button());
    await touch('onTouchStart', [secondFinger, finger], [finger]);
    const released = watch();
    await settle();
    expect(released).not.toHaveBeenCalled();
    await touch('onTouchEnd', [secondFinger], [finger]);
    expect(released).toHaveBeenCalledTimes(1);
  });

  // The end of a touch is lost with the view it began on, and a label may be
  // replaced during a hold.
  it('takes the touches itself, never its label', async () => {
    const view = await render(button());
    expect(target().props.pointerEvents).toBe('box-only');
    jest.replaceProperty(Platform, 'OS', 'web');
    await view.rerender(button());
    expect(target().props.pointerEvents).toBeUndefined();
  });

  it('is registered again after the end of a touch was lost', async () => {
    await render(button());
    await touch('onTouchStart', [finger], [finger]);
    const first = watch();
    await advance(5000);
    expect(first).toHaveBeenCalledTimes(1);
    await touch('onTouchStart', [finger], [finger]);
    const second = watch();
    await settle();
    expect(second).not.toHaveBeenCalled();
    await touch('onTouchEnd', [], [finger]);
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('goes on waiting when a second finger lands on the button', async () => {
    await render(button());
    await touch('onTouchStart', [finger], [finger]);
    const released = watch();
    await touch('onTouchStart', [finger, secondFinger], [secondFinger]);
    expect(released).not.toHaveBeenCalled();
    await touch('onTouchEnd', [], [finger, secondFinger]);
    expect(released).toHaveBeenCalledTimes(1);
  });

  it('is released by an end without a list of touches', async () => {
    await render(button());
    await touch('onTouchStart', [finger], [finger]);
    const released = watch();
    await settle();
    expect(released).not.toHaveBeenCalled();
    await touch('onTouchEnd');
    expect(released).toHaveBeenCalledTimes(1);
  });

  it('is not registered on web', async () => {
    jest.replaceProperty(Platform, 'OS', 'web');
    await render(button());
    expect(target().props.onTouchStart).toBeUndefined();
    await touch('onTouchStart', [finger], [finger]);
    const released = watch();
    await settle();
    expect(released).toHaveBeenCalledTimes(1);
  });
});
