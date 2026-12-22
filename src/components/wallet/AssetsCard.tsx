import React, { useState } from 'react';
import {
  StyleSheet,
  type LayoutChangeEvent,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import Animated from 'react-native-reanimated';
import { createStore, useStore, type StoreApi } from 'zustand';
import { GlassSurface } from '@/components/common/GlassSurface';
import type { Theme } from '@/constants/themes';
import { useThemedStyles } from '@/hooks/useThemedStyles';

type ContentHeight = StoreApi<number | undefined>;

/**
 * The height of the list's content. It changes as rows are measured during a
 * scroll, so it is kept out of the screen's state: only the card reads it.
 */
export function useContentHeight(): ContentHeight {
  const [height] = useState(() =>
    createStore<number | undefined>(() => undefined)
  );
  return height;
}

interface AssetsCardProps {
  contentHeight: ContentHeight;
  /** The list's own content style: its vertical padding is outside the card. */
  contentStyle: StyleProp<ViewStyle>;
  style: React.ComponentProps<typeof Animated.View>['style'];
  children: React.ReactNode;
}

/**
 * The top of the assets card, last in the list's header, and the background of
 * the whole card. The background reaches down behind the rows and the footer:
 * the header is drawn before them and stays mounted. A background per row would
 * show seams and mount a blur view for each.
 */
export function AssetsCard({
  contentHeight,
  contentStyle,
  style,
  children,
}: AssetsCardProps) {
  const styles = useThemedStyles(createStyles);
  const content = useStore(contentHeight);
  const [top, setTop] = useState<number>();
  const padding = StyleSheet.flatten(contentStyle) ?? {};
  const outside =
    Number(padding.paddingTop ?? 0) +
    Number(padding.paddingBottom ?? 0) +
    Number(styles.bottom.marginBottom);
  const measured = content !== undefined && top !== undefined;
  return (
    <Animated.View
      style={[styles.top, style]}
      onLayout={(event: LayoutChangeEvent) =>
        setTop(event.nativeEvent.layout.y)
      }
    >
      <GlassSurface
        level={2}
        style={[
          styles.background,
          measured
            ? { height: Math.max(0, content - top - outside) }
            : styles.behindTop,
        ]}
        pointerEvents="none"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        testID="home-assets-card"
      />
      {children}
    </Animated.View>
  );
}

/** What follows the last row, down to the bottom edge of the card. */
export function AssetsCardBottom({
  style,
  children,
}: Pick<AssetsCardProps, 'style' | 'children'>) {
  const styles = useThemedStyles(createStyles);
  return (
    <Animated.View style={[styles.bottom, style]}>{children}</Animated.View>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    top: { paddingTop: theme.spacing.xs },
    background: {
      position: 'absolute',
      top: 0,
      left: 0,
      right: 0,
      borderRadius: theme.borderRadius.xl,
    },
    behindTop: { bottom: 0 },
    bottom: {
      paddingBottom: theme.spacing.xs,
      marginBottom: theme.spacing.md,
    },
  });
