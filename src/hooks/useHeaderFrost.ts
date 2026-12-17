import {
  useAnimatedScrollHandler,
  useSharedValue,
} from 'react-native-reanimated';

export function frostOpacity(y: number) {
  'worklet';
  return Math.max(0, Math.min(1, (y / 130) * 1.65));
}

export function useHeaderFrost() {
  const scrollY = useSharedValue(0);
  const onScroll = useAnimatedScrollHandler((event) => {
    scrollY.value = event.contentOffset.y;
  });
  return { scrollY, onScroll };
}
