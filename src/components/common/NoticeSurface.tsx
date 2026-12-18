import React from 'react';
import type { ViewProps } from 'react-native';
import { wallpaper } from '@/constants/themes';
import { useTheme } from '@/contexts/ThemeContext';
import { GlassSurface } from './GlassSurface';

interface NoticeSurfaceProps extends ViewProps {
  tone: 'warning' | 'error' | 'success' | 'danger';
}

export function NoticeSurface({ tone, style, ...props }: NoticeSurfaceProps) {
  const { theme } = useTheme();
  const { colors } = theme;
  const color = tone === 'danger' ? 'error' : tone;
  // Preserve the stronger dark red tint for dangerous operations.
  const fill =
    tone === 'danger' && theme.mode === 'dark'
      ? colors.error + '27'
      : colors[`${color}Light`];

  return (
    <GlassSurface
      {...props}
      level={2}
      noBlur
      fill={fill}
      edgeColor={wallpaper.clear}
      highlight={false}
      style={[
        style,
        {
          // Keep contrast independent of the wallpaper behind the tint.
          backgroundColor: colors.surface,
          borderColor: colors[color],
          borderWidth: 2,
        },
      ]}
    />
  );
}
