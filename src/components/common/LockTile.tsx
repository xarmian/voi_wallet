import React from 'react';
import { useTheme } from '@/contexts/ThemeContext';
import { GlassSurface } from './GlassSurface';
import { Ionicons } from './Ionicons';

export function LockTile() {
  const { theme } = useTheme();
  return (
    <GlassSurface
      level={2}
      style={{
        alignSelf: 'center',
        alignItems: 'center',
        justifyContent: 'center',
        width: 68,
        height: 68,
        borderRadius: theme.borderRadius.xl,
      }}
    >
      <Ionicons
        name="lock-closed-outline"
        size={32}
        color={theme.colors.primaryDark}
      />
    </GlassSurface>
  );
}
