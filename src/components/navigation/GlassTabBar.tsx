import React, { useLayoutEffect, useState } from 'react';
import {
  Pressable,
  StyleSheet,
  Text,
  View,
  type LayoutChangeEvent,
} from 'react-native';
import type {
  BottomTabBarProps,
  BottomTabNavigationOptions,
} from '@react-navigation/bottom-tabs';
import { CommonActions } from '@react-navigation/native';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';
import { columnStyle } from '@/constants/layout';
import { ChromeGlass } from '@/components/common/ChromeGlass';
import { useTheme } from '@/contexts/ThemeContext';
import { useMotion } from '@/hooks/useMotion';
import { usePressFeedback } from '@/hooks/usePressFeedback';
import { FAB_SIZE } from './fabGeometry';
import {
  PILL_PADDING,
  TAB_BAR_CONTENT_HEIGHT,
  TAB_LABEL_MAX_FONT_SIZE_MULTIPLIER,
  tabBarBottomSpacing,
} from './tabBarGeometry';

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);
const radius = TAB_BAR_CONTENT_HEIGHT / 2 + PILL_PADDING;
type Slot = { x: number; width: number };

/** Spring to the new slot, or jump straight there when motion is reduced. */
export function highlightMove(
  value: number,
  spring: ReturnType<typeof useMotion>['spring']
) {
  return spring ? withSpring(value, spring) : value;
}

function Highlight({ slot }: { slot?: Slot }) {
  const { theme } = useTheme();
  const { spring } = useMotion();
  const x = useSharedValue(slot?.x ?? 0);
  const width = useSharedValue(slot?.width ?? 0);
  useLayoutEffect(() => {
    if (!slot) return;
    x.value = highlightMove(slot.x, spring);
    width.value = highlightMove(slot.width, spring);
  }, [slot, x, width, spring]);
  const position = useAnimatedStyle(() => ({
    transform: [{ translateX: x.value }],
    width: width.value,
  }));
  return (
    <Animated.View
      testID="tab-highlight"
      pointerEvents="none"
      style={[
        styles.highlight,
        {
          backgroundColor: theme.colors.primaryLight,
          borderColor: theme.glassLevels[3].border,
        },
        slot ? position : { right: 0 },
      ]}
    />
  );
}

interface TabProps {
  route: BottomTabBarProps['state']['routes'][number];
  navigation: BottomTabBarProps['navigation'];
  navigatorKey: string;
  options: BottomTabNavigationOptions;
  focused: boolean;
  showHighlight: boolean;
  flex: number;
  onLayout: (event: LayoutChangeEvent) => void;
}

function Tab({
  route,
  navigation,
  navigatorKey,
  options,
  focused,
  showHighlight,
  flex,
  onLayout,
}: TabProps) {
  const { theme } = useTheme();
  const { animatedStyle, onPressIn, onPressOut } = usePressFeedback();
  const color = focused
    ? theme.colors.tabIconActive
    : theme.colors.tabIconInactive;
  const title = options.title ?? route.name;
  const label = options.tabBarLabel ?? title;
  const behavior = options.tabBarRepeatedPressBehavior;
  return (
    <AnimatedPressable
      onLayout={onLayout}
      style={[styles.item, { flex }, animatedStyle]}
      accessibilityRole="tab"
      accessibilityState={{ selected: focused }}
      accessibilityLabel={
        options.tabBarAccessibilityLabel ??
        (typeof label === 'string' ? label : title)
      }
      testID={options.tabBarButtonTestID}
      onPressIn={onPressIn}
      onPressOut={onPressOut}
      onPress={(event) => {
        event?.preventDefault?.();
        const press = navigation.emit({
          type: 'tabPress',
          target: route.key,
          canPreventDefault: true,
          data: {
            behavior: {
              scrollToTop: focused && behavior?.scrollToTop !== false,
              popToTop: focused && behavior?.popToTop !== false,
            },
          },
        });
        if (!focused && !press.defaultPrevented) {
          navigation.dispatch({
            ...CommonActions.navigate(route.name, route.params),
            target: navigatorKey,
          });
        }
      }}
      onLongPress={() =>
        navigation.emit({ type: 'tabLongPress', target: route.key })
      }
    >
      {showHighlight && <Highlight />}
      {options.tabBarIcon?.({ focused, color, size: 24 })}
      {typeof label === 'function' ? (
        label({ focused, color, position: 'below-icon', children: title })
      ) : (
        <Text
          numberOfLines={1}
          adjustsFontSizeToFit
          maxFontSizeMultiplier={TAB_LABEL_MAX_FONT_SIZE_MULTIPLIER}
          style={{ color, fontSize: 11, fontWeight: focused ? '700' : '500' }}
        >
          {label}
        </Text>
      )}
    </AnimatedPressable>
  );
}

export function GlassTabBar({
  state,
  descriptors,
  navigation,
  insets,
}: BottomTabBarProps) {
  const { theme } = useTheme();
  const [slots, setSlots] = useState<Record<string, Slot>>({});
  const focused = state.routes[state.index];
  const center = state.routes.findIndex((route) => route.name === 'Discover');
  const slot = slots[focused.key];
  return (
    <View
      testID="glass-tab-bar"
      pointerEvents="box-none"
      style={{
        position: 'absolute',
        bottom: 0,
        left: 0,
        right: 0,
        backgroundColor: 'transparent',
        paddingHorizontal: 14,
        paddingBottom: tabBarBottomSpacing(insets.bottom),
      }}
    >
      <View style={[styles.float, theme.shadows.lg]}>
        <ChromeGlass level={3} style={styles.pill}>
          <View style={styles.row}>
            {slot && <Highlight slot={slot} />}
            {state.routes.map((route, index) => {
              if (index === center) {
                return (
                  <View
                    key={route.key}
                    testID="discover-spacer"
                    style={{ width: FAB_SIZE }}
                  />
                );
              }
              // Give each side equal space even when only one optional tab is available.
              const count =
                index < center ? center : state.routes.length - center - 1;
              return (
                <Tab
                  key={route.key}
                  route={route}
                  navigatorKey={state.key}
                  options={descriptors[route.key].options}
                  navigation={navigation}
                  focused={index === state.index}
                  showHighlight={!slot && index === state.index}
                  flex={1 / count}
                  onLayout={({
                    nativeEvent: {
                      layout: { x, width },
                    },
                  }) => {
                    setSlots((previous) =>
                      previous[route.key]?.x === x &&
                      previous[route.key]?.width === width
                        ? previous
                        : { ...previous, [route.key]: { x, width } }
                    );
                  }}
                />
              );
            })}
          </View>
        </ChromeGlass>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  float: { ...columnStyle, borderRadius: radius },
  pill: {
    borderRadius: radius,
    paddingVertical: PILL_PADDING,
    paddingHorizontal: 5,
    overflow: 'hidden',
  },
  row: { height: TAB_BAR_CONTENT_HEIGHT, flexDirection: 'row' },
  item: { justifyContent: 'center', alignItems: 'center', gap: 3 },
  highlight: {
    position: 'absolute',
    top: 1,
    bottom: 1,
    left: 0,
    borderRadius: TAB_BAR_CONTENT_HEIGHT / 2,
    borderWidth: 1,
  },
});
