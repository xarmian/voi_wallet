import React, { useMemo, useCallback, useEffect } from 'react';
import {
  View,
  StyleSheet,
  Pressable,
  ActivityIndicator,
  ViewStyle,
  TextStyle,
  StyleProp,
  AccessibilityRole,
  useWindowDimensions,
} from 'react-native';
import { Ionicons } from '@/components/common/Ionicons';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
  withRepeat,
  withSequence,
  Easing,
} from 'react-native-reanimated';
import { useTheme } from '@/contexts/ThemeContext';
import { GlassSurface } from './GlassSurface';
import { springConfigs, timingConfigs } from '@/utils/animations';
import { hapticImpact } from '@/utils/haptics';
import { useReducedMotion } from '@/hooks/useReducedMotion';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost';
export type ButtonSize = 'sm' | 'md' | 'lg';

interface GlassButtonProps {
  /** Button style variant */
  variant?: ButtonVariant;
  /** Button size */
  size?: ButtonSize;
  /** Ionicon name */
  icon?: keyof typeof Ionicons.glyphMap;
  /** Icon position */
  iconPosition?: 'left' | 'right';
  /** Button label */
  label: string;
  /** Loading state */
  loading?: boolean;
  /** Disabled state */
  disabled?: boolean;
  /** Enable glow effect */
  glow?: boolean;
  /** Make button full width */
  fullWidth?: boolean;
  /** Use pill shape (full rounded) */
  pill?: boolean;
  /** Color tint for secondary buttons (e.g. theme.colors.primary, or an rgba tint) */
  tint?: string;
  /** Press handler */
  onPress: () => void;
  /** Long press handler */
  onLongPress?: () => void;
  /** Additional container style */
  style?: StyleProp<ViewStyle>;
  /** Additional label style */
  labelStyle?: StyleProp<TextStyle>;
  /** Test ID */
  testID?: string;
  /**
   * Accessible name. Defaults to `label`; override when the visible text is an
   * abbreviation or otherwise reads poorly to a screen reader.
   */
  accessibilityLabel?: string;
  /** Describes the outcome of activating the button. */
  accessibilityHint?: string;
  /** Defaults to `button`; override for e.g. `link` or `tab` semantics. */
  accessibilityRole?: AccessibilityRole;
}

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);
const AnimatedText = Animated.Text;

export const GlassButton: React.FC<GlassButtonProps> = ({
  variant = 'primary',
  size = 'md',
  icon,
  iconPosition = 'left',
  label,
  loading = false,
  disabled = false,
  glow = false,
  fullWidth = false,
  pill = false,
  tint,
  onPress,
  onLongPress,
  style,
  labelStyle,
  testID,
  accessibilityLabel,
  accessibilityHint,
  accessibilityRole = 'button',
}) => {
  const { theme } = useTheme();
  const reducedMotion = useReducedMotion();

  // Animation values
  const scale = useSharedValue(1);
  const pressOpacity = useSharedValue(1);
  const glowOpacity = useSharedValue(glow ? 0.4 : 0);

  // Start glow pulse if enabled
  useEffect(() => {
    if (glow && !disabled && !loading && !reducedMotion) {
      glowOpacity.value = withRepeat(
        withSequence(
          withTiming(0.6, {
            duration: 1200,
            easing: Easing.inOut(Easing.ease),
          }),
          withTiming(0.3, { duration: 1200, easing: Easing.inOut(Easing.ease) })
        ),
        -1,
        false
      );
    } else if (glow && !disabled && !loading) {
      // DR-13: under Reduce Motion the glow stays on, but static — the infinite
      // pulse never starts, so it costs nothing and never animates.
      glowOpacity.value = 0.4;
    } else {
      glowOpacity.value = withTiming(0, timingConfigs.normal);
    }
  }, [glow, disabled, loading, reducedMotion, glowOpacity]);

  // Above the default text size the button grows with its label instead of
  // clipping it: the size's height becomes a minimum, the content row gets
  // vertical padding, and the label may shrink and wrap beside its icon. At
  // the default size and below, none of that applies and the height is fixed.
  const grown = useWindowDimensions().fontScale > 1;

  // Size configurations. paddingVertical is used only when grown.
  const sizeConfig = useMemo(() => {
    switch (size) {
      case 'sm':
        return {
          height: 36,
          paddingHorizontal: theme.spacing.md,
          paddingVertical: 6,
          fontSize: 14,
          iconSize: 16,
          borderRadius: pill ? theme.borderRadius.pill : theme.borderRadius.md,
        };
      case 'lg':
        return {
          height: 56,
          paddingHorizontal: theme.spacing.xl,
          paddingVertical: 10,
          fontSize: 17,
          iconSize: 22,
          borderRadius: pill ? theme.borderRadius.pill : theme.borderRadius.xl,
        };
      default: // md
        return {
          height: 48,
          paddingHorizontal: theme.spacing.lg,
          paddingVertical: 8,
          fontSize: 16,
          iconSize: 20,
          borderRadius: pill ? theme.borderRadius.pill : theme.borderRadius.lg,
        };
    }
  }, [size, pill, theme.spacing, theme.borderRadius]);

  const textColor =
    variant === 'primary'
      ? theme.colors.buttonText
      : variant === 'ghost'
        ? theme.colors.primaryDark
        : theme.colors.text;
  const radius =
    StyleSheet.flatten(style)?.borderRadius ?? sizeConfig.borderRadius;

  // Press handlers
  const handlePressIn = useCallback(() => {
    if (disabled || loading) return;
    scale.value = withSpring(0.97, springConfigs.snappy);
    pressOpacity.value = withTiming(0.85, timingConfigs.instant);
  }, [disabled, loading, scale, pressOpacity]);

  const handlePressOut = useCallback(() => {
    scale.value = withSpring(1, springConfigs.snappy);
    pressOpacity.value = withTiming(1, timingConfigs.fast);
  }, [scale, pressOpacity]);

  const handlePress = useCallback(() => {
    if (disabled || loading) return;
    // Light tactile confirmation on every primary/secondary/ghost press;
    // wiring it here propagates haptics to buttons app-wide. Fire-and-forget.
    hapticImpact('light');
    onPress();
  }, [disabled, loading, onPress]);

  // Animated styles
  const animatedContainerStyle = useAnimatedStyle(() => ({
    transform: [{ scale: scale.value }],
    opacity: disabled && !loading ? 0.5 : pressOpacity.value,
  }));

  const animatedGlowStyle = useAnimatedStyle(() => ({
    opacity: glowOpacity.value,
  }));

  // A caller's height overrides the size's through style order. It has no
  // effect on minHeight, which would win over a smaller caller height in
  // layout, so a grown button drops minHeight when the caller sets a height.
  const callerSetsHeight = StyleSheet.flatten(style)?.height !== undefined;

  const containerStyles: StyleProp<ViewStyle> = [
    styles.container,
    !grown && { height: sizeConfig.height },
    grown && !callerSetsHeight && { minHeight: sizeConfig.height },
    {
      borderRadius: radius,
      borderColor:
        variant === 'ghost' ? theme.colors.primaryDark : 'transparent',
      borderWidth: variant === 'ghost' ? 1.5 : 0,
    },
    variant === 'primary' && {
      backgroundColor: theme.colors.primary,
      ...theme.glowShadows.md,
    },
    fullWidth && styles.fullWidth,
    style,
  ];

  // Text styles
  const textStyles = useMemo(
    (): StyleProp<TextStyle> =>
      [
        styles.label,
        grown && styles.labelGrow,
        {
          fontSize: sizeConfig.fontSize,
          color: textColor,
          fontWeight: '600' as const,
          letterSpacing: -0.018 * sizeConfig.fontSize,
        },
        labelStyle as TextStyle,
      ].filter(Boolean),
    [sizeConfig.fontSize, textColor, labelStyle, grown]
  );

  // When grown, the label fits to at most one line per word, so a word wider
  // than the line normally shrinks the label instead of splitting. Only the
  // line count is checked: a multi-word label can still split a word when part
  // of it shares a line with another word.
  const labelFitProps = grown
    ? {
        numberOfLines: label.trim().split(/\s+/).length,
        adjustsFontSizeToFit: true,
      }
    : undefined;

  // Render icon
  const renderIcon = () => {
    if (!icon || loading) return null;
    return (
      <Ionicons
        name={icon}
        size={sizeConfig.iconSize}
        color={textColor}
        style={iconPosition === 'left' ? styles.iconLeft : styles.iconRight}
      />
    );
  };

  // Render button content
  const renderContent = () => (
    <>
      {variant === 'secondary' && (
        <GlassSurface
          level={1}
          pointerEvents="none"
          style={[StyleSheet.absoluteFill, { borderRadius: radius }]}
        >
          {tint && (
            <View
              style={[
                StyleSheet.absoluteFill,
                {
                  backgroundColor: tint,
                  opacity: tint.startsWith('rgba')
                    ? 1
                    : theme.mode === 'dark'
                      ? 0.25
                      : 0.15,
                },
              ]}
            />
          )}
        </GlassSurface>
      )}
      {variant === 'primary' && (
        <View
          pointerEvents="none"
          style={[
            StyleSheet.absoluteFill,
            {
              borderRadius: radius,
              borderTopWidth: 1,
              borderTopColor: '#ffffff5c',
            },
          ]}
        />
      )}
      {glow && (
        <Animated.View
          style={[
            StyleSheet.absoluteFill,
            {
              backgroundColor: tint ?? theme.colors.glowPrimary,
              borderRadius: radius,
            },
            animatedGlowStyle,
          ]}
          pointerEvents="none"
        />
      )}

      {/* Content */}
      <View
        style={[
          styles.content,
          { paddingHorizontal: sizeConfig.paddingHorizontal },
          grown && { paddingVertical: sizeConfig.paddingVertical },
        ]}
      >
        {loading ? (
          <ActivityIndicator size="small" color={textColor} />
        ) : (
          <>
            {icon && iconPosition === 'left' && renderIcon()}
            <AnimatedText style={textStyles} {...labelFitProps}>
              {label}
            </AnimatedText>
            {icon && iconPosition === 'right' && renderIcon()}
          </>
        )}
      </View>
    </>
  );

  return (
    <AnimatedPressable
      onPress={handlePress}
      onLongPress={onLongPress}
      onPressIn={handlePressIn}
      onPressOut={handlePressOut}
      disabled={disabled || loading}
      style={[containerStyles, animatedContainerStyle]}
      testID={testID}
      accessible
      accessibilityRole={accessibilityRole}
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityHint={accessibilityHint}
      // `loading` swaps the label for a spinner and blocks presses, so it must
      // be announced as both busy and unavailable — not silently inert.
      accessibilityState={{ disabled: disabled || loading, busy: loading }}
    >
      {renderContent()}
    </AnimatedPressable>
  );
};

const styles = StyleSheet.create({
  container: {
    overflow: 'visible',
    position: 'relative',
    justifyContent: 'center',
    alignItems: 'center',
  },
  fullWidth: {
    width: '100%',
  },
  content: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 1,
  },
  label: {
    textAlign: 'center',
  },
  labelGrow: {
    flexShrink: 1,
  },
  iconLeft: {
    marginRight: 8,
  },
  iconRight: {
    marginLeft: 8,
  },
});

export default GlassButton;
