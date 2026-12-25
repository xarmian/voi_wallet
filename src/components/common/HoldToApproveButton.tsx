import React, { useLayoutEffect, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  type AccessibilityState,
  type GestureResponderEvent,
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
import { beginHold } from '@/utils/holdRelease';
import { Ionicons } from './Ionicons';

interface HoldToApproveButtonProps {
  onConfirm: () => void;
  holdKey?: unknown;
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
  holdKey,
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
  const touchPending = useRef(false);
  const endTouch = useRef<(() => void) | undefined>(undefined);
  const fingers = useRef(new Set<number>());
  const confirm = useRef(onConfirm);

  // Keep the latest handler without restarting a hold on the same request.
  useLayoutEffect(() => {
    confirm.current = onConfirm;
  }, [onConfirm]);

  useLayoutEffect(() => () => clearTimeout(hintTimer.current), []);

  useLayoutEffect(
    () => () => {
      endTouch.current?.();
      endTouch.current = undefined;
    },
    []
  );

  useLayoutEffect(() => {
    return () => {
      clearTimeout(timer.current);
      timer.current = undefined;
      pressing.current = false;
      cancelAnimation(progress);
      progress.set(0);
    };
  }, [disabled, holdKey, progress]);

  const start = () => {
    if (disabled || pressing.current) return;
    touchPending.current = true;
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

  const pressOut = () => {
    release();
    // A touch can dispatch press immediately after press-out. A canceled
    // touch sends no press, so let the next keyboard click through.
    queueMicrotask(() => {
      if (!pressing.current) touchPending.current = false;
    });
  };

  const press = (event: GestureResponderEvent) => {
    if (touchPending.current || event?.nativeEvent?.touches) {
      touchPending.current = false;
      return release();
    }
    return activate();
  };

  // Follows the fingers themselves: press-out also fires when a finger slides
  // off the button while it is still down. Only the ones that went down on the
  // button count: iOS never tells it about the end of another one.
  const touchStart = ({ nativeEvent }: GestureResponderEvent) => {
    nativeEvent.changedTouches?.forEach(({ identifier }) =>
      fingers.current.add(identifier)
    );
    // The new one first, so that a wait does not end between the two.
    const end = beginHold();
    endTouch.current?.();
    endTouch.current = end;
  };

  const touchEnd = ({ nativeEvent }: GestureResponderEvent) => {
    const { touches, changedTouches } = nativeEvent;
    changedTouches?.forEach(({ identifier }) =>
      fingers.current.delete(identifier)
    );
    if (!changedTouches || !touches?.length) fingers.current.clear();
    if (fingers.current.size > 0) return;
    endTouch.current?.();
    endTouch.current = undefined;
  };

  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ ...accessibilityState, disabled }}
      accessibilityHint="Press and hold to approve"
      accessibilityActions={[{ name: 'activate' }]}
      onAccessibilityTap={activate}
      onAccessibilityAction={({ nativeEvent }) => {
        if (nativeEvent.actionName === 'activate') return activate();
      }}
      disabled={disabled}
      // The end of a touch is lost with the view it began on, and a label may
      // be replaced during a hold: the button takes the touches itself.
      pointerEvents={web ? undefined : 'box-only'}
      onTouchStart={web ? undefined : touchStart}
      onTouchEnd={web ? undefined : touchEnd}
      onTouchCancel={web ? undefined : touchEnd}
      onPressIn={web ? undefined : start}
      onPressOut={web ? undefined : pressOut}
      onPress={web ? activate : press}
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
    </Pressable>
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
