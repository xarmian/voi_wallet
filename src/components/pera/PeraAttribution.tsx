// Artwork from Pera Wallet's pera-react-native repository (Apache-2.0, see
// LICENSE.pera.txt at the repo root), used as Pera's API terms require.
import React from 'react';
import {
  Alert,
  Linking,
  Pressable,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import type { Theme } from '@/constants/themes';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { PeraLogo } from './PeraLogo';

export function PeraAttribution({
  explorerUrl,
  style,
}: {
  explorerUrl?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const styles = useThemedStyles(createStyles);
  return (
    <View style={[styles.row, style]} testID="pera-attribution">
      <View style={styles.credit}>
        <PeraLogo size={14} />
        <Text style={styles.text}>Data provided by Pera</Text>
      </View>
      {explorerUrl && (
        <Pressable
          accessibilityRole="link"
          hitSlop={8}
          onPress={() =>
            Linking.openURL(explorerUrl).catch(() =>
              Alert.alert('Error', 'Unable to open explorer link.')
            )
          }
        >
          <Text style={styles.link}>View on Pera Explorer</Text>
        </Pressable>
      )}
    </View>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    row: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      justifyContent: 'center',
      alignItems: 'center',
      gap: theme.spacing.sm,
      paddingVertical: theme.spacing.sm,
    },
    credit: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.spacing.xs,
      flexShrink: 1,
    },
    text: {
      ...theme.typography.caption,
      color: theme.colors.textSecondary,
      flexShrink: 1,
    },
    link: {
      ...theme.typography.caption,
      color: theme.colors.primary,
      textDecorationLine: 'underline',
    },
  });
