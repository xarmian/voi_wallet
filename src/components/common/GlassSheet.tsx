import { columnStyle } from '@/constants/layout';
import React, { useEffect, useState } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { AppModal } from './AppModal';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '@/contexts/ThemeContext';
import { motionTiming, useMotion } from '@/hooks/useMotion';
import { ChromeGlass } from './ChromeGlass';
import { Ionicons } from './Ionicons';

interface GlassSheetProps {
  visible: boolean;
  onClose: () => void;
  /** See AppModal. */
  onLink?: () => void;
  title: string;
  children: React.ReactNode;
  testID?: string;
  closeAccessibilityLabel?: string;
  scrollable?: boolean;
  keyboardAvoiding?: boolean;
  /**
   * Drawn last in the sheet's Modal, over the scrim and the whole sheet. While
   * it is set, screen readers reach only the overlay.
   */
  overlay?: React.ReactNode;
}

export function GlassSheet({
  visible,
  onClose,
  onLink,
  title,
  children,
  testID,
  closeAccessibilityLabel = 'Close',
  scrollable = false,
  keyboardAvoiding = false,
  overlay,
}: GlassSheetProps) {
  const { theme } = useTheme();
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const { move, rise, spring, reduced } = useMotion();
  const dim = useSharedValue(0);
  const progress = useSharedValue(0);
  // Keep the modal mounted through the exit, including an interrupted entrance.
  const [mounted, setMounted] = useState(visible);
  if (visible && !mounted) setMounted(true);

  useEffect(() => {
    if (!mounted) return;
    const target = visible ? 1 : 0;
    const finish = (finished?: boolean) => {
      'worklet';
      if (finished && !visible) scheduleOnRN(setMounted, false);
    };
    dim.value = withTiming(target, motionTiming(move));
    progress.value = spring
      ? withSpring(target, spring, finish)
      : withTiming(target, motionTiming(rise), finish);
  }, [mounted, visible, dim, progress, move, rise, spring]);

  const scrimStyle = useAnimatedStyle(() => ({ opacity: dim.value }));
  const sheetStyle = useAnimatedStyle(() =>
    reduced
      ? { opacity: progress.value }
      : {
          transform: [
            { translateY: `${(1 - progress.value) * 100}%` as const },
          ],
        }
  );

  if (!mounted) return null;
  const Container = keyboardAvoiding ? KeyboardAvoidingView : View;
  const behavior = Platform.OS === 'ios' ? 'padding' : 'height';
  return (
    <AppModal
      transparent
      animationType="none"
      statusBarTranslucent
      onRequestClose={onClose}
      onLink={onLink}
    >
      <Container
        style={styles.container}
        accessibilityElementsHidden={!!overlay}
        importantForAccessibility={overlay ? 'no-hide-descendants' : 'auto'}
        {...(keyboardAvoiding && { behavior })}
      >
        <Animated.View
          style={[
            StyleSheet.absoluteFill,
            { backgroundColor: theme.colors.overlay },
            scrimStyle,
          ]}
        >
          <Pressable
            accessible={false}
            testID="sheet-scrim"
            style={StyleSheet.absoluteFill}
            onPress={onClose}
          />
        </Animated.View>
        <Animated.View
          testID={testID}
          // Not under an overlay: iOS would reach only this view, never the
          // overlay, which is a modal view too.
          accessibilityViewIsModal={!overlay}
          accessibilityLabel={title}
          style={[columnStyle, { maxHeight: height - insets.top }, sheetStyle]}
        >
          <ChromeGlass
            level={3}
            solidWithoutBlur
            style={[styles.sheet, { paddingBottom: insets.bottom + 20 }]}
          >
            <View
              testID="sheet-grabber"
              style={[
                styles.grabber,
                { backgroundColor: theme.colors.textMuted },
              ]}
            />
            <View style={styles.header}>
              <Text
                accessibilityRole="header"
                style={[styles.title, { color: theme.colors.text }]}
              >
                {title}
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={closeAccessibilityLabel}
                onPress={onClose}
                style={[
                  styles.close,
                  {
                    backgroundColor: theme.glassLevels[1].fill,
                    borderColor: theme.glassLevels[1].border,
                  },
                ]}
              >
                <Ionicons name="close" size={20} color={theme.colors.text} />
              </Pressable>
            </View>
            {scrollable ? (
              <ScrollView
                style={{ maxHeight: height * 0.85 }}
                keyboardShouldPersistTaps="handled"
              >
                {children}
              </ScrollView>
            ) : (
              children
            )}
          </ChromeGlass>
        </Animated.View>
      </Container>
      {overlay}
    </AppModal>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, justifyContent: 'flex-end' },
  sheet: {
    flexShrink: 1,
    overflow: 'hidden',
    borderTopLeftRadius: 34,
    borderTopRightRadius: 34,
    paddingTop: 9,
    paddingHorizontal: 20,
  },
  grabber: {
    width: 38,
    height: 5,
    borderRadius: 12,
    alignSelf: 'center',
    opacity: 0.45,
    marginBottom: 9,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    marginBottom: 12,
  },
  title: { flexShrink: 1, fontSize: 24, fontWeight: '700' },
  close: {
    width: 44,
    height: 44,
    borderRadius: 22,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
