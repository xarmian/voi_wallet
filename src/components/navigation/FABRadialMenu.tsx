/**
 * FABRadialMenu - Floating Action Button with radial expandable menu
 *
 * Replaces the center Discover button with an animated menu that fans out
 * in a circular arc, providing quick access to key wallet actions.
 */

import { useContentWidth } from '@/hooks/useContentWidth';
import React, { useCallback, useMemo, useState } from 'react';
import {
  useIsSwapEnabled,
  useIsMessagingEnabled,
  useIsStakingEnabled,
} from '@/store/experimentalStore';
import {
  View,
  StyleSheet,
  TouchableWithoutFeedback,
  TouchableOpacity,
  Text,
  useWindowDimensions,
} from 'react-native';
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  withSpring,
  withTiming,
  interpolate,
  type SharedValue,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { LinearGradient } from 'expo-linear-gradient';
import { motionTiming, useMotion } from '@/hooks/useMotion';
import { buttonRotationFor, menuItemMotion } from './fabMotion';
import { Ionicons } from '@/components/common/Ionicons';
import { useNavigation } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '@/contexts/ThemeContext';
import { FIT_ONE_LINE, useEnlargedText } from '@/hooks/useEnlargedText';
import { springConfigs } from '@/utils/animations';
import { GlassCard } from '@/components/common/GlassCard';
import { useActiveAccount } from '@/store/walletStore';
import { useGroupUnreadCount, useGroupInvites } from '@/store/groupsStore';
import { useTotalUnreadCount } from '@/store/messagesStore';
import { useCurrentNetworkConfig } from '@/store/networkStore';
import { visibleFabItems, type FabItemId } from '@/navigation/tabVisibility';
import { buildStackScreenParams } from './fabMenuParams';
import {
  FAB_MENU_LABEL_SIZE,
  FAB_SIZE,
  fabBottomOffset,
  fabMenuLayout,
  type FabMenuLayout,
} from './fabGeometry';

// Menu item configuration
interface MenuItem {
  id: FabItemId;
  label: string;
  icon: keyof typeof Ionicons.glyphMap;
  screen: string;
  stackScreen?: string;
}

const MENU_ITEMS: MenuItem[] = [
  {
    id: 'discover',
    label: 'Discover',
    icon: 'compass',
    screen: 'Discover',
  },
  {
    id: 'swap',
    label: 'Swap Tokens',
    icon: 'swap-horizontal',
    screen: 'Home',
    stackScreen: 'Swap',
  },
  {
    id: 'send',
    label: 'Send Tokens',
    icon: 'arrow-up',
    screen: 'Home',
    stackScreen: 'Send',
  },
  {
    id: 'receive',
    label: 'Receive Tokens',
    icon: 'arrow-down',
    screen: 'Home',
    stackScreen: 'Receive',
  },
  {
    id: 'stake',
    label: 'Staking',
    icon: 'layers-outline',
    screen: 'Home',
    stackScreen: 'Staking',
  },
  {
    id: 'claim',
    label: 'Claim Tokens',
    icon: 'gift-outline',
    screen: 'Home',
    stackScreen: 'ClaimableTokens',
  },
  {
    id: 'messages',
    label: 'Messages',
    icon: 'chatbubbles',
    screen: 'Friends',
    stackScreen: 'MessagesInbox',
  },
];

const FAB_ICON_SIZE = 24; // Compass/close icon, proportional to FAB_SIZE

// Individual menu item component
interface FABMenuItemProps {
  item: MenuItem;
  index: number;
  totalItems: number;
  menuProgress: SharedValue<number>;
  layout: FabMenuLayout;
  reduced: boolean;
  /** Takes taps only while the menu is open. */
  open: boolean;
  onPress: () => void;
}

const FABMenuItem: React.FC<FABMenuItemProps> = ({
  item,
  index,
  totalItems,
  menuProgress,
  layout,
  reduced,
  open,
  onPress,
}) => {
  const { theme } = useTheme();
  const enlarged = useEnlargedText();

  // Calculate vertical position - items stack upward from the FAB
  // Reverse index so first item in array appears at bottom of stack (closest to FAB)
  const reverseIndex = totalItems - 1 - index;
  const targetY = -(layout.firstOffset + reverseIndex * layout.step);

  const animatedStyle = useAnimatedStyle(() => {
    const progress = menuProgress.value;
    // Stagger based on reverse index (bottom items animate first)
    const staggeredProgress = interpolate(
      progress,
      [reverseIndex * 0.08, 0.3 + reverseIndex * 0.12],
      [0, 1],
      'clamp'
    );

    const motion = menuItemMotion(staggeredProgress, targetY, reduced);
    return {
      transform: [{ translateY: motion.translateY }, { scale: motion.scale }],
      opacity: motion.opacity,
    };
  });

  return (
    // While the menu is closed the card lies invisible behind the button, and at
    // a large text size it reaches the tabs on either side.
    <Animated.View
      style={[styles.menuItemWrapper, animatedStyle]}
      pointerEvents={open ? 'auto' : 'none'}
    >
      <GlassCard
        variant="medium"
        padding="sm"
        onPress={onPress}
        accessibilityLabel={item.label}
        borderRadius={16}
        style={{ width: layout.cardWidth }}
        borderColor={theme.colors.border}
      >
        <View style={styles.menuItemContent}>
          <View
            style={[
              styles.menuItemIconContainer,
              { backgroundColor: theme.colors.primary + '20' },
            ]}
          >
            <Ionicons name={item.icon} size={20} color={theme.colors.primary} />
          </View>
          <Text
            style={[
              styles.menuItemLabel,
              { color: theme.colors.text },
              enlarged && styles.menuItemLabelEnlarged,
            ]}
            numberOfLines={1}
            {...(enlarged && FIT_ONE_LINE)}
            maxFontSizeMultiplier={layout.maxFontSizeMultiplier}
          >
            {item.label}
          </Text>
        </View>
      </GlassCard>
    </Animated.View>
  );
};

// The label carries the menu state and the unread count. Android rebuilds a
// view's content description when its label changes, but not when an
// accessibilityValue loses its text, so a count kept in the value would still
// be announced after it drops to zero. An expanded accessibilityState is left
// out because Android would then offer expand and collapse actions that only
// flip the native state without opening or closing the menu.
const fabAccessibilityLabel = (
  open: boolean,
  messages: number,
  invites: number
): string => {
  const parts = [open ? 'Close actions menu' : 'Open actions menu'];
  if (messages)
    parts.push(`${messages} unread message${messages === 1 ? '' : 's'}`);
  if (invites) parts.push(`${invites} group invite${invites === 1 ? '' : 's'}`);
  return parts.join(', ');
};

// Main FAB Radial Menu component. The button is seated in the tab bar's
// content row (see fabGeometry), above the bottom safe-area inset.
export const FABRadialMenu: React.FC = () => {
  const { theme } = useTheme();
  const insets = useSafeAreaInsets();
  const bottomOffset = fabBottomOffset(insets.bottom);
  const navigation = useNavigation<any>();
  const activeAccount = useActiveAccount();
  const messages = useTotalUnreadCount() + useGroupUnreadCount();
  const invites = useGroupInvites('known').length;
  const unreadCount = messages + invites;
  const [menuOpen, setMenuOpen] = useState(false);

  // Experimental feature flags
  const swapEnabled = useIsSwapEnabled();
  const messagingEnabled = useIsMessagingEnabled();
  const stakingEnabled = useIsStakingEnabled();
  const networkConfig = useCurrentNetworkConfig();

  // The items the active network has, behind their experimental flags
  const visibleMenuItems = useMemo(() => {
    const shown = visibleFabItems(networkConfig, {
      swapEnabled,
      messagingEnabled,
      stakingEnabled,
    });
    return MENU_ITEMS.filter((item) => shown.includes(item.id));
  }, [networkConfig, swapEnabled, messagingEnabled, stakingEnabled]);

  const { fontScale, height } = useWindowDimensions();
  const width = useContentWidth();
  const layout = fabMenuLayout({
    fontScale,
    width,
    height,
    topInset: insets.top,
    bottomInset: insets.bottom,
    itemCount: visibleMenuItems.length,
  });

  // Animation shared values
  const menuProgress = useSharedValue(0);
  const buttonRotation = useSharedValue(0);
  const isOpen = useSharedValue(false);

  // Open menu animation
  const { reduced, move } = useMotion();
  const openMenu = useCallback(() => {
    setMenuOpen(true);
    isOpen.value = true;
    menuProgress.value = reduced
      ? withTiming(1, motionTiming(move))
      : withSpring(1, springConfigs.bouncy);
    buttonRotation.value = reduced
      ? buttonRotationFor(true, true)
      : withSpring(buttonRotationFor(true, false), springConfigs.snappy);
  }, [menuProgress, buttonRotation, isOpen, reduced, move]);

  // Close menu animation with optional completion callback
  const closeMenu = useCallback(
    (onComplete?: () => void) => {
      setMenuOpen(false);
      isOpen.value = false;
      const done = (finished?: boolean) => {
        'worklet';
        if (finished && onComplete) {
          scheduleOnRN(onComplete);
        }
      };
      menuProgress.value = reduced
        ? withTiming(0, motionTiming(move), done)
        : withSpring(0, springConfigs.snappy, done);
      buttonRotation.value = reduced ? 0 : withSpring(0, springConfigs.snappy);
    },
    [menuProgress, buttonRotation, isOpen, reduced, move]
  );

  // Toggle menu
  const toggleMenu = useCallback(() => {
    if (isOpen.value) {
      closeMenu();
    } else {
      openMenu();
    }
  }, [isOpen, openMenu, closeMenu]);

  // Handle menu item press
  const handleItemPress = useCallback(
    (item: MenuItem) => {
      const navigateToScreen = () => {
        if (item.stackScreen) {
          // Navigate to nested stack screen. The ID-vs-address distinction that
          // broke Swap (TASK-313) lives in buildStackScreenParams, where it is
          // unit-tested — see the comment there.
          const params = buildStackScreenParams(
            item.stackScreen,
            activeAccount
          );

          // Use Main -> Tab -> Stack screen navigation path
          navigation.navigate('Main', {
            screen: item.screen,
            params: {
              screen: item.stackScreen,
              params,
              initial: false, // Prevents showing initial route first
            },
          });
        } else {
          // Direct tab navigation (Discover)
          // Navigate through Main to reach the tab
          navigation.navigate('Main', {
            screen: item.screen,
          });
        }
      };

      // Close menu and navigate after animation completes
      closeMenu(navigateToScreen);
    },
    [navigation, activeAccount, closeMenu]
  );

  // The backdrop is still there while the menu closes, and the second tap of a
  // double tap on a card lands on it. Closing again would cancel the animation
  // that opens the card's screen when it ends.
  const handleBackdropPress = useCallback(() => {
    if (isOpen.value) closeMenu();
  }, [isOpen, closeMenu]);

  // Backdrop animated style
  const backdropAnimatedStyle = useAnimatedStyle(() => ({
    opacity: interpolate(menuProgress.value, [0, 1], [0, 0.65]),
    pointerEvents: menuProgress.value > 0.1 ? 'auto' : 'none',
  }));

  // Button rotation style
  const buttonIconStyle = useAnimatedStyle(() => ({
    transform: [{ rotate: `${buttonRotation.value}deg` }],
  }));

  // Compass icon opacity (fades out)
  const compassOpacityStyle = useAnimatedStyle(() => ({
    opacity: interpolate(menuProgress.value, [0, 0.4], [1, 0]),
    position: 'absolute' as const,
  }));

  // Close icon opacity (fades in)
  const closeIconOpacityStyle = useAnimatedStyle(() => ({
    opacity: interpolate(menuProgress.value, [0.4, 0.8], [0, 1]),
    position: 'absolute' as const,
  }));

  // Menu container style (for pointer events)
  const menuContainerStyle = useAnimatedStyle(() => ({
    pointerEvents: menuProgress.value > 0 ? 'auto' : 'box-none',
  }));

  return (
    <>
      {/* Dark backdrop overlay. Hidden from screen readers, which close the
          menu with the labelled centre button instead. */}
      <Animated.View
        style={[
          styles.backdrop,
          { backgroundColor: theme.colors.scrim },
          backdropAnimatedStyle,
        ]}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        testID="fab-backdrop"
      >
        <TouchableWithoutFeedback onPress={handleBackdropPress}>
          <View style={StyleSheet.absoluteFill} />
        </TouchableWithoutFeedback>
      </Animated.View>

      {/* Menu items and FAB button container */}
      <Animated.View
        style={[
          styles.menuContainer,
          { bottom: bottomOffset },
          menuContainerStyle,
        ]}
        pointerEvents="box-none"
      >
        {/* Menu items - positioned radially around center */}
        {visibleMenuItems.map((item, index) => (
          <FABMenuItem
            key={item.id}
            item={item}
            index={index}
            totalItems={visibleMenuItems.length}
            menuProgress={menuProgress}
            layout={layout}
            reduced={reduced}
            open={menuOpen}
            onPress={() => handleItemPress(item)}
          />
        ))}

        {/* Center FAB button with badge wrapper */}
        <View style={styles.fabButtonWrapper}>
          <TouchableOpacity
            style={[
              styles.fabButton,
              { backgroundColor: theme.colors.primary },
              theme.glowShadows.md,
            ]}
            onPress={toggleMenu}
            activeOpacity={0.8}
            accessibilityRole="button"
            accessibilityLabel={fabAccessibilityLabel(
              menuOpen,
              messages,
              invites
            )}
            testID="fab-button"
          >
            <LinearGradient
              pointerEvents="none"
              colors={[theme.gradients.primary[0], theme.colors.primary]}
              start={{ x: 0.2, y: 0 }}
              end={{ x: 0.8, y: 1 }}
              style={[
                styles.fabButton,
                {
                  borderWidth: 1,
                  borderColor: theme.glassLevels[1].border,
                },
              ]}
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
            >
              <Animated.View style={buttonIconStyle}>
                {/* Compass icon (visible when closed) */}
                <Animated.View style={compassOpacityStyle}>
                  <Ionicons
                    name="compass"
                    size={FAB_ICON_SIZE}
                    color={theme.colors.buttonText}
                  />
                </Animated.View>
                {/* Close icon (visible when open) */}
                <Animated.View style={closeIconOpacityStyle}>
                  <Ionicons
                    name="close"
                    size={FAB_ICON_SIZE}
                    color={theme.colors.buttonText}
                  />
                </Animated.View>
                {/* Hide the sizing placeholder with opacity: Android treats a
                  transparent text colour as unset and draws default black. */}
                <Ionicons
                  testID="fab-compass-placeholder"
                  name="compass"
                  size={FAB_ICON_SIZE}
                  color={theme.colors.buttonText}
                  style={{ opacity: 0 }}
                  accessibilityElementsHidden
                  importantForAccessibility="no-hide-descendants"
                />
              </Animated.View>
            </LinearGradient>
          </TouchableOpacity>

          {/* Unread messages badge */}
          {unreadCount > 0 && (
            <View
              style={[
                styles.unreadBadge,
                { backgroundColor: theme.colors.error },
              ]}
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
            >
              <Text
                style={[
                  styles.unreadBadgeText,
                  { color: theme.colors.onError },
                ]}
              >
                {unreadCount > 99 ? '99+' : unreadCount}
              </Text>
            </View>
          )}
        </View>
      </Animated.View>
    </>
  );
};

const styles = StyleSheet.create({
  backdrop: {
    ...StyleSheet.absoluteFill,
    zIndex: 999,
  },
  menuContainer: {
    position: 'absolute',
    left: 0,
    right: 0,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 1000,
  },
  fabButtonWrapper: {
    position: 'relative',
  },
  fabButton: {
    width: FAB_SIZE,
    height: FAB_SIZE,
    borderRadius: FAB_SIZE / 2,
    justifyContent: 'center',
    alignItems: 'center',
  },
  menuItemWrapper: {
    position: 'absolute',
    alignItems: 'center',
    justifyContent: 'center',
  },
  menuItemContent: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  menuItemIconContainer: {
    width: 32,
    height: 32,
    borderRadius: 8,
    justifyContent: 'center',
    alignItems: 'center',
  },
  menuItemLabel: {
    fontSize: FAB_MENU_LABEL_SIZE,
    fontWeight: '600',
  },
  // The label takes what the icon leaves and fits it.
  menuItemLabelEnlarged: {
    flexShrink: 1,
  },
  unreadBadge: {
    position: 'absolute',
    top: -8,
    right: -8,
    minWidth: 20,
    height: 20,
    borderRadius: 10,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 6,
  },
  unreadBadgeText: {
    fontSize: 11,
    fontWeight: '700',
  },
});

export default FABRadialMenu;
