import React, { useCallback, useMemo } from 'react';
import { View, Text, StyleSheet, Pressable } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons } from '@/components/common/Ionicons';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';
import AccountSelector, {
  ACCOUNT_SELECTOR_WIDTH,
} from '../account/AccountSelector';
import { useThemedStyles, useThemeColors } from '@/hooks/useThemedStyles';
import { WRAPPED_ROW_ITEM, useEnlargedText } from '@/hooks/useEnlargedText';
import { Theme } from '@/constants/themes';
import { useTheme } from '@/contexts/ThemeContext';
import { SafeBlurView } from './SafeBlurView';
import { springConfigs } from '@/utils/animations';

interface UniversalHeaderProps {
  title: string;
  subtitle?: string;
  onAccountSelectorPress?: () => void;
  showAccountSelector?: boolean;
  showBackButton?: boolean;
  onBackPress?: () => void;
  rightAction?: React.ReactNode;
  /** Make header floating with glass effect */
  floating?: boolean;
  /** Show bottom border */
  showBorder?: boolean;
  /** Large title style */
  largeTitle?: boolean;
  /** Test ID for the header container */
  testID?: string;
  /**
   * Accessible name for the back button. Defaults to "Go back" — override when
   * the destination is worth naming (e.g. "Back to accounts").
   */
  backAccessibilityLabel?: string;
  /** Hint for the back button. */
  backAccessibilityHint?: string;
  /** Test ID for the back button. */
  backButtonTestID?: string;
}

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

export default function UniversalHeader({
  title,
  subtitle,
  onAccountSelectorPress,
  showAccountSelector = true,
  showBackButton = false,
  onBackPress,
  rightAction,
  floating = false,
  showBorder = false,
  largeTitle = false,
  testID,
  backAccessibilityLabel = 'Go back',
  backAccessibilityHint,
  backButtonTestID,
}: UniversalHeaderProps) {
  const styles = useThemedStyles(createStyles);
  const themeColors = useThemeColors();
  const { theme } = useTheme();
  const hasNFTBackground = !!theme.backgroundImageUrl;
  const isDark = theme.mode === 'dark';
  // Above the default text size the row wraps: the back button and the title
  // keep the first line, and whatever doesn't fit beside them moves below.
  const enlarged = useEnlargedText();

  // Back button animation
  const backButtonScale = useSharedValue(1);

  const handleBackPressIn = useCallback(() => {
    backButtonScale.value = withSpring(0.9, springConfigs.snappy);
  }, [backButtonScale]);

  const handleBackPressOut = useCallback(() => {
    backButtonScale.value = withSpring(1, springConfigs.snappy);
  }, [backButtonScale]);

  const animatedBackButtonStyle = useAnimatedStyle(() => ({
    transform: [{ scale: backButtonScale.value }],
  }));

  // Glass background colors
  const glassBackgroundColor = useMemo(() => {
    if (floating || hasNFTBackground) {
      return isDark ? 'rgba(20, 20, 25, 0.75)' : 'rgba(255, 255, 255, 0.8)';
    }
    return 'transparent';
  }, [floating, hasNFTBackground, isDark]);

  // Highlight gradient for glass effect
  const highlightColors = useMemo((): [string, string] => {
    return isDark
      ? ['rgba(255, 255, 255, 0.08)', 'rgba(255, 255, 255, 0)']
      : ['rgba(255, 255, 255, 0.5)', 'rgba(255, 255, 255, 0)'];
  }, [isDark]);

  const headerContent = (
    <>
      {/* The back button and the title, always on the same line */}
      <View style={[styles.titleGroup, enlarged && styles.titleGroupWrapped]}>
        {/* Back button with glass pill */}
        {showBackButton && (
          <AnimatedPressable
            style={[styles.backButton, animatedBackButtonStyle]}
            onPress={onBackPress}
            onPressIn={handleBackPressIn}
            onPressOut={handleBackPressOut}
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
            // Icon-only control: without an explicit name this is an unlabeled
            // leaf on every one of the ~40 screens that mount this header.
            accessible
            accessibilityRole="button"
            accessibilityLabel={backAccessibilityLabel}
            accessibilityHint={backAccessibilityHint}
            testID={backButtonTestID}
          >
            <View
              style={[
                styles.backButtonInner,
                {
                  backgroundColor: theme.colors.glassBackground,
                  borderColor: theme.colors.glassBorder,
                },
              ]}
            >
              <Ionicons
                name="chevron-back"
                size={22}
                color={themeColors.text}
              />
            </View>
          </AnimatedPressable>
        )}

        {/* Title section */}
        <View
          style={[
            styles.titleContainer,
            enlarged && styles.titleContainerWrapped,
          ]}
        >
          <Text
            style={[
              largeTitle ? styles.largeTitle : styles.title,
              { color: themeColors.text },
            ]}
            numberOfLines={1}
            // A long title that doesn't fit beside the back button, the account
            // selector and a right action shrinks a little before truncating.
            adjustsFontSizeToFit
            minimumFontScale={0.8}
            accessibilityRole="header"
          >
            {title}
          </Text>
          {subtitle && (
            <Text
              style={[styles.subtitle, { color: themeColors.textMuted }]}
              numberOfLines={2}
            >
              {subtitle}
            </Text>
          )}
        </View>
      </View>

      {/* Right side: account selector and/or right action. The selector's
          slot is a fixed width (see accountSelectorContainer), so the title
          gets everything else in the row. */}
      {showAccountSelector && (
        <View
          style={styles.accountSelectorContainer}
          testID="header-account-selector"
        >
          <AccountSelector onPress={onAccountSelectorPress ?? (() => {})} />
        </View>
      )}

      {/* Right action area */}
      {rightAction && (
        <View
          style={[
            styles.rightActionContainer,
            enlarged && styles.rightActionWrapped,
            showAccountSelector && styles.rightActionAfterSelector,
          ]}
        >
          {rightAction}
        </View>
      )}
    </>
  );

  // Floating glass header or NFT background header
  if (hasNFTBackground || floating) {
    const blurTint = isDark ? 'dark' : 'light';
    return (
      <SafeBlurView
        intensity={theme.glass.medium.blur}
        tint={blurTint}
        style={[
          styles.header,
          floating && styles.floatingHeader,
          {
            borderBottomColor: showBorder
              ? theme.colors.glassBorder
              : 'transparent',
            borderBottomWidth: showBorder ? 1 : 0,
          },
        ]}
        testID={testID}
      >
        {/* Glass overlay */}
        <View
          style={[
            styles.glassOverlay,
            { backgroundColor: glassBackgroundColor },
          ]}
          pointerEvents="none"
        />

        {/* Top highlight gradient for glass depth */}
        <LinearGradient
          colors={highlightColors}
          style={styles.highlightGradient}
          start={{ x: 0, y: 0 }}
          end={{ x: 0, y: 1 }}
          pointerEvents="none"
        />

        {/* Header content */}
        <View style={[styles.headerContent, enlarged && styles.rowWrapped]}>
          {headerContent}
        </View>
      </SafeBlurView>
    );
  }

  // Standard header (no glass effect)
  return (
    <View
      style={[
        styles.header,
        enlarged && styles.rowWrapped,
        {
          backgroundColor: theme.colors.background,
          borderBottomColor: showBorder ? theme.colors.border : 'transparent',
          borderBottomWidth: showBorder ? 1 : 0,
        },
      ]}
      testID={testID}
    >
      {headerContent}
    </View>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    header: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      paddingHorizontal: theme.spacing.lg,
      paddingVertical: theme.spacing.md,
      position: 'relative',
      overflow: 'hidden',
    },
    floatingHeader: {
      marginHorizontal: theme.spacing.md,
      marginTop: theme.spacing.sm,
      borderRadius: theme.borderRadius.xl,
      borderWidth: 1,
      borderColor: theme.colors.glassBorder,
    },
    glassOverlay: {
      ...StyleSheet.absoluteFill,
    },
    highlightGradient: {
      position: 'absolute',
      top: 0,
      left: 0,
      right: 0,
      height: 32,
    },
    headerContent: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      flex: 1,
      position: 'relative',
      zIndex: 1,
    },
    // What wraps is right-aligned; the title's group fills the first line.
    rowWrapped: {
      flexWrap: 'wrap',
      justifyContent: 'flex-end',
      rowGap: theme.spacing.sm,
    },
    titleGroup: {
      flexDirection: 'row',
      alignItems: 'center',
      flexGrow: 1,
      flexShrink: 1,
      flexBasis: 'auto',
      minWidth: 0,
    },
    titleGroupWrapped: WRAPPED_ROW_ITEM,
    backButton: {
      marginRight: theme.spacing.sm,
    },
    backButtonInner: {
      width: 36,
      height: 36,
      borderRadius: theme.borderRadius.md,
      borderWidth: 1,
      alignItems: 'center',
      justifyContent: 'center',
    },
    // The title fills whatever the back button, the account selector and
    // the right action leave; minWidth 0 lets it shrink below its text width
    // so the title truncates rather than pushing the controls out.
    titleContainer: {
      flexGrow: 1,
      flexShrink: 1,
      flexBasis: 'auto',
      minWidth: 0,
      paddingRight: theme.spacing.sm,
    },
    // The group is then as wide as the title needs, not the whole line, so
    // the account selector stays beside a title that leaves it room.
    titleContainerWrapped: { flexGrow: 0 },
    title: {
      fontSize: theme.typography.heading2.fontSize,
      fontWeight: theme.typography.heading2.fontWeight,
      letterSpacing: theme.typography.heading2.letterSpacing,
    },
    largeTitle: {
      fontSize: theme.typography.heading1.fontSize,
      fontWeight: theme.typography.heading1.fontWeight,
      letterSpacing: theme.typography.heading1.letterSpacing,
    },
    subtitle: {
      fontSize: theme.typography.caption.fontSize,
      fontWeight: theme.typography.caption.fontWeight,
      marginTop: 2,
    },
    // A fixed slot the size of the selector (avatar and chevron): it never
    // grows or shrinks, whatever the title or the account's name.
    accountSelectorContainer: {
      width: ACCOUNT_SELECTOR_WIDTH,
      flexGrow: 0,
      flexShrink: 0,
      alignItems: 'flex-end',
    },
    rightActionContainer: {
      flexDirection: 'row',
      alignItems: 'center',
    },
    // Never wider than the line: a network chip truncates its name instead.
    rightActionWrapped: {
      flexShrink: 1,
      maxWidth: '100%',
    },
    rightActionAfterSelector: {
      marginLeft: theme.spacing.sm,
    },
  });
