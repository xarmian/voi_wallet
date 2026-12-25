import React from 'react';
import { GlassSurface } from '@/components/common/GlassSurface';
import {
  AccessibilityActionEvent,
  ActivityIndicator,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@/components/common/Ionicons';

import { NetworkAuthAccount } from '@/types/wallet';
import { Theme } from '@/constants/themes';
import { useThemedStyles, useThemeColors } from '@/hooks/useThemedStyles';
import NetworkTokenChip from '@/components/NetworkTokenChip';

interface AuthAccountListProps {
  accounts: NetworkAuthAccount[];
  selectedAddresses: Set<string>;
  onToggleSelect: (account: NetworkAuthAccount) => void;
  onPreviewAccount?: (account: NetworkAuthAccount) => void;
  isLoading?: boolean;
  emptyTitle?: string;
  emptyMessage?: string;
}

const AuthAccountList: React.FC<AuthAccountListProps> = ({
  accounts,
  selectedAddresses,
  onToggleSelect,
  onPreviewAccount,
  isLoading = false,
  emptyTitle = 'No Rekeyed Accounts Found',
  emptyMessage = 'No auth accounts found for the selected Ledger accounts.',
}) => {
  const styles = useThemedStyles(createStyles);
  const colors = useThemeColors();

  const formatBalance = (balance?: number | bigint) => {
    if (balance === undefined) return 'N/A';
    const balanceNum = typeof balance === 'bigint' ? Number(balance) : balance;
    const normalizedBalance = balanceNum / 1000000; // Convert microunits to base units
    if (normalizedBalance < 0.001) return '< 0.001';
    return normalizedBalance.toFixed(3);
  };

  const formatAddress = (address: string) => {
    return `${address.slice(0, 6)}...${address.slice(-4)}`;
  };

  if (!isLoading && accounts.length === 0) {
    return (
      <GlassSurface level={2} style={styles.emptyContainer}>
        <Ionicons
          name="search-outline"
          size={48}
          color={colors.textMuted}
          style={styles.emptyIcon}
        />
        <Text style={styles.emptyTitle}>{emptyTitle}</Text>
        <Text style={styles.emptyDescription}>{emptyMessage}</Text>
      </GlassSurface>
    );
  }

  const renderAccountItem = ({ item }: { item: NetworkAuthAccount }) => {
    const isSelected = selectedAddresses.has(item.address);
    const unit = item.networkName === 'Voi Network' ? 'VOI' : 'ALGO';

    // The row is one accessible element, so on iOS a screen reader cannot
    // reach the nested checkbox. Name the row from what it shows and expose
    // the checkbox as a custom action.
    const rowAccessibilityLabel = [
      formatAddress(item.address),
      item.networkName,
      `${formatBalance(item.balance)} ${unit}`,
      item.assetCount !== undefined && item.assetCount > 0
        ? `${item.assetCount} asset${item.assetCount === 1 ? '' : 's'}`
        : '',
      `Rekeyed to ${formatAddress(item.authAddress)}`,
    ]
      .filter(Boolean)
      .join(', ');

    const handleAccessibilityAction = (event: AccessibilityActionEvent) => {
      if (event.nativeEvent.actionName === 'toggleSelect') onToggleSelect(item);
    };

    return (
      <TouchableOpacity
        style={[styles.accountRow, isSelected && styles.accountRowSelected]}
        onPress={() => onPreviewAccount?.(item)}
        activeOpacity={0.8}
        accessibilityRole="button"
        accessibilityLabel={rowAccessibilityLabel}
        accessibilityState={{ selected: isSelected }}
        accessibilityActions={[
          {
            name: 'toggleSelect',
            label: isSelected ? 'Deselect account' : 'Select account',
          },
        ]}
        onAccessibilityAction={handleAccessibilityAction}
      >
        <View style={styles.accountRowLeft}>
          <TouchableOpacity
            style={[styles.checkbox, isSelected && styles.checkboxChecked]}
            onPress={(e) => {
              e.stopPropagation(); // Prevent row tap
              onToggleSelect(item);
            }}
            accessibilityRole="checkbox"
            accessibilityState={{ checked: isSelected }}
            accessibilityLabel={`Select account ${formatAddress(item.address)}`}
          >
            {isSelected ? (
              <Ionicons name="checkmark" size={14} color={colors.buttonText} />
            ) : null}
          </TouchableOpacity>

          <View style={styles.accountInfo}>
            <View style={styles.accountHeader}>
              <Text style={styles.accountAddress}>
                {formatAddress(item.address)}
              </Text>
              <NetworkTokenChip networkId={item.networkId} size="small" />
            </View>

            <View style={styles.accountDetails}>
              <Text style={styles.accountBalance}>
                {formatBalance(item.balance)}{' '}
                {item.networkName === 'Voi Network' ? 'VOI' : 'ALGO'}
              </Text>
              {item.assetCount !== undefined && item.assetCount > 0 && (
                <Text style={styles.assetCount}>
                  • {item.assetCount} asset{item.assetCount === 1 ? '' : 's'}
                </Text>
              )}
            </View>

            <Text style={styles.authInfo}>
              Rekeyed to: {formatAddress(item.authAddress)}
            </Text>
          </View>
        </View>

        <View style={styles.accountRowRight}>
          <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
        </View>
      </TouchableOpacity>
    );
  };

  return (
    <GlassSurface level={2} style={styles.container}>
      {accounts.map((item) => (
        <View key={`${item.networkId}-${item.address}`}>
          {renderAccountItem({ item })}
          <View style={styles.separator} />
        </View>
      ))}

      {isLoading && (
        <View style={styles.listFooter}>
          <ActivityIndicator size="small" color={colors.primary} />
          <Text style={styles.loadingText}>
            Searching for accounts rekeyed to your Ledger...
          </Text>
          <Text style={styles.loadingSubtext}>
            Checking both Voi and Algorand networks
          </Text>
        </View>
      )}
    </GlassSurface>
  );
};

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: { borderRadius: theme.borderRadius.xl },
    emptyContainer: {
      borderRadius: theme.borderRadius.xl,
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: theme.spacing.xl,
      paddingHorizontal: theme.spacing.lg,
    },
    emptyIcon: {
      padding: theme.spacing.sm,
      borderRadius: theme.borderRadius.lg,
      backgroundColor: theme.colors.primaryLight,
      marginBottom: theme.spacing.md,
    },
    emptyTitle: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      color: theme.colors.text,
      marginBottom: theme.spacing.xs,
    },
    emptyDescription: {
      textAlign: 'center',
      color: theme.colors.textSecondary,
      fontSize: theme.typography.body.fontSize,
      lineHeight: theme.typography.body.lineHeight,
    },
    accountRow: {
      flexDirection: 'row',
      alignItems: 'center',
      padding: theme.spacing.md,
      minHeight: 80,
    },
    accountRowSelected: {
      backgroundColor: theme.colors.primaryLight,
      borderLeftWidth: 3,
      borderColor: theme.colors.primary,
    },
    accountRowLeft: {
      flexDirection: 'row',
      alignItems: 'center',
      flex: 1,
    },
    checkbox: {
      width: 44,
      height: 44,
      borderRadius: theme.borderRadius.pill,
      marginRight: theme.spacing.sm,
      borderWidth: 1,
      borderColor: theme.colors.borderLight,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.colors.card,
    },
    checkboxChecked: {
      backgroundColor: theme.colors.primary,
      borderColor: theme.colors.primary,
    },
    accountInfo: {
      flex: 1,
      gap: 4,
    },
    accountHeader: {
      flexWrap: 'wrap',
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    accountAddress: {
      flexShrink: 1,
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      color: theme.colors.text,
      fontFamily: 'Menlo',
    },
    accountDetails: {
      flexWrap: 'wrap',
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.spacing.xs,
    },
    accountBalance: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
      fontWeight: '500',
    },
    assetCount: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textMuted,
    },
    authInfo: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textMuted,
      fontFamily: 'Menlo',
    },
    accountRowRight: {
      marginLeft: theme.spacing.md,
      alignItems: 'center',
    },
    separator: {
      height: StyleSheet.hairlineWidth,
      backgroundColor: theme.colors.border,
      marginHorizontal: theme.spacing.md,
    },
    listFooter: {
      paddingVertical: theme.spacing.md,
      alignItems: 'center',
      gap: theme.spacing.xs,
    },
    loadingText: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
      textAlign: 'center',
    },
    loadingSubtext: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textMuted,
      textAlign: 'center',
      marginTop: theme.spacing.xs,
    },
  });

export default AuthAccountList;
