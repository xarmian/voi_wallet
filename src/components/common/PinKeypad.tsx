import React from 'react';
import { StyleSheet } from 'react-native';
import { useTheme } from '@/contexts/ThemeContext';
import type { Theme } from '@/constants/themes';
import { GlassSurface } from './GlassSurface';

export function PinKeypad({ children }: React.PropsWithChildren) {
  const { theme } = useTheme();
  return (
    <GlassSurface
      level={1}
      noBlur
      testID="pin-keypad"
      style={[styles.panel, { borderRadius: theme.borderRadius.xl }]}
    >
      {children}
    </GlassSurface>
  );
}

const styles = StyleSheet.create({
  panel: {
    width: '100%',
    maxWidth: 400,
    alignSelf: 'center',
    paddingVertical: 5,
    paddingHorizontal: 8,
  },
});

export const pinStyles = (theme: Theme) =>
  StyleSheet.create({
    pinDot: {
      width: 16,
      height: 16,
      borderRadius: 8,
      borderWidth: 1.5,
      borderColor: theme.colors.textMuted,
    },
    pinDotFilled: {
      borderColor: theme.colors.primaryDark,
      backgroundColor: theme.colors.primaryDark,
    },
    keypadRow: { flexDirection: 'row' },
    keypadButton: {
      flex: 1,
      minWidth: 44,
      minHeight: 54,
      justifyContent: 'center',
      alignItems: 'center',
      borderRadius: theme.borderRadius.lg,
    },
    keypadButtonText: {
      ...theme.typography.heading1,
      fontWeight: '500',
      fontVariant: ['tabular-nums'],
      color: theme.colors.text,
    },
  });
