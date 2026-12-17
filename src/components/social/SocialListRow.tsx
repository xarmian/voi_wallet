import React from 'react';
import { StyleSheet, type ViewProps } from 'react-native';
import { GlassButton } from '@/components/common/GlassButton';
import { GlassSurface } from '@/components/common/GlassSurface';
import { useTheme } from '@/contexts/ThemeContext';

export type RowPosition = { first?: boolean; last?: boolean };

export function SocialListRow({
  first = true,
  last = true,
  style,
  ...props
}: ViewProps & RowPosition) {
  const { theme } = useTheme();
  const radius = theme.borderRadius.xl;
  const edge = theme.glassLevels[2].border;
  return (
    <GlassSurface
      {...props}
      level={2}
      noBlur
      highlight={first}
      edgeColor="transparent"
      style={[
        {
          borderTopLeftRadius: first ? radius : 0,
          borderTopRightRadius: first ? radius : 0,
          borderBottomLeftRadius: last ? radius : 0,
          borderBottomRightRadius: last ? radius : 0,
          borderColor: edge,
          borderLeftWidth: 1,
          borderRightWidth: 1,
          borderTopWidth: first ? 1 : StyleSheet.hairlineWidth,
          borderBottomWidth: last ? 1 : 0,
        },
        style,
      ]}
    />
  );
}

// The shared secondary button mounts native blur on iOS. Match its fill on
// the same pressable without mounting a blur view in a list.
export function SocialRowButton({
  variant,
  style,
  labelStyle,
  ...props
}: React.ComponentProps<typeof GlassButton>) {
  const { theme } = useTheme();
  const secondary = variant === 'secondary';
  return (
    <GlassButton
      {...props}
      variant={secondary ? 'ghost' : variant}
      style={[
        secondary && {
          backgroundColor: theme.glassLevels[1].fill,
          borderWidth: 1,
          borderColor: theme.colors.border,
        },
        style,
      ]}
      labelStyle={[secondary && { color: theme.colors.text }, labelStyle]}
    />
  );
}
