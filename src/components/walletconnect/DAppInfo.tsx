import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { Image } from 'expo-image';
import { WalletConnectMetadata } from '@/services/walletconnect/types';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { Theme } from '@/constants/themes';

interface Props {
  metadata: WalletConnectMetadata;
  showDescription?: boolean;
  compact?: boolean;
}

export default function DAppInfo({
  metadata,
  showDescription = true,
  compact = false,
}: Props) {
  const iconSize = compact ? 32 : 48;
  const nameSize = compact ? 16 : 18;
  const styles = useThemedStyles(createStyles);

  return (
    <View style={[styles.container, compact && styles.compact]}>
      {metadata.icons.length > 0 && (
        <Image
          source={{ uri: metadata.icons[0] }}
          style={[styles.icon, { width: iconSize, height: iconSize }]}
          contentFit="cover"
          cachePolicy="memory-disk"
          recyclingKey={metadata.icons[0]}
          placeholder={require('../../../assets/icon.png')}
        />
      )}
      <View style={styles.info}>
        <Text style={[styles.name, { fontSize: nameSize }]}>
          {metadata.name}
        </Text>
        {metadata.url && <Text style={styles.url}>{metadata.url}</Text>}
        {showDescription && metadata.description && !compact && (
          <Text style={styles.description}>{metadata.description}</Text>
        )}
      </View>
    </View>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: {
      flexDirection: 'row',
      alignItems: 'flex-start',
    },
    compact: {
      alignItems: 'center',
    },
    icon: {
      borderRadius: theme.borderRadius.md,
      marginRight: 12,
    },
    info: {
      flex: 1,
    },
    name: {
      fontWeight: '600',
      color: theme.colors.text,
      marginBottom: 2,
    },
    url: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.primaryDark,
      marginBottom: 4,
    },
    description: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
      lineHeight: theme.typography.body.lineHeight,
    },
  });
