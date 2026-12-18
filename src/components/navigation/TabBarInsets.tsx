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
  // Android resizes the whole window, carrying the tab bar and FAB with it.
  const [typing, setTyping] = useState(
    () => Platform.OS === 'ios' && Keyboard.isVisible()
  );
  useEffect(() => {
    if (Platform.OS !== 'ios') return;
    const show = Keyboard.addListener('keyboardWillShow', () =>
      setTyping(true)
    );
    const hide = Keyboard.addListener('keyboardWillHide', () =>
      setTyping(false)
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

// Forms with fixed footers need local keyboard avoidance when iOS hides the bar.
export function TabBarForm({ children }: React.PropsWithChildren) {
  const inTabs = useContext(Inset) !== undefined;
  const form = (
    <SafeAreaView style={styles.fill} edges={['top']}>
      {children}
    </SafeAreaView>
  );
  return Platform.OS === 'ios' && inTabs ? (
    <KeyboardAvoidingView style={styles.fill} behavior="padding">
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
