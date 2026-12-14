import React from 'react';
import { StyleSheet } from 'react-native';
import Animated, {
  useAnimatedStyle,
  type SharedValue,
} from 'react-native-reanimated';

/** A swipe action lies behind its row, and would show through it at rest. */
export function SwipeReveal({
  progress,
  children,
}: {
  progress: SharedValue<number>;
  children: React.ReactNode;
}) {
  const shown = useAnimatedStyle(() => ({
    opacity: progress.value > 0 ? 1 : 0,
  }));
  return <Animated.View style={[styles.row, shown]}>{children}</Animated.View>;
}
const styles = StyleSheet.create({ row: { flexDirection: 'row' } });
