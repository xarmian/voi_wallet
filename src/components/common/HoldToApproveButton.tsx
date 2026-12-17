import React, { useLayoutEffect, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  Platform,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  type AccessibilityState,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { useTheme } from '@/contexts/ThemeContext';
import { motionTiming, useMotion } from '@/hooks/useMotion';
import { Ionicons } from './Ionicons';

interface HoldToApproveButtonProps {
  onConfirm: () => void;
  disabled?: boolean;
  children: React.ReactNode;
  accessibilityLabel: string;
  accessibilityState?: AccessibilityState;
  style?: StyleProp<ViewStyle>;
  testID?: string;
  icon?: React.ReactNode;
}

const hint = 'Hold to approve';

export function HoldToApproveButton({
  onConfirm,
  disabled = false,
  children,
  accessibilityLabel,
  accessibilityState,
  style,
  testID,
  icon,
}: HoldToApproveButtonProps) {
  const web = Platform.OS === 'web';
  const { theme } = useTheme();
  const motion = useMotion();
  const progress = useSharedValue(0);
  const fill = useAnimatedStyle(() => ({ width: `${progress.value * 100}%` }));
  const [showHint, setShowHint] = useState(false);
  const hintTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined
  );
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pressing = useRef(false);
  const confirm = useRef(onConfirm);

  // A review can change while the finger stays down.
  useLayoutEffect(() => {
    confirm.current = onConfirm;
  }, [onConfirm]);

  useLayoutEffect(() => () => clearTimeout(hintTimer.current), []);

  useLayoutEffect(() => {
    return () => {
      clearTimeout(timer.current);
      timer.current = undefined;
      pressing.current = false;
      cancelAnimation(progress);
      progress.set(0);
    };
  }, [disabled, progress]);

  const start = () => {
    if (disabled || pressing.current) return;
    pressing.current = true;
    clearTimeout(hintTimer.current);
    setShowHint(false);
    progress.set(0);
    progress.set(
      withTiming(1, {
        ...motionTiming(motion.hold),
        easing: Easing.linear,
      })
    );
    timer.current = setTimeout(() => {
      timer.current = undefined;
      confirm.current();
    }, motion.hold);
  };

  const release = () => {
    if (!pressing.current) return;
    pressing.current = false;
    cancelAnimation(progress);
    progress.set(withTiming(0, motionTiming(motion.tap)));
    if (timer.current === undefined) return;
    clearTimeout(timer.current);
    timer.current = undefined;
    setShowHint(true);
    AccessibilityInfo.announceForAccessibility(hint);
    hintTimer.current = setTimeout(() => setShowHint(false), 1800);
  };

  const activate = () => {
    if (disabled || (pressing.current && timer.current === undefined)) return;
    clearTimeout(timer.current);
    timer.current = undefined;
    cancelAnimation(progress);
    progress.set(0);
    return onConfirm();
  };

  return (
    <TouchableOpacity
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ ...accessibilityState, disabled }}
      accessibilityHint="Press and hold to approve"
      accessibilityActions={[{ name: 'activate' }]}
      onAccessibilityAction={({ nativeEvent }) => {
        if (nativeEvent.actionName === 'activate') return activate();
      }}
      activeOpacity={1}
      disabled={disabled}
      onPressIn={web ? undefined : start}
      onPressOut={web ? undefined : release}
      onPress={web ? activate : release}
      style={[
        styles.button,
        {
          backgroundColor: theme.colors.primary,
          borderRadius: theme.borderRadius.lg,
        },
        disabled && styles.disabled,
        style,
      ]}
    >
      <Animated.View
        pointerEvents="none"
        style={[styles.fill, { backgroundColor: theme.colors.overlay }, fill]}
      />
      {icon === undefined ? (
        <Ionicons
          name="lock-closed-outline"
          size={19}
          color={theme.colors.buttonText}
        />
      ) : (
        icon
      )}
      {children}
      {showHint && !disabled && (
        <View
          pointerEvents="none"
          style={[styles.hint, { backgroundColor: theme.colors.primary }]}
        >
          <Text
            adjustsFontSizeToFit
            numberOfLines={1}
            style={[styles.hintText, { color: theme.colors.buttonText }]}
          >
            {hint}
          </Text>
        </View>
      )}
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  button: {
    minWidth: 44,
    minHeight: 56,
    overflow: 'hidden',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  disabled: { opacity: 0.5 },
  fill: { position: 'absolute', start: 0, top: 0, bottom: 0 },
  hint: {
    ...StyleSheet.absoluteFill,
    justifyContent: 'center',
    paddingHorizontal: 8,
  },
  hintText: { fontWeight: '600', fontSize: 16, textAlign: 'center' },
});
