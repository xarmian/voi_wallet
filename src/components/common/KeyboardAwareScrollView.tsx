import React, {
  forwardRef,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import { KeyboardAwareScrollView as KeyboardAwareScrollViewLib } from 'react-native-keyboard-aware-scroll-view';
import { useThemeColors } from '@/hooks/useThemedStyles';
import { TabBarKeyboardSpacer } from '@/components/navigation/TabBarInsets';
import {
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  StyleSheet,
  TextInput,
  View,
  type HostInstance,
  type LayoutRectangle,
  type NativeScrollEvent,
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
  /** For a parent that does not start at the top of the screen. */
  keyboardVerticalOffset?: number;
  /** Pinned above the tab bar in tabs and appended to the scroll elsewhere. */
  footer?: React.ReactNode;
  footerStyle?: StyleProp<ViewStyle>;
  footerTestID?: string;
  /**
   * iOS only. A view below the fields, such as the submit button, to keep above
   * the keyboard together with the focused field. The field wins when both do
   * not fit.
   */
  keepVisibleRef?: React.RefObject<HostInstance | null>;
};

type ContentOffset = NativeScrollEvent['contentOffset'];

export function getFocusedInputScrollPosition(
  parent: LayoutRectangle,
  child: LayoutRectangle,
  offset: ContentOffset,
  keyboardTop: number,
  margin: number,
  /** The distance below the field to show with it, when both fit. */
  extent = 0
) {
  // A pinned footer already limits the bottom of the scroll view.
  const visibleBottom =
    Math.min(parent.y + parent.height, keyboardTop) - margin;
  const overflow = child.y + child.height - visibleBottom;
  // Showing the extent never moves the top of the field out of view.
  const withExtent = Math.min(overflow + extent, child.y - parent.y - margin);
  const distance = Math.max(0, overflow, withExtent);
  return {
    x: 0,
    y: Math.max(0, offset.y + distance),
    animated: distance > 0,
  };
}

function measureBottom(view: HostInstance) {
  return new Promise<number>((resolve) => {
    view.measureInWindow((_x, y, _width, height) => resolve(y + height));
  });
}

// Measured together, the difference does not depend on the scroll offset. A
// view that cannot be measured reports zeros, which gives no extent.
async function measureExtent(input: HostInstance, view: HostInstance) {
  const [inputBottom, viewBottom] = await Promise.all([
    measureBottom(input),
    measureBottom(view),
  ]);
  return Math.max(0, viewBottom - inputBottom);
}

// The library exposes scrollIntoView but omits it from its TypeScript types.
type ScrollViewInstance = KeyboardAwareScrollViewLib & {
  scrollIntoView(
    input: HostInstance,
    options: {
      getScrollPosition: (
        parent: LayoutRectangle,
        child: LayoutRectangle,
        offset: ContentOffset
      ) => ReturnType<typeof getFocusedInputScrollPosition>;
    }
  ): Promise<void>;
};

function useKeyboardHeight(enabled: boolean) {
  const [height, setHeight] = useState<number | null>(null);
  useEffect(() => {
    if (!enabled) return;
    const show = Keyboard.addListener(
      'keyboardWillShow',
      ({ endCoordinates }) => {
        setHeight(endCoordinates.height);
      }
    );
    const hide = Keyboard.addListener('keyboardWillHide', () =>
      setHeight(null)
    );
    return () => {
      show.remove();
      hide.remove();
      setHeight(null);
    };
  }, [enabled]);
  return enabled ? height : null;
}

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
    keyboardVerticalOffset,
    footer,
    footerStyle,
    footerTestID,
    keepVisibleRef,
    scrollEnabled = true,
    enableAutomaticScroll = true,
    onFocus,
    onBlur,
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

  const iosAutoScroll = Platform.OS === 'ios' && enableAutomaticScroll;
  const keyboardHeight = useKeyboardHeight(iosAutoScroll && !pinned);
  const scrollRef = useRef<ScrollViewInstance | null>(null);
  const setScrollRef = useCallback(
    (instance: KeyboardAwareScrollViewLib | null) => {
      scrollRef.current = instance as ScrollViewInstance | null;
      if (typeof ref === 'function') return ref(instance);
      if (ref) ref.current = instance;
    },
    [ref]
  );

  // On iOS, focus can arrive on either side of keyboardDidShow. Whichever
  // arrives second can measure the input against the settled viewport.
  const focusedInput = useRef<HostInstance | null>(null);
  const keyboardTop = useRef<number | null>(null);
  const margin = baseExtra + extraScrollHeight;
  const scrollToInput = useCallback(() => {
    const input = focusedInput.current;
    if (!input) return;
    const currentTop = () =>
      // A field can lose focus or unmount without its blur reaching this view.
      TextInput.State.currentlyFocusedInput() === input
        ? keyboardTop.current
        : null;
    const scroll = (extent?: number) => {
      const top = currentTop();
      if (top == null) return;
      void scrollRef.current?.scrollIntoView(input, {
        getScrollPosition: (parent, child, offset) =>
          getFocusedInputScrollPosition(
            parent,
            child,
            offset,
            top,
            margin,
            extent
          ),
      });
    };
    const view = keepVisibleRef?.current;
    if (!view) scroll();
    else if (currentTop() != null) void measureExtent(input, view).then(scroll);
  }, [margin, keepVisibleRef]);

  useEffect(() => {
    if (!iosAutoScroll) {
      focusedInput.current = null;
      keyboardTop.current = null;
      return;
    }
    const show = Keyboard.addListener(
      'keyboardDidShow',
      ({ endCoordinates }) => {
        keyboardTop.current = endCoordinates.screenY;
        scrollToInput();
      }
    );
    const hide = Keyboard.addListener('keyboardDidHide', () => {
      keyboardTop.current = null;
    });
    return () => {
      show.remove();
      hide.remove();
    };
  }, [iosAutoScroll, scrollToInput]);

  // A footer that grows while typing, for example with a message, takes its
  // space from the scroll view and can cover the field.
  useEffect(() => {
    scrollToInput();
  }, [footerHeight, scrollToInput]);

  const handleFocus: KeyboardAwareScrollViewProps['onFocus'] = (event) => {
    const input = TextInput.State.currentlyFocusedInput();
    if (input) {
      focusedInput.current = input;
      scrollToInput();
    }
    onFocus?.(event);
  };
  const handleBlur: KeyboardAwareScrollViewProps['onBlur'] = (event) => {
    if (TextInput.State.currentlyFocusedInput() !== focusedInput.current) {
      focusedInput.current = null;
    }
    onBlur?.(event);
  };

  // The library subtracts the overlap it assumes Android has already scrolled
  // away. In edge-to-edge tabs, shrink the viewport by the full overlap instead.
  const avoidKeyboard =
    inTabScreen && Platform.OS === 'android' && enableOnAndroid;
  const scrollView = (
    <KeyboardAwareScrollViewLib
      ref={iosAutoScroll ? setScrollRef : ref}
      onFocus={iosAutoScroll ? handleFocus : onFocus}
      onBlur={iosAutoScroll ? handleBlur : onBlur}
      style={style}
      contentContainerStyle={contentContainerStyle}
      extraScrollHeight={extraScrollHeight}
      keyboardShouldPersistTaps={keyboardShouldPersistTaps}
      showsVerticalScrollIndicator={showsVerticalScrollIndicator}
      enableOnAndroid={enableOnAndroid && !avoidKeyboard}
      scrollEnabled={scrollEnabled}
      enableAutomaticScroll={
        Platform.OS === 'ios' ? false : enableAutomaticScroll
      }
      keyboardOpeningTime={Platform.OS === 'android' ? 500 : 250}
      extraHeight={pinned ? baseExtra + footerHeight : baseExtra}
      {...(keyboardHeight != null && {
        contentInset: { bottom: keyboardHeight + extraScrollHeight },
      })}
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
      // Not height, which counts from the height at the first layout: in a window
      // that has grown since, the view flips between two heights.
      behavior="padding"
      keyboardVerticalOffset={keyboardVerticalOffset}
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
