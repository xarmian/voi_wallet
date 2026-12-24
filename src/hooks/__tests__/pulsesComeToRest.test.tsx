/**
 * Runs the real animations on fake timers: a pulse must be seen, and must then
 * leave its value alone for good.
 */
import React from 'react';
import { StyleSheet } from 'react-native';
import { act, render } from '@testing-library/react-native';
import Animated from 'react-native-reanimated';

import { GlassButton } from '@/components/common/GlassButton';
import { useAttentionPulse } from '../useAttentionPulse';

jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/hooks/useReducedMotion', () => ({
  useReducedMotion: () => false,
}));
jest.mock('@/components/common/Ionicons', () => ({ Ionicons: () => null }));
jest.mock('@/utils/haptics', () => ({ hapticImpact: jest.fn() }));

const STEP = 100;

const sample = async (read: () => number, ms: number) => {
  const values: number[] = [];
  for (let at = 0; at < ms; at += STEP) {
    await act(async () => {
      jest.advanceTimersByTime(STEP);
    });
    values.push(read());
  }
  return values;
};

beforeEach(() => {
  jest.useFakeTimers();
});
afterEach(() => {
  jest.useRealTimers();
});

it('an attention pulse grows the icon, then rests at its normal size', async () => {
  const Icon = () => (
    <Animated.View testID="icon" style={useAttentionPulse()} />
  );
  const view = await render(<Icon />);
  const scale = () =>
    view.getByTestId('icon').props.jestAnimatedStyle.value.transform[0]
      .scale as number;

  const values = await sample(scale, 12000);

  expect(Math.max(...values)).toBeGreaterThan(1.05);
  expect(new Set(values.slice(6500 / STEP))).toEqual(new Set([1]));
});

it('the glow of a button that was just enabled pulses without a jump, then rests', async () => {
  const button = (disabled: boolean) => (
    <GlassButton
      label="Send"
      glow
      disabled={disabled}
      onPress={() => {}}
      testID="btn"
    />
  );
  const view = await render(button(true));
  const opacity = () => {
    const glow = view.getByTestId('btn').queryAll((node) => {
      const style = StyleSheet.flatten(node.props.style) ?? {};
      return (
        node.props.pointerEvents === 'none' &&
        style.backgroundColor ===
          require('@/constants/themes').lightTheme.colors.glowPrimary
      );
    });
    expect(glow).toHaveLength(1);
    return glow[0].props.jestAnimatedStyle.value.opacity as number;
  };
  await sample(opacity, 1000);
  expect(opacity()).toBe(0);

  await view.rerender(button(false));
  const values = await sample(opacity, 14000);

  expect(Math.max(...values)).toBeGreaterThan(0.55);
  const steps = values.slice(1).map((v, i) => Math.abs(v - values[i]));
  // The fade in from zero is the fastest part; after it, only the slow pulse.
  expect(Math.max(...steps.slice(500 / STEP))).toBeLessThan(0.05);
  expect(new Set(values.slice(8500 / STEP))).toEqual(new Set([0.4]));
});
