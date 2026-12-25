import React from 'react';
import { GlassSurface } from '@/components/common/GlassSurface';
import {
  ActivityIndicator,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@/components/common/Ionicons';

import { copyToClipboard } from '@/utils/clipboard';
import { NetworkAuthAccount } from '@/types/wallet';
import { Theme } from '@/constants/themes';
import { useThemedStyles, useThemeColors } from '@/hooks/useThemedStyles';
import NetworkTokenChip from '@/components/NetworkTokenChip';

interface AuthAccountPreviewProps {
  account?: NetworkAuthAccount;
  selectedCount: number;
  onImportAccounts?: () => void;
  isImporting?: boolean;
  importDisabled?: boolean;
}

const AuthAccountPreview: React.FC<AuthAccountPreviewProps> = ({
  account,
  selectedCount,
  onImportAccounts,
  isImporting = false,
  importDisabled = false,
}) => {
  const styles = useThemedStyles(createStyles);
  const colors = useThemeColors();

  const handleCopyAddress = (address: string) => {
    void copyToClipboard(address, 'Address copied to clipboard');
  };

  const formatBalance = (balance?: number | bigint) => {
    if (balance === undefined) return 'N/A';
    const balanceNum = typeof balance === 'bigint' ? Number(balance) : balance;
    const normalizedBalance = balanceNum / 1000000; // Convert microunits to base units
    if (normalizedBalance < 0.001) return '< 0.001';
    return normalizedBalance.toFixed(6);
  };

  const formatDate = (timestamp?: number) => {
    if (!timestamp) return 'Unknown';
    return new Date(timestamp).toLocaleDateString();
  };

  if (!account) {
    return (
      <GlassSurface level={2} style={styles.placeholderContainer}>
        <Ionicons
          name="shield-checkmark-outline"
          size={48}
          color={colors.textMuted}
          style={styles.placeholderIcon}
        />
        <Text style={styles.placeholderTitle}>
          Select an auth account to preview
        </Text>
        <Text style={styles.placeholderSubtitle}>
          Choose one or more auth accounts from the list above to view details
          and import them into your wallet.
        </Text>
      </GlassSurface>
    );
  }

  const currencySymbol = account.networkName === 'Voi Network' ? 'VOI' : 'ALGO';

  return (
    <GlassSurface level={2} style={styles.previewContainer}>
      <View style={styles.sectionHeader}>
        <Text style={styles.sectionTitle}>Auth Account Details</Text>
        <NetworkTokenChip networkId={account.networkId} size="medium" />
      </View>

      <View style={styles.row}>
        <Text style={styles.label}>Network</Text>
        <Text style={styles.value}>{account.networkName}</Text>
      </View>

      <View style={styles.addressContainer}>
        <Text style={styles.label}>Account Address</Text>
        <TouchableOpacity
          style={styles.addressBox}
          onPress={() => handleCopyAddress(account.address)}
        >
          <Text style={styles.addressText}>{account.address}</Text>
          <Text style={styles.addressHint}>Tap to copy</Text>
        </TouchableOpacity>
      </View>

      <View style={styles.addressContainer}>
        <Text style={styles.label}>Auth Address (Ledger)</Text>
        <TouchableOpacity
          style={styles.addressBox}
          onPress={() => handleCopyAddress(account.authAddress)}
        >
          <Text style={styles.addressText}>{account.authAddress}</Text>
          <Text style={styles.addressHint}>Tap to copy</Text>
        </TouchableOpacity>
      </View>

      <View style={styles.row}>
        <Text style={styles.label}>Balance</Text>
        <Text style={styles.value}>
          {formatBalance(account.balance)} {currencySymbol}
        </Text>
      </View>

      {account.assetCount !== undefined && (
        <View style={styles.row}>
          <Text style={styles.label}>Assets</Text>
          <Text style={styles.value}>
            {account.assetCount} asset{account.assetCount === 1 ? '' : 's'}
          </Text>
        </View>
      )}

      {account.firstSeen && (
        <View style={styles.row}>
          <Text style={styles.label}>First Seen</Text>
          <Text style={styles.value}>{formatDate(account.firstSeen)}</Text>
        </View>
      )}

      <View style={styles.statusContainer}>
        <Text style={styles.label}>Status</Text>
        {account.existsInWallet ? (
          <Text style={styles.importedStatus}>Already imported</Text>
        ) : (
          <Text style={styles.pendingStatus}>Ready to import</Text>
        )}
      </View>

      <View style={styles.infoBox}>
        <Ionicons
          name="information-circle-outline"
          size={20}
          color={colors.primary}
          style={styles.infoIcon}
        />
        <Text style={styles.infoText}>
          This account has been rekeyed to use your Ledger device for signing.
          You&apos;ll be able to manage this account using your Ledger hardware
          wallet.
        </Text>
      </View>

      <View style={styles.actionsContainer}>
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel={
            selectedCount > 1
              ? `Import ${selectedCount} Auth Accounts`
              : 'Import Auth Account'
          }
          accessibilityState={{ busy: isImporting }}
          style={[
            styles.importButton,
            (importDisabled || isImporting || selectedCount === 0) &&
              styles.buttonDisabled,
          ]}
          onPress={onImportAccounts}
          disabled={importDisabled || isImporting || selectedCount === 0}
        >
          {isImporting ? (
            <ActivityIndicator size="small" color={colors.card} />
          ) : (
            <Text
              style={[
                styles.importButtonText,
                (importDisabled || isImporting || selectedCount === 0) && {
                  color: colors.card,
                },
              ]}
            >
              {selectedCount > 1
                ? `Import ${selectedCount} Auth Accounts`
                : 'Import Auth Account'}
            </Text>
          )}
        </TouchableOpacity>
      </View>

      {selectedCount > 1 && (
        <Text style={styles.selectionHint}>
          {selectedCount} accounts selected. Imported accounts will be added to
          your wallet as rekeyed accounts.
        </Text>
      )}
    </GlassSurface>
  );
};

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    previewContainer: {
      padding: theme.spacing.md,
      borderRadius: theme.borderRadius.xl,
      gap: theme.spacing.md,
    },
    sectionHeader: {
      flexWrap: 'wrap',
      gap: theme.spacing.xs,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.colors.border,
      paddingBottom: theme.spacing.sm,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    sectionTitle: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      color: theme.colors.text,
    },
    row: {
      flexWrap: 'wrap',
      gap: theme.spacing.xs,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.colors.border,
      paddingBottom: theme.spacing.sm,
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
    },
    label: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
    },
    value: {
      flexShrink: 1,
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      color: theme.colors.text,
    },
    addressContainer: {
      gap: theme.spacing.xs,
    },
    addressBox: {
      borderWidth: 1,
      borderColor: theme.colors.borderLight,
      borderRadius: theme.borderRadius.lg,
      padding: theme.spacing.md,
      backgroundColor: theme.colors.surface,
    },
    addressText: {
      fontFamily: 'Menlo',
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.text,
      lineHeight: theme.typography.body.lineHeight,
    },
    addressHint: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
      marginTop: theme.spacing.xs,
    },
    statusContainer: {
      flexWrap: 'wrap',
      gap: theme.spacing.xs,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.colors.border,
      paddingBottom: theme.spacing.sm,
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
    },
    importedStatus: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
    },
    pendingStatus: {
      color: theme.colors.primaryDark,
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
    },
    infoBox: {
      flexDirection: 'row',
      backgroundColor: theme.colors.primaryLight,
      borderRadius: theme.borderRadius.lg,
      padding: theme.spacing.md,
      gap: theme.spacing.sm,
    },
    infoIcon: {
      marginTop: 2,
    },
    infoText: {
      flex: 1,
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
      lineHeight: theme.typography.body.lineHeight,
    },
    actionsContainer: {
      marginTop: theme.spacing.sm,
    },
    importButton: {
      minHeight: 48,
      borderColor: theme.colors.glassBorder,
      borderWidth: 1,
      ...theme.glowShadows.md,
      borderRadius: theme.borderRadius.lg,
      backgroundColor: theme.colors.primary,
      paddingVertical: theme.spacing.md,
      alignItems: 'center',
      justifyContent: 'center',
    },
    importButtonText: {
      color: theme.colors.buttonText,
      fontWeight: '600',
      fontSize: theme.typography.body.fontSize,
    },
    buttonDisabled: {
      backgroundColor: theme.colors.textMuted,
      shadowOpacity: 0,
      elevation: 0,
    },
    selectionHint: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
      textAlign: 'center',
      marginTop: theme.spacing.xs,
    },
    placeholderContainer: {
      borderRadius: theme.borderRadius.xl,
      padding: theme.spacing.xl,
      alignItems: 'center',
      gap: theme.spacing.md,
    },
    placeholderIcon: {
      padding: theme.spacing.sm,
      borderRadius: theme.borderRadius.lg,
      backgroundColor: theme.colors.primaryLight,
      marginBottom: theme.spacing.sm,
    },
    placeholderTitle: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      color: theme.colors.text,
      textAlign: 'center',
    },
    placeholderSubtitle: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
      textAlign: 'center',
      lineHeight: theme.typography.body.lineHeight,
    },
  });

export default AuthAccountPreview;
