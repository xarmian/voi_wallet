import { useEffect } from 'react';
import {
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
} from 'react-native-reanimated';
import { useMotion } from './useMotion';

/** Finite: an endless pulse redraws the whole screen on every frame. */
const PULSE_COUNT = 3;

/**
 * Animated style for an icon that asks for attention: it pulses a few times
 * whenever `active` becomes true, then rests at its normal size.
 */
export function useAttentionPulse(active = true) {
  const scale = useSharedValue(1);
  const { reduced, hold } = useMotion();

  useEffect(() => {
    if (!active || reduced) {
      scale.value = 1;
      return;
    }
    scale.value = withRepeat(
      withSequence(
        withTiming(1.1, { duration: hold }),
        withTiming(1, { duration: hold })
      ),
      PULSE_COUNT,
      false
    );
  }, [scale, active, reduced, hold]);

  return useAnimatedStyle(() => ({ transform: [{ scale: scale.value }] }));
}
