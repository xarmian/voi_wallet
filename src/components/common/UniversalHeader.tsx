import React, { useCallback } from 'react';
import { View, Text, StyleSheet, Pressable } from 'react-native';
import { Ionicons } from '@/components/common/Ionicons';
import WholeWordText from '@/components/common/WholeWordText';
import Animated, {
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';
import AccountSelector, {
  ACCOUNT_SELECTOR_WIDTH,
} from '../account/AccountSelector';
import { useThemedStyles, useThemeColors } from '@/hooks/useThemedStyles';
import { useSideSpace } from '@/hooks/useContentWidth';
import { WRAPPED_ROW_ITEM, useEnlargedText } from '@/hooks/useEnlargedText';
import { Theme } from '@/constants/themes';
import { useTheme } from '@/contexts/ThemeContext';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { frostOpacity } from '@/hooks/useHeaderFrost';
import { ChromeGlass } from './ChromeGlass';
import { GlassSurface } from './GlassSurface';
import { springConfigs } from '@/utils/animations';

interface UniversalHeaderProps {
  title: string;
  titleAccessibilityLabel?: string;
  scrollY?: SharedValue<number>;
  subtitle?: string;
  /** Without this handler, the header hides the account selector. */
  onAccountSelectorPress?: () => void;
  showAccountSelector?: boolean;
  showBackButton?: boolean;
  onBackPress?: () => void;
  leading?: React.ReactNode;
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

function HeaderFrost({
  scrollY,
  edges,
}: {
  scrollY: SharedValue<number>;
  edges?: { left: number; right: number };
}) {
  const { top } = useSafeAreaInsets();
  const opacity = useAnimatedStyle(() => ({
    opacity: frostOpacity(scrollY.value),
  }));
  return (
    <Animated.View
      testID="header-frost"
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[StyleSheet.absoluteFill, { top: -top, ...edges }, opacity]}
    >
      <ChromeGlass level={3} bottomBorderOnly style={StyleSheet.absoluteFill} />
    </Animated.View>
  );
}

export default function UniversalHeader({
  title,
  titleAccessibilityLabel,
  scrollY,
  subtitle,
  onAccountSelectorPress,
  showAccountSelector = true,
  showBackButton = false,
  onBackPress,
  leading,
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
  // Above the default text size the row wraps: the back button and the title
  // keep the first line, and whatever doesn't fit beside them moves below.
  const enlarged = useEnlargedText();
  const hasSelector = showAccountSelector && onAccountSelectorPress != null;
  const sideSpace = useSideSpace();
  // On a wide window the glass reaches past the content column to the window edges.
  const edges =
    sideSpace > 0 && !floating
      ? { left: -sideSpace, right: -sideSpace }
      : undefined;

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
                leading != null && styles.roundBack,
                {
                  backgroundColor: theme.glassLevels[1].fill,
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

        {leading != null && <View style={styles.leading}>{leading}</View>}
        {/* Title section */}
        <View
          style={[
            styles.titleContainer,
            enlarged && styles.titleContainerWrapped,
          ]}
        >
          <WholeWordText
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
            accessibilityLabel={titleAccessibilityLabel}
          >
            {title}
          </WholeWordText>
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
      {hasSelector && (
        <View
          style={styles.accountSelectorContainer}
          testID="header-account-selector"
        >
          <AccountSelector onPress={onAccountSelectorPress} />
        </View>
      )}

      {/* Right action area */}
      {rightAction && (
        <View
          style={[
            styles.rightActionContainer,
            enlarged && styles.rightActionWrapped,
            hasSelector && styles.rightActionAfterSelector,
          ]}
        >
          {rightAction}
        </View>
      )}
    </>
  );

  const rowStyle = [
    styles.header,
    floating && styles.floatingHeader,
    enlarged && styles.rowWrapped,
  ];
  const border = showBorder &&
    !floating && {
      borderBottomColor: theme.colors.border,
      borderBottomWidth: 1,
    };

  if (scrollY || edges) {
    return (
      <View
        testID={testID}
        style={[
          rowStyle,
          // The border is on the glass; this keeps its point of row height.
          !scrollY && border && { paddingBottom: theme.spacing.md + 1 },
          { overflow: 'visible' },
        ]}
      >
        {scrollY ? (
          <HeaderFrost scrollY={scrollY} edges={edges} />
        ) : (
          <GlassSurface
            level={3}
            blur
            edgeColor="transparent"
            pointerEvents="none"
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={[StyleSheet.absoluteFill, edges, border]}
          />
        )}
        {headerContent}
      </View>
    );
  }

  return (
    <GlassSurface
      level={3}
      blur
      edgeColor={floating ? undefined : 'transparent'}
      style={[rowStyle, border]}
      testID={testID}
    >
      {headerContent}
    </GlassSurface>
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
    leading: { marginRight: 10, justifyContent: 'center' },
    backButton: {
      marginRight: theme.spacing.sm,
    },
    roundBack: { width: 44, height: 44, borderRadius: theme.borderRadius.pill },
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
