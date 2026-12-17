import React from 'react';
import {
  Pressable,
  StyleSheet,
  type ViewProps,
  type ViewStyle,
} from 'react-native';
import type { Theme } from '@/constants/themes';
import { useTheme } from '@/contexts/ThemeContext';
import { GlassSurface } from './GlassSurface';

interface GlassBannerProps extends ViewProps {
  onPress?: () => void;
  flush?: boolean;
  noBlur?: boolean;
}

// Only a banner with a single primary action groups its children.
export function GlassBanner({
  onPress,
  flush,
  noBlur,
  style,
  children,
  ...props
}: GlassBannerProps) {
  const { theme } = useTheme();
  const surface = (
    <GlassSurface
      {...(!onPress && props)}
      level={2}
      noBlur={noBlur}
      style={[
        {
          borderRadius: theme.borderRadius.xl,
          padding: flush ? 0 : theme.spacing.md,
        },
        style,
      ]}
    >
      {children}
    </GlassSurface>
  );
  return onPress ? (
    <Pressable
      accessible
      accessibilityRole="button"
      {...props}
      onPress={onPress}
      style={({ pressed }) => pressed && styles.pressed}
    >
      {surface}
    </Pressable>
  ) : (
    surface
  );
}

export function bannerTile(theme: Theme, color: string): ViewStyle {
  return {
    width: 36,
    height: 36,
    borderRadius: theme.borderRadius.md,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: theme.spacing.sm + theme.spacing.xs,
    backgroundColor: `${color}20`,
  };
}

export const bannerControl: ViewStyle = {
  minWidth: 44,
  minHeight: 44,
  justifyContent: 'center',
  alignItems: 'center',
};

const styles = StyleSheet.create({ pressed: { opacity: 0.8 } });
