import { useTabBarLayout } from '@/components/navigation/TabBarInsets';
import React, { ReactNode } from 'react';
import { GlassSurface } from '@/components/common/GlassSurface';
import {
  ActivityIndicator,
  StyleSheet,
  Text,
  FlatList,
  TouchableOpacity,
  View,
  StyleProp,
  ViewStyle,
} from 'react-native';
import { Ionicons } from '@/components/common/Ionicons';

import { LedgerAccountDiscoveryResult } from '@/types/wallet';
import { Theme } from '@/constants/themes';
import { useThemedStyles, useThemeColors } from '@/hooks/useThemedStyles';

interface RangeControlsProps {
  startIndex: number;
  count: number;
  onChangeStart: (next: number) => void;
  onChangeCount: (next: number) => void;
  onScan: () => void;
  isScanning: boolean;
}

interface LedgerAccountListProps {
  accounts: LedgerAccountDiscoveryResult[];
  selectedIndexes: Set<number>;
  onToggleSelect: (account: LedgerAccountDiscoveryResult) => void;
  onPreviewAccount?: (account: LedgerAccountDiscoveryResult) => void;
  isScanning: boolean;
  emptyMessage?: string;
  listHeaderComponent?: ReactNode;
  listFooterComponent?: ReactNode;
  contentContainerStyle?: StyleProp<ViewStyle>;
}

export interface LedgerAccountImportProps {
  range: RangeControlsProps;
  list: LedgerAccountListProps;
  headerComponent?: ReactNode;
  footerComponent?: ReactNode;
}

const RangeControls: React.FC<RangeControlsProps> = ({
  startIndex,
  count,
  onChangeStart,
  onChangeCount,
  onScan,
  isScanning,
}) => {
  const styles = useThemedStyles(createStyles);
  const colors = useThemeColors();

  const handleIncrement = (
    setter: (value: number) => void,
    value: number,
    delta: number
  ) => {
    const next = Math.max(0, value + delta);
    setter(next);
  };

  return (
    <GlassSurface level={2} style={styles.rangeContainer}>
      <View style={styles.rangeControl}>
        <Text style={styles.rangeLabel}>Start Index</Text>
        <View style={styles.rangeButtons}>
          <TouchableOpacity
            style={styles.rangeButton}
            onPress={() => handleIncrement(onChangeStart, startIndex, -5)}
            disabled={startIndex === 0 || isScanning}
            accessibilityRole="button"
            accessibilityLabel="Decrease start index by 5"
            accessibilityState={{ disabled: startIndex === 0 || isScanning }}
          >
            <Ionicons name="remove" size={18} color={colors.textSecondary} />
          </TouchableOpacity>
          <Text style={styles.rangeValue}>{startIndex}</Text>
          <TouchableOpacity
            style={styles.rangeButton}
            onPress={() => handleIncrement(onChangeStart, startIndex, 5)}
            disabled={isScanning}
            accessibilityRole="button"
            accessibilityLabel="Increase start index by 5"
            accessibilityState={{ disabled: isScanning }}
          >
            <Ionicons name="add" size={18} color={colors.textSecondary} />
          </TouchableOpacity>
        </View>
      </View>
      <View style={styles.rangeControl}>
        <Text style={styles.rangeLabel}>Account Count</Text>
        <View style={styles.rangeButtons}>
          <TouchableOpacity
            style={styles.rangeButton}
            onPress={() => handleIncrement(onChangeCount, count, -1)}
            disabled={count <= 1 || isScanning}
            accessibilityRole="button"
            accessibilityLabel="Decrease account count by 1"
            accessibilityState={{ disabled: count <= 1 || isScanning }}
          >
            <Ionicons name="remove" size={18} color={colors.textSecondary} />
          </TouchableOpacity>
          <Text style={styles.rangeValue}>{count}</Text>
          <TouchableOpacity
            style={styles.rangeButton}
            onPress={() => handleIncrement(onChangeCount, count, 1)}
            disabled={isScanning}
            accessibilityRole="button"
            accessibilityLabel="Increase account count by 1"
            accessibilityState={{ disabled: isScanning }}
          >
            <Ionicons name="add" size={18} color={colors.textSecondary} />
          </TouchableOpacity>
        </View>
      </View>
      <TouchableOpacity
        style={[styles.scanButton, isScanning && styles.scanButtonDisabled]}
        onPress={onScan}
        disabled={isScanning}
        accessibilityRole="button"
        accessibilityLabel={isScanning ? 'Scanning accounts' : 'Scan accounts'}
        accessibilityState={{ disabled: isScanning, busy: isScanning }}
      >
        {isScanning ? (
          <ActivityIndicator size="small" color={colors.card} />
        ) : (
          <Text style={styles.scanButtonText}>Scan Accounts</Text>
        )}
      </TouchableOpacity>
    </GlassSurface>
  );
};

const LedgerAccountList: React.FC<LedgerAccountListProps> = ({
  accounts,
  selectedIndexes,
  onToggleSelect,
  onPreviewAccount,
  isScanning,
  emptyMessage,
  listHeaderComponent,
  listFooterComponent,
  contentContainerStyle,
}) => {
  const styles = useThemedStyles(createStyles);
  const colors = useThemeColors();

  const isEmpty = !isScanning && accounts.length === 0;
  const header = listHeaderComponent ? (
    <View style={styles.listHeader}>{listHeaderComponent}</View>
  ) : null;
  const footer = listFooterComponent ? (
    <View style={styles.listFooterContainer}>{listFooterComponent}</View>
  ) : null;

  return (
    <FlatList
      data={accounts}
      keyExtractor={(item) => `${item.derivationIndex}-${item.address}`}
      extraData={selectedIndexes}
      renderItem={({ item }) => {
        const isSelected = selectedIndexes.has(item.derivationIndex);
        const isImported = item.existsInWallet;
        return (
          <GlassSurface level={2} noBlur style={styles.rowCard}>
            <TouchableOpacity
              style={[
                styles.accountRow,
                isSelected && styles.accountRowSelected,
                isImported && styles.accountRowImported,
              ]}
              onPress={() => {
                if (isImported) {
                  onPreviewAccount?.(item);
                  return;
                }
                onToggleSelect(item);
                onPreviewAccount?.(item);
              }}
              activeOpacity={0.8}
              accessible
              // An already-imported row is not a selectable checkbox — it is
              // still actionable (it opens the account preview), so it must not
              // be announced as disabled or a screen reader cannot activate it.
              accessibilityRole={isImported ? 'button' : 'checkbox'}
              accessibilityLabel={`Account number ${item.derivationIndex}, ${item.address}${
                isImported ? ', already imported' : ''
              }`}
              accessibilityHint={isImported ? 'Opens this account' : undefined}
              accessibilityState={
                isImported ? undefined : { checked: isSelected }
              }
            >
              <View style={styles.accountRowLeft}>
                <View
                  style={[
                    styles.checkbox,
                    isSelected && styles.checkboxChecked,
                    isImported && styles.checkboxDisabled,
                  ]}
                >
                  {isSelected && !isImported ? (
                    <Ionicons
                      name="checkmark"
                      size={14}
                      color={colors.buttonText}
                    />
                  ) : null}
                  {isImported ? (
                    <Ionicons
                      name="lock-closed"
                      size={14}
                      color={colors.textMuted}
                    />
                  ) : null}
                </View>
                <View style={styles.accountInfo}>
                  <Text style={styles.accountLabel}>
                    Account #{item.derivationIndex}
                  </Text>
                  <Text style={styles.accountAddress}>{item.address}</Text>
                  <Text style={styles.accountPath}>{item.derivationPath}</Text>
                </View>
              </View>
              <View style={styles.accountRowRight}>
                {isImported ? (
                  <Text style={styles.importedBadge}>Imported</Text>
                ) : (
                  <Ionicons
                    name="chevron-forward"
                    size={18}
                    color={colors.textMuted}
                  />
                )}
              </View>
            </TouchableOpacity>
          </GlassSurface>
        );
      }}
      ItemSeparatorComponent={() => <View style={styles.separator} />}
      // `?? undefined` / `: undefined`: RN 0.88's VirtualizedList types reject
      // null; undefined renders the same.
      ListHeaderComponent={header ?? undefined}
      ListEmptyComponent={
        isEmpty ? (
          <GlassSurface level={2} noBlur style={styles.emptyContainer}>
            <Ionicons
              name="wallet-outline"
              size={28}
              color={colors.primaryDark}
              style={styles.emptyIcon}
            />
            <Text style={styles.emptyTitle}>No accounts detected</Text>
            <Text style={styles.emptyDescription}>
              {emptyMessage || 'Adjust the derivation range and scan again.'}
            </Text>
          </GlassSurface>
        ) : undefined
      }
      ListFooterComponent={
        <>
          {isScanning ? (
            <View style={styles.listFooter}>
              <ActivityIndicator size="small" color={colors.primary} />
            </View>
          ) : null}
          {footer}
        </>
      }
      style={styles.list}
      contentContainerStyle={[
        styles.listContent,
        isEmpty ? styles.listContentEmpty : null,
        contentContainerStyle,
      ]}
      keyboardShouldPersistTaps="handled"
    />
  );
};

export const LedgerAccountImport: React.FC<LedgerAccountImportProps> = ({
  range,
  list,
  headerComponent,
  footerComponent,
}) => {
  const tabBar = useTabBarLayout();
  const styles = useThemedStyles(createStyles);

  const listHeader = (
    <View style={styles.importHeader}>
      {headerComponent}
      <RangeControls {...range} />
    </View>
  );

  return (
    <View style={styles.importContainer}>
      <LedgerAccountList
        {...list}
        emptyMessage="No Ledger accounts found in this range. Verify the device is unlocked and the Algorand app is open."
        listHeaderComponent={listHeader}
        listFooterComponent={footerComponent}
        contentContainerStyle={tabBar.content(styles.listWrapper)}
      />
    </View>
  );
};

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    importContainer: {
      flex: 1,
    },
    importHeader: {
      gap: theme.spacing.sm,
    },
    rangeContainer: {
      borderRadius: theme.borderRadius.xl,
      marginBottom: theme.spacing.sm,
      padding: theme.spacing.md,
      gap: theme.spacing.md,
    },
    rangeControl: {
      flexWrap: 'wrap',
      gap: theme.spacing.sm,
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
    },
    rangeLabel: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
    },
    rangeButtons: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.spacing.sm,
    },
    rangeButton: {
      width: 44,
      height: 44,
      borderRadius: theme.borderRadius.pill,
      backgroundColor: theme.glassLevels[1].fill,
      borderColor: theme.glassLevels[2].border,
      alignItems: 'center',
      justifyContent: 'center',
      borderWidth: 1,
    },
    rangeValue: {
      minWidth: 36,
      fontSize: theme.typography.body.fontSize,
      textAlign: 'center',
      fontWeight: '600',
      color: theme.colors.text,
    },
    scanButton: {
      minHeight: 48,
      borderColor: theme.colors.glassBorder,
      borderWidth: 1,
      ...theme.glowShadows.md,
      borderRadius: theme.borderRadius.lg,
      backgroundColor: theme.colors.primary,
      paddingVertical: theme.spacing.md,
      alignItems: 'center',
    },
    scanButtonDisabled: {
      backgroundColor: theme.colors.textMuted,
      shadowOpacity: 0,
      elevation: 0,
    },
    scanButtonText: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.buttonText,
      fontWeight: '600',
    },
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
      marginBottom: theme.spacing.sm,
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
    list: {
      flex: 1,
    },
    listWrapper: {
      paddingBottom: theme.spacing.xl,
      gap: theme.spacing.sm,
    },
    listHeader: {
      gap: theme.spacing.sm,
    },
    listContent: {
      flexGrow: 1,
      gap: theme.spacing.sm,
    },
    listContentEmpty: {
      flexGrow: 1,
      justifyContent: 'flex-start',
    },
    rowCard: { borderRadius: theme.borderRadius.lg },
    accountRow: {
      flexWrap: 'wrap',
      gap: theme.spacing.sm,
      flexDirection: 'row',
      alignItems: 'center',
      borderRadius: theme.borderRadius.lg,
      padding: theme.spacing.md,
    },
    accountRowSelected: {
      backgroundColor: theme.colors.primaryLight,
      borderWidth: 2,
      borderColor: theme.colors.primary,
    },
    accountRowImported: { backgroundColor: theme.colors.disabled },
    accountRowLeft: {
      flexBasis: 170,
      flexGrow: 1,
      flexDirection: 'row',
      alignItems: 'center',
    },
    checkbox: {
      width: 24,
      height: 24,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: theme.colors.borderLight,
      alignItems: 'center',
      justifyContent: 'center',
      marginRight: theme.spacing.md,
      backgroundColor: theme.colors.card,
    },
    checkboxChecked: {
      backgroundColor: theme.colors.primary,
      borderColor: theme.colors.primary,
    },
    checkboxDisabled: {
      backgroundColor: theme.colors.surface,
      borderColor: theme.colors.borderLight,
    },
    accountInfo: {
      flex: 1,
      gap: 2,
    },
    accountLabel: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      color: theme.colors.text,
    },
    accountAddress: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
    },
    accountPath: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textMuted,
    },
    accountRowRight: {
      marginLeft: theme.spacing.md,
    },
    importedBadge: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
    },
    separator: {
      height: theme.spacing.sm,
    },
    listFooter: {
      paddingVertical: theme.spacing.md,
      alignItems: 'center',
    },
    listFooterContainer: {
      gap: theme.spacing.sm,
    },
  });

export default LedgerAccountImport;
