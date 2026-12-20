import React, { forwardRef, useState } from 'react';
import { KeyboardAwareScrollView as KeyboardAwareScrollViewLib } from 'react-native-keyboard-aware-scroll-view';
import { useThemeColors } from '@/hooks/useThemedStyles';
import { TabBarKeyboardSpacer } from '@/components/navigation/TabBarInsets';
import {
  KeyboardAvoidingView,
  Platform,
  StyleSheet,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';

// Widen the wrapper's props to the underlying component's full prop surface so
// callers can pass ScrollView props (onScroll, scrollEventThrottle,
// refreshControl, etc.) and a ref in addition to the keyboard-aware options.
type KeyboardAwareScrollViewProps = React.ComponentProps<
  typeof KeyboardAwareScrollViewLib
> & {
  /** The scroll view is a direct child of a full-screen tab's safe area. */
  inTabScreen?: boolean;
  /** Pinned above the tab bar in tabs and appended to the scroll elsewhere. */
  footer?: React.ReactNode;
  footerStyle?: StyleProp<ViewStyle>;
  footerTestID?: string;
};

const KeyboardAwareScrollView = forwardRef<
  KeyboardAwareScrollViewLib,
  KeyboardAwareScrollViewProps
>(function KeyboardAwareScrollView(
  {
    children,
    style,
    contentContainerStyle,
    extraScrollHeight = 20,
    extraHeight,
    keyboardShouldPersistTaps = 'handled',
    showsVerticalScrollIndicator = false,
    enableOnAndroid = true,
    inTabScreen = false,
    footer,
    footerStyle,
    footerTestID,
    scrollEnabled = true,
    enableAutomaticScroll = true,
    ...props
  },
  ref
) {
  useThemeColors();
  const pinned = inTabScreen && footer != null;
  const [footerHeight, setFooterHeight] = useState(0);
  const baseExtra =
    typeof extraHeight === 'number'
      ? extraHeight
      : Platform.OS === 'android'
        ? 30
        : 20;

  // The library subtracts the overlap it assumes Android has already scrolled
  // away. In edge-to-edge tabs, shrink the viewport by the full overlap instead.
  const avoidKeyboard =
    inTabScreen && Platform.OS === 'android' && enableOnAndroid;
  const scrollView = (
    <KeyboardAwareScrollViewLib
      ref={ref}
      style={style}
      contentContainerStyle={contentContainerStyle}
      extraScrollHeight={extraScrollHeight}
      keyboardShouldPersistTaps={keyboardShouldPersistTaps}
      showsVerticalScrollIndicator={showsVerticalScrollIndicator}
      enableOnAndroid={enableOnAndroid && !avoidKeyboard}
      scrollEnabled={scrollEnabled}
      // Additional props for better behavior
      enableAutomaticScroll={enableAutomaticScroll}
      keyboardOpeningTime={Platform.OS === 'android' ? 500 : 250}
      extraHeight={pinned ? baseExtra + footerHeight : baseExtra}
      // The pinned frame already handles the keyboard. Omit the prop entirely
      // elsewhere so the library can still supply its own keyboard inset.
      {...(pinned && {
        contentInset: Platform.OS === 'ios' ? { bottom: 0 } : undefined,
      })}
      {...props}
    >
      {!pinned && footer != null ? (
        <>
          {children}
          {footer}
        </>
      ) : (
        children
      )}
    </KeyboardAwareScrollViewLib>
  );
  if (!pinned && !avoidKeyboard) return scrollView;
  return (
    <KeyboardAvoidingView
      style={styles.fill}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
    >
      {scrollView}
      {pinned && (
        <View
          testID={footerTestID}
          style={footerStyle}
          onLayout={({ nativeEvent }) => {
            const height = Math.round(nativeEvent.layout.height);
            if (height !== footerHeight) setFooterHeight(height);
          }}
        >
          {footer}
        </View>
      )}
      {pinned && <TabBarKeyboardSpacer />}
    </KeyboardAvoidingView>
  );
});

const styles = StyleSheet.create({ fill: { flex: 1 } });

export default KeyboardAwareScrollView;
