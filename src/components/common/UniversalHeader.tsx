import React, { useCallback, useMemo, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Pressable,
  useWindowDimensions,
  type LayoutChangeEvent,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons } from '@/components/common/Ionicons';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';
import AccountSelector from '../account/AccountSelector';
import {
  ACCOUNT_SELECTOR_ICON_WIDTH,
  ACCOUNT_SELECTOR_MAX_WIDTH,
  accountSelectorFormFor,
} from '../account/accountSelectorForm';
import { useThemedStyles, useThemeColors } from '@/hooks/useThemedStyles';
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
  const { fontScale } = useWindowDimensions();

  // The account selector's slot is sized by the row (what the title leaves,
  // between a floor and a ceiling), never by the selector's content, so the
  // form chosen from its width can't feed back into that width.
  const [selectorSlotWidth, setSelectorSlotWidth] = useState<number | null>(
    null
  );
  const handleSelectorSlotLayout = useCallback((event: LayoutChangeEvent) => {
    setSelectorSlotWidth(event.nativeEvent.layout.width);
  }, []);
  const selectorForm = accountSelectorFormFor(selectorSlotWidth, fontScale);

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
            <Ionicons name="chevron-back" size={22} color={themeColors.text} />
          </View>
        </AnimatedPressable>
      )}

      {/* Title section */}
      <View style={styles.titleContainer}>
        <Text
          style={[
            largeTitle ? styles.largeTitle : styles.title,
            { color: themeColors.text },
          ]}
          numberOfLines={1}
          // A title that doesn't fit beside the icon-form selector shrinks a
          // little rather than truncating.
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

      {/* Right side: account selector and/or right action. Both sit in the
          header row itself, so the account selector can give up width before
          the title does (see accountSelectorContainer). */}
      {showAccountSelector && (
        <View
          style={styles.accountSelectorContainer}
          onLayout={handleSelectorSlotLayout}
          testID="header-account-selector"
        >
          <AccountSelector
            onPress={onAccountSelectorPress ?? (() => {})}
            compact={true}
            iconOnly={selectorForm === 'icon'}
            showBalance={false}
          />
        </View>
      )}

      {/* Right action area */}
      {rightAction && (
        <View
          style={[
            styles.rightActionContainer,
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
        <View style={styles.headerContent}>{headerContent}</View>
      </SafeBlurView>
    );
  }

  // Standard header (no glass effect)
  return (
    <View
      style={[
        styles.header,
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
    // The title starts at its full width and fills what the selector's slot
    // leaves; it gives up width only once that slot is at its floor.
    titleContainer: {
      flexGrow: 1,
      flexShrink: 1,
      flexBasis: 'auto',
      paddingRight: theme.spacing.sm,
    },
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
    // The slot takes what the title leaves (basis 0, grow 100 to the title's
    // 1) up to the 200 ceiling, and never less than the icon form. Its width
    // picks the selector's form (accountSelectorFormFor); the selector hugs
    // the slot's right edge.
    accountSelectorContainer: {
      flexGrow: 100,
      flexShrink: 1,
      flexBasis: 0,
      minWidth: ACCOUNT_SELECTOR_ICON_WIDTH,
      maxWidth: ACCOUNT_SELECTOR_MAX_WIDTH,
      alignItems: 'flex-end',
    },
    rightActionContainer: {
      flexDirection: 'row',
      alignItems: 'center',
    },
    rightActionAfterSelector: {
      marginLeft: theme.spacing.sm,
    },
  });
