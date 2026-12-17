import { lightTheme } from '@/constants/themes';
import { resolveMotion } from '../useMotion';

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
