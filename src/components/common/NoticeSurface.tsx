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

  return (
    <GlassSurface
      {...props}
      level={2}
      noBlur
      fill={colors[`${tone}Light`]}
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
