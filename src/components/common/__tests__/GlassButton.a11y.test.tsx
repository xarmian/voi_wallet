/**
 * GlassButton accessibility + reduce-motion tests (TASK-42).
 *
 * GlassButton is imported at ~18 sites. Its `label` was already enough for RN
 * to infer a name, but `disabled`/`loading` were never surfaced as
 * `accessibilityState`, so a busy or unavailable button was announced as a
 * perfectly ordinary one. Its glow is a `withRepeat` pulse with its own 1200ms
 * durations, outside the shared animation configs, so the button itself must
 * end the pulse and skip it under Reduce Motion.
 */

import React from 'react';
import { render } from '@testing-library/react-native';

import { GlassButton } from '../GlassButton';

jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));

jest.mock(
  '@expo/vector-icons',
  () => ({
    Ionicons: () => null,
  }),
  { virtual: true }
);

jest.mock('@/utils/haptics', () => ({
  hapticImpact: jest.fn(),
}));

const mockUseReducedMotion = jest.fn(() => false);
jest.mock('@/hooks/useReducedMotion', () => ({
  useReducedMotion: () => mockUseReducedMotion(),
}));

const mockWithRepeat = jest.fn();
const mockWithSequence = jest.fn();
jest.mock('react-native-reanimated', () => {
  const actual = jest.requireActual('react-native-reanimated/mock');
  return {
    ...actual,
    __esModule: true,
    default: actual.default ?? actual,
    withRepeat: (...args: unknown[]) => {
      mockWithRepeat(...args);
      return 0;
    },
    withSequence: (...args: unknown[]) => {
      mockWithSequence(...args);
      return 0;
    },
  };
});

beforeEach(() => {
  mockUseReducedMotion.mockReturnValue(false);
  mockWithRepeat.mockClear();
  mockWithSequence.mockClear();
});

describe('GlassButton accessibility', () => {
  it('exposes the visible label as the accessible name with a button role', async () => {
    const { getByTestId } = await render(
      <GlassButton label="Send" onPress={() => {}} testID="btn" />
    );

    const button = getByTestId('btn');
    expect(button.props.accessibilityLabel).toBe('Send');
    expect(button.props.accessibilityRole).toBe('button');
  });

  it('lets callers override the accessible name and add a hint', async () => {
    const { getByTestId } = await render(
      <GlassButton
        label="Max"
        accessibilityLabel="Send maximum spendable amount"
        accessibilityHint="Fills the amount field with your full balance"
        onPress={() => {}}
        testID="btn"
      />
    );

    const button = getByTestId('btn');
    expect(button.props.accessibilityLabel).toBe(
      'Send maximum spendable amount'
    );
    expect(button.props.accessibilityHint).toBe(
      'Fills the amount field with your full balance'
    );
  });

  it('surfaces `disabled` as accessibilityState', async () => {
    const { getByTestId } = await render(
      <GlassButton label="Send" disabled onPress={() => {}} testID="btn" />
    );

    expect(getByTestId('btn').props.accessibilityState).toEqual({
      disabled: true,
      busy: false,
    });
  });

  it('surfaces `loading` as both busy and disabled', async () => {
    const { getByTestId } = await render(
      <GlassButton label="Send" loading onPress={() => {}} testID="btn" />
    );

    expect(getByTestId('btn').props.accessibilityState).toEqual({
      disabled: true,
      busy: true,
    });
  });

  it('reports neither busy nor disabled in the resting state', async () => {
    const { getByTestId } = await render(
      <GlassButton label="Send" onPress={() => {}} testID="btn" />
    );

    expect(getByTestId('btn').props.accessibilityState).toEqual({
      disabled: false,
      busy: false,
    });
  });
});

describe('GlassButton reduce-motion (DR-13)', () => {
  it('pulses the glow a finite number of times, then rests', async () => {
    await render(
      <GlassButton label="Send" glow onPress={() => {}} testID="btn" />
    );

    expect(mockWithRepeat).toHaveBeenCalledTimes(1);
    const count = mockWithRepeat.mock.calls[0][1];
    expect(Number.isFinite(count)).toBe(true);
    expect(count).toBeGreaterThan(0);
    // One round goes up and back to the resting opacity, and the repeat starts
    // from that opacity, so no round begins with a jump.
    expect(mockWithSequence.mock.calls).toEqual([
      [0.6, 0.4],
      [0.4, 0],
    ]);
  });

  it.each(['disabled', 'loading'])(
    'does not start a pulse while %s',
    async (state) => {
      await render(
        <GlassButton
          label="Send"
          glow
          {...{ [state]: true }}
          onPress={() => {}}
          testID="btn"
        />
      );

      expect(mockWithRepeat).not.toHaveBeenCalled();
    }
  );

  it('never starts the glow pulse under Reduce Motion', async () => {
    mockUseReducedMotion.mockReturnValue(true);

    await render(
      <GlassButton label="Send" glow onPress={() => {}} testID="btn" />
    );

    expect(mockWithRepeat).not.toHaveBeenCalled();
  });

  it('does not start a pulse when `glow` is off, regardless of the preference', async () => {
    await render(<GlassButton label="Send" onPress={() => {}} testID="btn" />);

    expect(mockWithRepeat).not.toHaveBeenCalled();
  });
});
