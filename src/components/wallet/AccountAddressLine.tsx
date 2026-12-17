import React from 'react';
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { Ionicons } from '@/components/common/Ionicons';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { useTheme } from '@/contexts/ThemeContext';
import { Theme } from '@/constants/themes';
import { AccountType } from '@/types/wallet';
import { useFalconRecordCheck } from '@/hooks/useFalconRecordCheck';

interface AccountAddressLineProps {
  account:
    | { id: string; address: string; type: AccountType | string }
    | null
    | undefined;
}

/**
 * An account's address on one line, truncated in the middle so its first and
 * last characters stay visible, with a button that copies the whole address.
 * A post-quantum address is shown only once this device's key for the record
 * is checked to derive it, as on Receive; until then, and when the check
 * fails, nothing is shown.
 */
export default function AccountAddressLine({
  account,
}: AccountAddressLineProps) {
  const styles = useThemedStyles(createStyles);
  const { theme } = useTheme();
  const gate = useFalconRecordCheck(account);
  const addressShown = gate === 'not-post-quantum' || gate === 'ok';

  if (!account || !addressShown) return null;

  const copyAddress = async () => {
    try {
      await Clipboard.setStringAsync(account.address);
      Alert.alert('Copied!', 'Address copied to clipboard');
    } catch (error) {
      console.error('Failed to copy address:', error);
      Alert.alert('Error', 'Failed to copy address');
    }
  };

  return (
    <View style={styles.row}>
      <Text style={styles.address} numberOfLines={1} ellipsizeMode="middle">
        {account.address}
      </Text>
      <Pressable
        onPress={copyAddress}
        style={styles.copyButton}
        hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
        accessibilityRole="button"
        accessibilityLabel="Copy address"
      >
        <Ionicons
          name="copy-outline"
          size={16}
          color={theme.colors.textSecondary}
        />
      </Pressable>
    </View>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      marginTop: theme.spacing.xs,
      gap: theme.spacing.xs,
    },
    address: {
      flexShrink: 1,
      fontSize: theme.typography.bodySmall.fontSize,
      fontWeight: '600',
      color: theme.colors.textSecondary,
    },
    copyButton: {
      flexShrink: 0,
      width: 44,
      height: 44,
      alignItems: 'center',
      justifyContent: 'center',
    },
  });
