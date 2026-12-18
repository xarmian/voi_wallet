/**
 * OfflineBanner — app-wide passive offline indicator (TASK-40 / R-03).
 *
 * Before this, `@react-native-community/netinfo` was a declared dependency that
 * was never imported: when the device dropped connectivity the app showed stale
 * cached balances with no signal at all, and pull-to-refresh silently did
 * nothing. This is the single passive surface for that state.
 *
 * MOUNT POINT — mounted at the App root (`App.tsx`), outside `NavigationContainer`,
 * so it survives every navigation and covers auth/onboarding screens too.
 * `AuthProvider` sits BELOW that point (`AppNavigator`), so a root-level banner
 * cannot read auth state — which is fine and deliberate here: connectivity is
 * orthogonal to whether the user is unlocked, and the banner consumes no wallet
 * or auth state whatsoever. (PLAN-12 records this caveat; the alternative —
 * moving the banner inside `AppNavigator` — would buy access to state this
 * component does not want and lose coverage of the pre-auth screens.)
 *
 * PLACEMENT — an in-flow bar at the very bottom of the app, below the navigator
 * (and so below the tab bar). It takes its own space, so it covers nothing.
 *
 * KEYBOARD — not rendered while the keyboard is open. The keyboard covers the
 * bar anyway, and without it the screens reach the window's bottom again, which
 * the keyboard-avoiding layouts assume.
 *
 * SAFE AREA — the bar fills the bottom inset itself. There is no
 * `SafeAreaProvider` at the App root (each navigator creates its own via React
 * Navigation's `SafeAreaProviderCompat`), so `useSafeAreaInsets()` is
 * unavailable here. This reads the static `initialWindowMetrics` captured at
 * launch instead, which `SafeAreaProviderCompat` also starts from. The app is
 * portrait-locked (`app.config.js`), so the inset does not change at runtime.
 */

import React, { useEffect, useState } from 'react';
import { Keyboard, Platform, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@/components/common/Ionicons';
import Animated, { FadeInDown, FadeOutDown } from 'react-native-reanimated';
import { initialWindowMetrics } from 'react-native-safe-area-context';
import { useConnectivity } from '@/hooks/useConnectivity';
import { useStatusAnnouncement } from '@/hooks/useStatusAnnouncement';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { Theme } from '@/constants/themes';

const MESSAGE = "You're offline — balances may be out of date";

/** Static bottom inset. `initialWindowMetrics` is null on web. */
const BOTTOM_INSET = initialWindowMetrics?.insets.bottom ?? 0;

/**
 * Whether the keyboard is open. The banner is mounted for the app's whole life,
 * so the keyboard is closed when this starts.
 */
function useKeyboardOpen(): boolean {
  const [isOpen, setIsOpen] = useState(false);

  useEffect(() => {
    const show = Keyboard.addListener(
      Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow',
      () => setIsOpen(true)
    );
    const hide = Keyboard.addListener('keyboardDidHide', () =>
      setIsOpen(false)
    );
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);

  return isOpen;
}

export default function OfflineBanner() {
  const { isOffline } = useConnectivity();
  const isKeyboardOpen = useKeyboardOpen();
  const styles = useThemedStyles(createStyles);
  // Not tied to the keyboard, so closing it does not repeat the message.
  useStatusAnnouncement(isOffline ? MESSAGE : null);

  if (!isOffline || isKeyboardOpen) {
    return null;
  }

  return (
    <Animated.View
      entering={FadeInDown.duration(220)}
      exiting={FadeOutDown.duration(180)}
      style={styles.container}
      pointerEvents="none"
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
      testID="offline-banner"
    >
      <View style={styles.row}>
        <Ionicons
          name="cloud-offline-outline"
          size={16}
          color={styles.icon.color}
        />
        <Text style={styles.text}>{MESSAGE}</Text>
      </View>
    </Animated.View>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: {
      paddingTop: theme.spacing.sm,
      paddingBottom: BOTTOM_INSET + theme.spacing.sm,
      paddingHorizontal: theme.spacing.md,
      backgroundColor: theme.colors.warning,
      borderTopWidth: 1,
      borderTopColor: theme.glassLevels[2].highlight,
      borderTopLeftRadius: theme.borderRadius.lg,
      borderTopRightRadius: theme.borderRadius.lg,
      ...theme.shadows.md,
    },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: theme.spacing.sm,
    },
    // The banner is filled with theme.colors.warning, so its icon and text use
    // the ink chosen for that fill. A theme text colour could lose contrast.
    icon: {
      color: theme.colors.onWarning,
    },
    text: {
      ...theme.typography.bodySmall,
      flexShrink: 1,
      fontWeight: '600',
      color: theme.colors.onWarning,
      textAlign: 'center',
    },
  });
