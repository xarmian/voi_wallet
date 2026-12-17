import { act, renderHook } from '@testing-library/react-native';
import { usePressFeedback } from '../usePressFeedback';

jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));

let mockReduced = false;
jest.mock('../useReducedMotion', () => ({
  useReducedMotion: () => mockReduced,
}));
jest.mock('react-native-reanimated', () => {
  const mock = jest.requireActual('react-native-reanimated/mock');
  return {
    ...mock,
    useSharedValue: (initial: number) =>
      require('react').useRef(mock.useSharedValue(initial)).current,
  };
});

it.each([
  { reduced: false, scale: 0.96, opacity: 1 },
  { reduced: true, scale: 1, opacity: 0.85 },
])(
  'restores the resting appearance after a press with reduced motion $reduced',
  async ({ reduced, scale, opacity }) => {
    mockReduced = reduced;
    const { result, rerender } = await renderHook(() => usePressFeedback());
    await act(() => result.current.onPressIn());
    await rerender(undefined);
    expect(result.current.animatedStyle).toEqual({
      transform: [{ scale }],
      opacity,
    });
    await act(() => result.current.onPressOut());
    await rerender(undefined);
    expect(result.current.animatedStyle).toEqual({
      transform: [{ scale: 1 }],
      opacity: 1,
    });
  }
);
