import { bottomSheetColumnStyle } from '@/constants/layout';
import React, { useCallback, useMemo, useRef } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  TextInput,
  Alert,
} from 'react-native';
import { Ionicons } from '@/components/common/Ionicons';
import { SheetModal } from '@/components/common/SheetModal';
import {
  useThemedStyles,
  useThemeColors,
  useThemeSpacing,
} from '@/hooks/useThemedStyles';
import { Theme } from '@/constants/themes';
import { useBottomSheetModalVisibility } from '@/hooks/useBottomSheetModalVisibility';
import { BottomSheetBackdrop, BottomSheetFlatList } from '@gorhom/bottom-sheet';
import type { BottomSheetModal } from '@gorhom/bottom-sheet';
import { BottomSheetDefaultBackdropProps } from '@gorhom/bottom-sheet/lib/typescript/components/bottomSheetBackdrop/types';
import {
  useAccounts,
  useActiveAccount,
  useWalletStore,
} from '@/store/walletStore';
import {
  AccountDeletionExpectation,
  AccountDeletionPreconditionError,
  AccountMetadata,
  AccountType,
} from '@/types/wallet';
import { SocialListRow } from '@/components/social/SocialListRow';
import AccountListItem from './AccountListItem';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

interface AccountListModalProps {
  isVisible: boolean;
  onClose: () => void;
  onAddAccount?: () => void;
  onEditAccount?: (accountId: string) => void;
  onAccountSelect?: (accountId: string) => void;
  /** Only show accounts that can sign (STANDARD, LEDGER) - used in airgap mode */
  filterSignable?: boolean;
  /** When set, show only these account ids (overrides filterSignable). */
  onlyAccountIds?: ReadonlySet<string>;
  /** Don't display balance information - used in airgap mode */
  hideBalances?: boolean;
}

export default function AccountListModal({
  isVisible,
  onClose,
  onAddAccount,
  onEditAccount,
  onAccountSelect,
  filterSignable = false,
  onlyAccountIds,
  hideBalances = false,
}: AccountListModalProps) {
  const bottomSheetRef = useRef<BottomSheetModal>(null);
  // Open/close the bottom sheet based on visibility (guarded, TASK-432)
  const { onChange: syncSheetVisibility, onDismiss: handleSheetDismiss } =
    useBottomSheetModalVisibility(bottomSheetRef, isVisible);
  const accounts = useAccounts();
  const activeAccount = useActiveAccount();
  const deleteAccount = useWalletStore((state) => state.deleteAccount);
  const refreshAllBalances = useWalletStore(
    (state) => state.refreshAllBalances
  );

  const [searchQuery, setSearchQuery] = React.useState('');
  const insets = useSafeAreaInsets();
  const spacing = useThemeSpacing();

  // Snap points for the bottom sheet
  const snapPoints = useMemo(() => ['85%'], []);

  // Filter accounts based on search query and signable filter
  const filteredAccounts = useMemo(() => {
    let result = accounts;

    if (onlyAccountIds) {
      result = result.filter((account) => onlyAccountIds.has(account.id));
    } else if (filterSignable) {
      // Filter to signable accounts only (STANDARD, LEDGER) if requested
      result = result.filter(
        (account) =>
          account.type === AccountType.STANDARD ||
          account.type === AccountType.LEDGER
      );
    }

    // Filter by search query
    if (searchQuery.trim()) {
      result = result.filter(
        (account) =>
          account.label?.toLowerCase().includes(searchQuery.toLowerCase()) ||
          account.address.toLowerCase().includes(searchQuery.toLowerCase())
      );
    }

    return result;
  }, [accounts, searchQuery, filterSignable, onlyAccountIds]);

  // Handle sheet changes
  const handleSheetChanges = useCallback(
    (index: number) => {
      syncSheetVisibility(index);
      if (index === -1) {
        onClose();
      }
    },
    [onClose, syncSheetVisibility]
  );

  // Render backdrop
  const renderBackdrop = useCallback(
    (props: BottomSheetDefaultBackdropProps) => (
      <BottomSheetBackdrop
        {...props}
        disappearsOnIndex={-1}
        appearsOnIndex={0}
        opacity={0.5}
      />
    ),
    []
  );

  // Handle account selection
  const handleAccountSelect = useCallback(
    (accountId: string) => {
      onClose();
      if (onAccountSelect) {
        onAccountSelect(accountId);
      }
    },
    [onClose, onAccountSelect]
  );

  // Handle account deletion
  const handleDeleteAccount = useCallback(
    async (accountId: string, expected: AccountDeletionExpectation) => {
      try {
        await deleteAccount(accountId, expected);
        Alert.alert('Success', 'Account deleted successfully');
      } catch (error) {
        console.error('Failed to delete account:', error);
        Alert.alert(
          'Error',
          error instanceof AccountDeletionPreconditionError
            ? error.message
            : 'Failed to delete account'
        );
      }
    },
    [deleteAccount]
  );

  // Render account item
  const renderAccountItem = useCallback(
    ({ item }: { item: AccountMetadata }) => (
      <AccountListItem
        account={item}
        isActive={item.id === activeAccount?.id}
        // Don't pass balance prop - let AccountListItem use store balance
        onSelect={handleAccountSelect}
        onEdit={onEditAccount}
        onDelete={handleDeleteAccount}
        shouldLoadBalance={isVisible && !hideBalances}
        hideBalance={hideBalances}
      />
    ),
    [
      activeAccount?.id,
      handleAccountSelect,
      onEditAccount,
      handleDeleteAccount,
      isVisible,
      hideBalances,
    ]
  );

  // Refresh stale balances and join loads already in flight when the modal opens.
  // Skip in airgap mode when balances are hidden (no network access)
  React.useEffect(() => {
    if (isVisible && !hideBalances) {
      refreshAllBalances();
    }
  }, [isVisible, refreshAllBalances, hideBalances]);

  const styles = useThemedStyles(createStyles);
  const colors = useThemeColors();
  const showSearchBar = accounts.length > 5;
  const topInset = insets.top + spacing.sm;
  const footerPaddingBottom = spacing.lg + insets.bottom;

  const listHeaderComponent = useMemo(
    () => (
      <View style={styles.listHeader}>
        <View style={styles.header}>
          <View style={styles.headerTitleRow}>
            <Text style={styles.title}>Select Account</Text>
            {onAddAccount && (
              <TouchableOpacity
                style={styles.compactAddButton}
                onPress={onAddAccount}
                accessibilityLabel="Add account"
                hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
              >
                <Ionicons
                  name="add"
                  size={18}
                  color={colors.buttonText}
                  style={styles.compactAddIcon}
                />
                <Text style={styles.compactAddText}>Add</Text>
              </TouchableOpacity>
            )}
          </View>
          <TouchableOpacity
            onPress={onClose}
            style={styles.closeButton}
            accessibilityRole="button"
            accessibilityLabel="Close"
          >
            <Ionicons name="close" size={24} color={colors.textMuted} />
          </TouchableOpacity>
        </View>

        {showSearchBar ? (
          <View style={styles.searchContainer}>
            <Ionicons
              name="search"
              size={20}
              color={colors.textMuted}
              style={styles.searchIcon}
            />
            <TextInput
              style={styles.searchInput}
              placeholder="Search accounts..."
              placeholderTextColor={colors.placeholder}
              value={searchQuery}
              onChangeText={setSearchQuery}
              clearButtonMode="while-editing"
            />
          </View>
        ) : null}
      </View>
    ),
    [colors, onAddAccount, onClose, searchQuery, showSearchBar, styles]
  );

  const renderEmptyComponent = useCallback(
    () => (
      <View style={styles.emptyContainer}>
        <Text style={styles.emptyText}>
          {searchQuery ? 'No accounts found' : 'No accounts available'}
        </Text>
      </View>
    ),
    [searchQuery, styles]
  );

  return (
    <SheetModal
      containerStyle={bottomSheetColumnStyle}
      ref={bottomSheetRef}
      snapPoints={snapPoints}
      onChange={handleSheetChanges}
      onDismiss={handleSheetDismiss}
      backdropComponent={renderBackdrop}
      enablePanDownToClose
      handleIndicatorStyle={styles.indicator}
      backgroundStyle={styles.bottomSheetBackground}
      topInset={topInset}
    >
      <BottomSheetFlatList
        data={filteredAccounts}
        keyExtractor={(item: AccountMetadata) => item.id}
        renderItem={({
          item,
          index,
        }: {
          item: AccountMetadata;
          index: number;
        }) => (
          <SocialListRow
            first={index === 0}
            last={index === filteredAccounts.length - 1}
            style={styles.row}
          >
            {renderAccountItem({ item })}
          </SocialListRow>
        )}
        showsVerticalScrollIndicator={false}
        ListHeaderComponent={listHeaderComponent}
        ListEmptyComponent={renderEmptyComponent}
        contentContainerStyle={[
          styles.listContent,
          { paddingBottom: footerPaddingBottom },
        ]}
        keyboardShouldPersistTaps="handled"
        stickyHeaderIndices={[0]}
        style={styles.list}
      />
    </SheetModal>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    bottomSheetBackground: {
      backgroundColor: theme.colors.modalBackground,
      borderTopLeftRadius: theme.borderRadius.xxl,
      borderTopRightRadius: theme.borderRadius.xxl,
      borderWidth: 1,
      borderColor: theme.colors.glassBorder,
    },
    indicator: {
      backgroundColor: theme.colors.textMuted,
      width: 36,
      height: 4,
      borderRadius: 2,
    },
    header: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      paddingHorizontal: theme.spacing.lg,
      paddingVertical: theme.spacing.md,
      borderBottomWidth: 1,
      borderBottomColor: theme.colors.glassBorder,
    },
    title: {
      fontSize: theme.typography.heading3.fontSize,
      fontWeight: '600',
      color: theme.colors.text,
    },
    closeButton: {
      width: 44,
      height: 44,
      borderRadius: theme.borderRadius.pill,
      backgroundColor: theme.glassLevels[2].fill,
      borderWidth: 1,
      borderColor: theme.colors.glassBorder,
      alignItems: 'center',
      justifyContent: 'center',
    },
    headerTitleRow: {
      flex: 1,
      flexWrap: 'wrap',
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.spacing.md,
    },
    searchContainer: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: theme.glassLevels[2].fill,
      borderRadius: theme.borderRadius.lg,
      paddingHorizontal: theme.spacing.md,
      height: 48,
      borderWidth: 1,
      borderColor: theme.colors.glassBorder,
      marginHorizontal: theme.spacing.lg,
      marginTop: theme.spacing.md,
      marginBottom: theme.spacing.sm,
    },
    searchIcon: {
      marginRight: theme.spacing.sm,
    },
    searchInput: {
      flex: 1,
      fontSize: 16,
      color: theme.colors.text,
    },
    listHeader: {
      backgroundColor: theme.colors.modalBackground,
    },
    list: {
      flex: 1,
    },
    listContent: {
      flexGrow: 1,
      paddingHorizontal: theme.spacing.sm,
    },
    row: {
      borderColor: theme.colors.border,
      marginHorizontal: theme.spacing.sm,
    },
    emptyContainer: {
      flex: 1,
      justifyContent: 'center',
      alignItems: 'center',
      paddingVertical: theme.spacing.xxl,
    },
    emptyText: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textMuted,
      textAlign: 'center',
    },
    compactAddButton: {
      minHeight: 44,
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: theme.colors.primary,
      borderRadius: theme.borderRadius.pill,
      paddingVertical: theme.spacing.sm,
      paddingHorizontal: theme.spacing.md,
      gap: theme.spacing.xs,
    },
    compactAddIcon: {
      // No extra margin needed with gap
    },
    compactAddText: {
      color: theme.colors.buttonText,
      fontSize: 14,
      fontWeight: '600',
    },
  });
