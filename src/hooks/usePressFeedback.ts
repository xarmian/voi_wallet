import {
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { motionTiming, useMotion } from './useMotion';

export function usePressFeedback({
  disabled = false,
  loading = false,
  dimOnPress = false,
} = {}) {
  const { spring, tap } = useMotion();
  const scale = useSharedValue(1);
  const opacity = useSharedValue(1);

  function setPressed(pressed: boolean) {
    scale.value = spring ? withSpring(pressed ? 0.96 : 1, spring) : 1;
    if (!spring || dimOnPress) {
      opacity.value = withTiming(pressed ? 0.85 : 1, motionTiming(tap));
    }
  }

  const animatedStyle = useAnimatedStyle(() => ({
    transform: [{ scale: scale.value }],
    opacity: disabled && !loading ? 0.5 : opacity.value,
  }));

  return {
    animatedStyle,
    onPressIn: () => {
      if (!disabled && !loading) setPressed(true);
    },
    onPressOut: () => setPressed(false),
  };
}
