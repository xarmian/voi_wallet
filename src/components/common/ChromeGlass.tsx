import React from 'react';
import type { ViewProps } from 'react-native';
import { useTheme } from '@/contexts/ThemeContext';
import { NativeGlassView, useNativeGlass } from '@/platform/nativeGlass';
import { GlassSurface } from './GlassSurface';

interface ChromeGlassProps extends ViewProps {
  level: 1 | 2 | 3;
  bottomBorderOnly?: boolean;
}

export function ChromeGlass({
  level,
  bottomBorderOnly,
  style,
  ...props
}: ChromeGlassProps) {
  const { theme } = useTheme();
  const material = theme.glassLevels[level];
  const surfaceStyle = [
    style,
    bottomBorderOnly && {
      borderBottomColor: material.border,
      borderBottomWidth: 1,
    },
  ];

  if (useNativeGlass()) {
    return (
      <NativeGlassView
        {...props}
        style={surfaceStyle}
        colorScheme={theme.mode}
        glassEffectStyle="regular"
        tintColor={material.specular}
      />
    );
  }

  return (
    <GlassSurface
      {...props}
      style={surfaceStyle}
      level={level}
      blur={false}
      edgeColor={bottomBorderOnly ? 'transparent' : undefined}
      highlight={!bottomBorderOnly}
    />
  );
}
