import React, {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import {
  Keyboard,
  Platform,
  StyleSheet,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import Animated, {
  useAnimatedKeyboard,
  useAnimatedStyle,
} from 'react-native-reanimated';
import { tabBarHeight } from './tabBarGeometry';

// A screen may also be opened outside the tabs, for example during onboarding.
const Inset = createContext<number | undefined>(undefined);
const BarHeight = createContext(0);

export function TabBarInsets({
  bottom,
  children,
}: React.PropsWithChildren<{ bottom: number }>) {
  const [typing, setTyping] = useState(() => Keyboard.isVisible?.() ?? false);
  useEffect(() => {
    const ios = Platform.OS === 'ios';
    const show = Keyboard.addListener(
      ios ? 'keyboardWillShow' : 'keyboardDidShow',
      () => setTyping(true)
    );
    const hide = Keyboard.addListener(
      ios ? 'keyboardWillHide' : 'keyboardDidHide',
      () => setTyping(false)
    );
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  const height = tabBarHeight(bottom);
  return (
    <BarHeight.Provider value={height}>
      <Inset.Provider value={typing ? 0 : height}>{children}</Inset.Provider>
    </BarHeight.Provider>
  );
}

export function useTabBarInset() {
  return useContext(Inset) ?? 0;
}

// Fixed controls follow one moving edge. The keyboard covers the bar as it
// rises, so a late visibility event must never add or remove a second gap.
export function TabBarKeyboardSpacer() {
  const height = useContext(BarHeight);
  return height ? <KeyboardSpacer barHeight={height} /> : null;
}

function KeyboardSpacer({ barHeight }: { barHeight: number }) {
  const { height } = useAnimatedKeyboard();
  const style = useAnimatedStyle(() => ({
    height: Math.max(barHeight, height.value),
  }));
  return <Animated.View testID="tab-keyboard-spacer" style={style} />;
}

/** Extend scroll content under the pill, or lift a fixed control clear of it. */
export function useTabBarLayout() {
  const inset = useContext(Inset);
  return useMemo(
    () => ({
      inTabs: inset !== undefined,
      inset: inset ?? 0,
      aboveBar: inset ? { marginBottom: inset } : undefined,
      // Where the screen normally owns both safe edges, the bar covers the bottom.
      safeEdges:
        inset === undefined ? (['top', 'bottom'] as const) : (['top'] as const),
      content(style?: StyleProp<ViewStyle>): StyleProp<ViewStyle> {
        if (!inset) return style;
        const flat = StyleSheet.flatten(style);
        const padding =
          flat?.paddingBottom ?? flat?.paddingVertical ?? flat?.padding;
        return [
          style,
          {
            paddingBottom: inset + (typeof padding === 'number' ? padding : 0),
          },
        ];
      },
    }),
    [inset]
  );
}
