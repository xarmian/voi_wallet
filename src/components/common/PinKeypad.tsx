import React from 'react';
import { StyleSheet, useWindowDimensions } from 'react-native';
import { useTheme } from '@/contexts/ThemeContext';
import type { Theme } from '@/constants/themes';
import { GlassSurface } from './GlassSurface';

export function PinKeypad({ children }: React.PropsWithChildren) {
  const { theme } = useTheme();
  const { height } = useWindowDimensions();
  // Grow from a compact four-row panel at 640 dp to full size at 840 dp.
  const progress = Math.max(0, Math.min(1, (height - 640) / 200));
  const side = 55 + Math.floor(progress * (79 - 55));
  return (
    <GlassSurface
      level={1}
      noBlur
      testID="pin-keypad"
      style={[
        styles.panel,
        { maxWidth: 3 * side + 4 * gap, borderRadius: theme.borderRadius.xl },
      ]}
    >
      {children}
    </GlassSurface>
  );
}

const gap = 10;
const styles = StyleSheet.create({
  panel: {
    width: '100%',
    gap,
    alignSelf: 'center',
    padding: gap,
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
    keypadRow: { flexDirection: 'row', gap, alignItems: 'center' },
    keypadSpace: { flex: 1, minWidth: 44 },
    keypadButton: {
      flex: 1,
      minWidth: 44,
      aspectRatio: 1,
      backgroundColor: theme.glassLevels[2].fill,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.glassLevels[2].border,
      justifyContent: 'center',
      alignItems: 'center',
      borderRadius: theme.borderRadius.md,
    },
    keypadButtonText: {
      fontSize: 31,
      lineHeight: 36,
      includeFontPadding: false,
      fontWeight: '500',
      fontVariant: ['tabular-nums'],
      color: theme.colors.text,
    },
  });
