import React from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, {
  type SharedValue,
  useAnimatedStyle,
} from 'react-native-reanimated';
import { ChromeGlass } from '@/components/common/ChromeGlass';
import { useFullWidthBar } from '@/hooks/useContentWidth';
import { frostOpacity } from '@/hooks/useHeaderFrost';

// Keep the centered title and the screen's own back, reject, or done control.
export function SignerHeaderFrame({
  children,
  scrollY,
}: {
  children: React.ReactNode;
  scrollY?: SharedValue<number>;
}) {
  const fullWidthBar = useFullWidthBar(styles.row.paddingHorizontal);
  const frost = useAnimatedStyle(() => ({
    opacity: scrollY ? frostOpacity(scrollY.value) : 1,
  }));
  return (
    <View style={[styles.row, fullWidthBar]}>
      <Animated.View
        style={[StyleSheet.absoluteFill, frost]}
        pointerEvents="none"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        <ChromeGlass
          level={3}
          bottomBorderOnly
          style={StyleSheet.absoluteFill}
        />
      </Animated.View>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 10,
    minHeight: 65,
  },
});
