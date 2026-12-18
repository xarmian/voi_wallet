import React from 'react';
import { StyleSheet } from 'react-native';
import { useTheme } from '@/contexts/ThemeContext';
import { GlassSurface } from './GlassSurface';
import { Ionicons } from './Ionicons';

const padding = 8;
const gap = 4;
const chevron = 14;
export const selectorChromeWidth = 2 * padding + gap + chevron;

export function HeaderSelector({ children }: React.PropsWithChildren) {
  const { theme } = useTheme();
  return (
    <GlassSurface
      level={1}
      style={[styles.pill, { borderRadius: theme.borderRadius.pill }]}
    >
      {children}
      <Ionicons
        name="chevron-down"
        size={chevron}
        color={theme.colors.textSecondary}
      />
    </GlassSurface>
  );
}

const styles = StyleSheet.create({
  pill: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: padding,
    gap,
  },
});
