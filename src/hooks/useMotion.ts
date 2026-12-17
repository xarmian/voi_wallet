import { Easing, ReduceMotion } from 'react-native-reanimated';
import type { Theme } from '@/constants/themes';
import { useTheme } from '@/contexts/ThemeContext';
import { useReducedMotion } from './useReducedMotion';

export function resolveMotion(motion: Theme['motion'], reduced: boolean) {
  return reduced
    ? {
        reduced,
        tap: 60,
        move: 110,
        rise: 140,
        hold: motion.hold,
        spring: null,
      }
    : { reduced, ...motion };
}

export function useMotion() {
  const { theme } = useTheme();
  return resolveMotion(theme.motion, useReducedMotion());
}

// The duration already accounts for reduced motion. Keep short fades visible.
export function motionTiming(duration: number) {
  return {
    duration,
    easing: Easing.out(Easing.quad),
    reduceMotion: ReduceMotion.Never,
  };
}
