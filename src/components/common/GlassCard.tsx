import React, { useMemo, useCallback } from 'react';
import {
  View,
  StyleSheet,
  Pressable,
  ViewStyle,
  StyleProp,
  AccessibilityActionEvent,
  AccessibilityActionInfo,
  AccessibilityRole,
  AccessibilityState,
} from 'react-native';
import Animated, {
  useAnimatedStyle,
  withSpring,
  withTiming,
  useSharedValue,
} from 'react-native-reanimated';
import { useTheme } from '@/contexts/ThemeContext';
import { GlassSurface, glassLevelByVariant } from './GlassSurface';
import { springConfigs, timingConfigs } from '@/utils/animations';

export type GlassVariant = 'light' | 'medium' | 'heavy' | 'chromatic';

interface GlassCardProps {
  /** Glass intensity variant */
  variant?: GlassVariant;
  /** Skip native blur in recycled rows. */
  noBlur?: boolean;
  /** Enable border glow effect */
  borderGlow?: boolean;
  /** Glow color (defaults to primary) */
  glowColor?: string;
  /** Enable press animation */
  animated?: boolean;
  /** Press handler */
  onPress?: () => void;
  /** Long press handler */
  onLongPress?: () => void;
  /** Additional container style */
  style?: StyleProp<ViewStyle>;
  /** Children content */
  children: React.ReactNode;
  /** Border radius override */
  borderRadius?: number;
  /** Padding preset */
  padding?: 'none' | 'sm' | 'md' | 'lg';
  /** Disable the top highlight gradient */
  noHighlight?: boolean;
  /** Override the glass edge color */
  borderColor?: string;
  /** Test ID for testing */
  testID?: string;
  /**
   * Groups the card's children into a single accessibility element. Defaults to
   * `true` for the pressable variant (a tappable card should be one target;
   * this also matches RN `Pressable`'s own default) and is left unset for the
   * static variant so its inner text stays individually navigable.
   *
   * NOTE: a grouped card makes nested controls unreachable to a screen reader.
   * If the card contains a secondary action, expose it through
   * `accessibilityActions` rather than relying on the nested touchable.
   */
  accessible?: boolean;
  /**
   * Accessible name. Strongly recommended whenever `onPress`/`onLongPress` is
   * given — without it a pressable card is an unlabeled leaf.
   */
  accessibilityLabel?: string;
  /** Describes the outcome of activating the card. */
  accessibilityHint?: string;
  /**
   * Defaults to `button` when the card is pressable, and is unset otherwise.
   * Override for e.g. `link`, `checkbox` or `radio` semantics.
   */
  accessibilityRole?: AccessibilityRole;
  /** e.g. `{ selected: true }` / `{ disabled: true }` for stateful cards. */
  accessibilityState?: AccessibilityState;
  /**
   * Secondary actions the card offers (e.g. dismiss). Required whenever a
   * pressable card visually nests another control, because grouping makes that
   * nested control unreachable via a screen reader.
   */
  accessibilityActions?: AccessibilityActionInfo[];
  /** Handles the actions declared in `accessibilityActions`. */
  onAccessibilityAction?: (event: AccessibilityActionEvent) => void;
}

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

export const GlassCard: React.FC<GlassCardProps> = ({
  variant = 'medium',
  noBlur,
  borderGlow = false,
  glowColor,
  animated = true,
  onPress,
  onLongPress,
  style,
  children,
  borderRadius,
  padding = 'md',
  noHighlight = false,
  borderColor,
  testID,
  accessible,
  accessibilityLabel,
  accessibilityHint,
  accessibilityRole,
  accessibilityState,
  accessibilityActions,
  onAccessibilityAction,
}) => {
  const { theme } = useTheme();

  // Animation values
  const scale = useSharedValue(1);
  const pressOpacity = useSharedValue(1);

  const resolvedBorderRadius =
    borderRadius ??
    StyleSheet.flatten(style)?.borderRadius ??
    theme.borderRadius.xl;

  // Padding values based on preset
  const paddingValue = useMemo(() => {
    switch (padding) {
      case 'none':
        return 0;
      case 'sm':
        return theme.spacing.sm;
      case 'md':
        return theme.spacing.md;
      case 'lg':
        return theme.spacing.lg;
      default:
        return theme.spacing.md;
    }
  }, [padding, theme.spacing]);

  // Press handlers
  const handlePressIn = useCallback(() => {
    if (!animated) return;
    scale.value = withSpring(0.98, springConfigs.snappy);
    pressOpacity.value = withTiming(0.92, timingConfigs.instant);
  }, [animated, scale, pressOpacity]);

  const handlePressOut = useCallback(() => {
    if (!animated) return;
    scale.value = withSpring(1, springConfigs.snappy);
    pressOpacity.value = withTiming(1, timingConfigs.fast);
  }, [animated, scale, pressOpacity]);

  // Animated styles
  const animatedContainerStyle = useAnimatedStyle(() => ({
    transform: [{ scale: scale.value }],
    opacity: pressOpacity.value,
  }));

  const containerStyles = [
    styles.container,
    borderGlow
      ? {
          ...theme.glowShadows.md,
          shadowColor: glowColor ?? theme.glowShadows.md.shadowColor,
        }
      : theme.shadows.md,
    style,
    { borderRadius: resolvedBorderRadius },
  ];

  const renderContent = () => (
    <>
      <GlassSurface
        level={glassLevelByVariant[variant]}
        style={[
          StyleSheet.absoluteFill,
          { borderRadius: resolvedBorderRadius },
        ]}
        noBlur={noBlur}
        edgeColor={borderColor}
        highlight={!noHighlight}
        pointerEvents="none"
      />
      <View style={[styles.content, { padding: paddingValue }]}>
        {children}
      </View>
    </>
  );

  // If pressable, wrap in AnimatedPressable
  if (onPress || onLongPress) {
    return (
      <AnimatedPressable
        onPress={onPress}
        onLongPress={onLongPress}
        onPressIn={handlePressIn}
        onPressOut={handlePressOut}
        style={[containerStyles, animatedContainerStyle]}
        testID={testID}
        // A tappable card is a single target: group its children so a screen
        // reader announces one control instead of walking loose text nodes.
        accessible={accessible ?? true}
        accessibilityRole={accessibilityRole ?? 'button'}
        accessibilityLabel={accessibilityLabel}
        accessibilityHint={accessibilityHint}
        accessibilityState={accessibilityState}
        accessibilityActions={accessibilityActions}
        onAccessibilityAction={onAccessibilityAction}
      >
        {renderContent()}
      </AnimatedPressable>
    );
  }

  // Non-pressable version — a static card is a container, so it stays
  // transparent to the a11y tree unless a caller opts into grouping/labelling.
  if (animated) {
    return (
      <Animated.View
        style={[containerStyles, animatedContainerStyle]}
        testID={testID}
        accessible={accessible}
        accessibilityRole={accessibilityRole}
        accessibilityLabel={accessibilityLabel}
        accessibilityHint={accessibilityHint}
        accessibilityState={accessibilityState}
      >
        {renderContent()}
      </Animated.View>
    );
  }

  return (
    <View
      style={containerStyles}
      testID={testID}
      accessible={accessible}
      accessibilityRole={accessibilityRole}
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={accessibilityHint}
      accessibilityState={accessibilityState}
    >
      {renderContent()}
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    position: 'relative',
  },
  content: {
    position: 'relative',
    zIndex: 1,
    width: '100%',
  },
});

export default GlassCard;
