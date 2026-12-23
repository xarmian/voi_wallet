import React from 'react';
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native';
import { Ionicons } from '@/components/common/Ionicons';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import type { WalletStackParamList } from '@/navigation/AppNavigator';
import {
  GlassBanner,
  bannerTile,
  bannerControl,
} from '@/components/common/GlassBanner';
import { StatusRegion } from '@/components/common/StatusRegion';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { Theme } from '@/constants/themes';
import { useControlledByNotice } from '@/store/useControlledByNotice';
import { findNetworkConfig } from '@/services/network/config';
import { formatAddress } from '@/utils/address';
import { copyToClipboard } from '@/utils/clipboard';

export default function ControlledByNotice() {
  const notices = useControlledByNotice().map((notice) => ({
    ...notice,
    message: `This account is controlled by ${formatAddress(notice.address)}, and that key hasn't been backed up yet.${notice.showNetworks ? ` (${notice.networks.map((n) => findNetworkConfig(n)?.name ?? n).join(', ')})` : ''}`,
  }));
  const navigation =
    useNavigation<NativeStackNavigationProp<WalletStackParamList>>();
  const styles = useThemedStyles(createStyles);
  return (
    <StatusRegion message={notices.map((n) => n.message).join(' ') || null}>
      {notices.map(({ address, message }) => (
        <GlassBanner noBlur key={address} style={styles.card}>
          <View style={styles.row}>
            <View style={styles.iconContainer}>
              <Ionicons
                name="key-outline"
                size={20}
                color={styles.icon.color}
              />
            </View>
            <TouchableOpacity
              accessibilityRole="button"
              style={styles.body}
              accessibilityLabel={message}
              accessibilityHint="Back up the controlling account"
              onPress={() =>
                navigation.navigate('RecoveryPhrase', {
                  accountAddress: address,
                })
              }
            >
              <Text style={styles.message}>{message}</Text>
            </TouchableOpacity>
          </View>
          <TouchableOpacity
            style={styles.copyButton}
            accessibilityRole="button"
            accessibilityLabel={`Copy controlling address ${address}`}
            onPress={() =>
              void copyToClipboard(address, 'Address copied to clipboard')
            }
          >
            <Text style={styles.copy}>Copy address</Text>
          </TouchableOpacity>
        </GlassBanner>
      ))}
    </StatusRegion>
  );
}
const createStyles = (theme: Theme) =>
  StyleSheet.create({
    card: {
      marginBottom: theme.spacing.md,
    },
    row: { flexDirection: 'row', alignItems: 'center' },
    iconContainer: bannerTile(theme, theme.colors.warning),
    icon: { color: theme.colors.warning },
    body: { flex: 1, minHeight: 44, justifyContent: 'center' },
    copyButton: { ...bannerControl, alignSelf: 'flex-end' },
    message: {
      color: theme.colors.text,
      fontSize: theme.typography.bodySmall.fontSize,
      lineHeight: 18,
    },
    copy: {
      color: theme.colors.primaryDark,
      paddingVertical: theme.spacing.sm,
    },
  });
