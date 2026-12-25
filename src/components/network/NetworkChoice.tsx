import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { GlassSurface } from '@/components/common/GlassSurface';
import { Ionicons } from '@/components/common/Ionicons';
import { useTheme } from '@/contexts/ThemeContext';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { Theme } from '@/constants/themes';

const TITLE = 'Choose a network';

interface NetworkChoiceProps {
  options: { chainId: string; name: string }[];
  /** The chosen chain id, or null while nothing is chosen. */
  value: string | null;
  onChange: (chainId: string) => void;
  disabled?: boolean;
}

/**
 * Asks which network a dApp that didn't say is used on. Nothing is chosen for
 * the person: the parent starts with no value.
 */
export function NetworkChoice({
  options,
  value,
  onChange,
  disabled = false,
}: NetworkChoiceProps) {
  const { theme } = useTheme();
  const styles = useThemedStyles(createStyles);

  return (
    <GlassSurface level={2} style={styles.container}>
      <Text style={styles.title}>{TITLE}</Text>
      <Text style={styles.body}>
        {
          "This dApp didn't say which network it uses. Choose the one you use it on. While connected, you can only sign for that network."
        }
      </Text>
      <View accessibilityRole="radiogroup" accessibilityLabel={TITLE}>
        {options.map(({ chainId, name }) => {
          const checked = chainId === value;
          return (
            <TouchableOpacity
              key={chainId}
              style={styles.row}
              onPress={() => onChange(chainId)}
              disabled={disabled}
              accessibilityRole="radio"
              accessibilityLabel={name}
              accessibilityState={{ checked, disabled }}
            >
              <Ionicons
                name={checked ? 'radio-button-on' : 'radio-button-off'}
                size={24}
                color={checked ? theme.colors.primary : theme.colors.textMuted}
              />
              <Text style={styles.name}>{name}</Text>
            </TouchableOpacity>
          );
        })}
      </View>
    </GlassSurface>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: {
      borderRadius: theme.borderRadius.xl,
      padding: 16,
      marginBottom: 16,
      ...theme.shadows.sm,
    },
    title: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      color: theme.colors.text,
      marginBottom: 4,
    },
    body: {
      fontSize: theme.typography.body.fontSize,
      lineHeight: theme.typography.body.lineHeight,
      color: theme.colors.textSecondary,
      marginBottom: 8,
    },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      minHeight: 48,
      paddingVertical: 8,
      borderTopColor: theme.colors.border,
      borderTopWidth: StyleSheet.hairlineWidth,
    },
    name: {
      flex: 1,
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      color: theme.colors.text,
      marginLeft: 12,
    },
  });
