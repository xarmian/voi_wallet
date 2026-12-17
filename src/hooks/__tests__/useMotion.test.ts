import { AccessibilityInfo } from 'react-native';
import { act, renderHook } from '@testing-library/react-native';
import { lightTheme } from '@/constants/themes';
import { useTheme } from '@/contexts/ThemeContext';
import { resolveMotion, useMotion } from '../useMotion';

jest.mock('@/contexts/ThemeContext', () => ({ useTheme: jest.fn() }));

it('preserves the theme motion values and spring', () => {
  expect(resolveMotion(lightTheme.motion, false)).toEqual({
    reduced: false,
    tap: 110,
    move: 320,
    rise: 520,
    hold: 950,
    spring: lightTheme.motion.spring,
  });
});

it('shortens transitions and removes the spring while keeping the hold duration', () => {
  expect(resolveMotion(lightTheme.motion, true)).toEqual({
    reduced: true,
    tap: 60,
    move: 110,
    rise: 140,
    hold: 950,
    spring: null,
  });
});

it('follows a Reduce Motion change while mounted', async () => {
  jest.mocked(useTheme).mockReturnValue({ theme: lightTheme } as never);
  jest
    .spyOn(AccessibilityInfo, 'isReduceMotionEnabled')
    .mockResolvedValue(false);
  const listener = jest.spyOn(AccessibilityInfo, 'addEventListener');
  const { result } = await renderHook(useMotion);
  expect(result.current.reduced).toBe(false);
  const call = listener.mock.calls.find(
    ([name]) => name === 'reduceMotionChanged'
  );
  const change = call![1] as unknown as (enabled: boolean) => void;
  await act(() => change(true));
  expect(result.current.reduced).toBe(true);
  expect(result.current.spring).toBeNull();
});
