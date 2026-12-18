import React, {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import {
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  StyleSheet,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { tabBarHeight } from './tabBarGeometry';

// A screen may also be opened outside the tabs, for example during onboarding.
const Inset = createContext<number | undefined>(undefined);

export function TabBarInsets({
  bottom,
  children,
}: React.PropsWithChildren<{ bottom: number }>) {
  const [typing, setTyping] = useState(() => Keyboard.isVisible());
  useEffect(() => {
    // Match KeyboardAvoidingView so the spacer disappears as the form moves.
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
  return (
    <Inset.Provider value={typing ? 0 : tabBarHeight(bottom)}>
      {children}
    </Inset.Provider>
  );
}

export function useTabBarInset() {
  return useContext(Inset) ?? 0;
}

export function TabBarKeyboardSpacer() {
  const height = useTabBarInset();
  return <View testID="tab-keyboard-spacer" style={{ height }} />;
}

// Keep the safe area and any bar spacer inside the full-screen frame so the
// keyboard overlap is measured from the bottom edge, even on edge-to-edge Android.
export function TabBarForm({
  children,
  edges = ['top'],
}: React.PropsWithChildren<{
  edges?: React.ComponentProps<typeof SafeAreaView>['edges'];
}>) {
  const inTabs = useContext(Inset) !== undefined;
  const form = (
    <SafeAreaView style={styles.fill} edges={edges}>
      {children}
    </SafeAreaView>
  );
  return inTabs ? (
    <KeyboardAvoidingView
      style={styles.fill}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
    >
      {form}
    </KeyboardAvoidingView>
  ) : (
    form
  );
}

const styles = StyleSheet.create({ fill: { flex: 1 } });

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
