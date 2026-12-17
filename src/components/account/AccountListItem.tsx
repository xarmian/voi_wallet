import React, { useEffect, useState } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  Alert,
  AccessibilityActionEvent,
} from 'react-native';
import { Ionicons } from '@/components/common/Ionicons';
import { useThemedStyles, useThemeColors } from '@/hooks/useThemedStyles';
import {
  FIT_ONE_LINE,
  useEnlargedText,
  wordFitMultiplier,
  WRAPPED_ROW_ITEM,
} from '@/hooks/useEnlargedText';
import { Theme } from '@/constants/themes';
import * as Clipboard from 'expo-clipboard';
import {
  AccountDeletionExpectation,
  AccountMetadata,
  AccountType,
} from '@/types/wallet';
import {
  useWalletStore,
  useAccountBalance,
  useRekeyState,
} from '@/store/walletStore';
import AccountAvatar from './AccountAvatar';
import { BalanceRefreshIndicator } from '@/components/common/BalanceRefreshIndicator';
import { formatNativeBalance } from '@/utils/bigint';
import {
  useCurrentNetworkConfig,
  useCurrentNetwork,
} from '@/store/networkStore';
import { isListDeletionProtected } from '@/services/wallet/listDeletionProtection';
import {
  FALCON_COPY_BLOCKED_TITLE,
  falconAddressCopyRefusal,
} from '@/services/wallet/falconAddressCopy';
import {
  displayOverridesLoaded,
  useRekeyDisplayStatus,
} from '@/store/rekeyDisplayStatus';

// TASK-458: rekeyed, custody not yet confirmed by chain state.
const REKEYED_CHECKING = 'Rekeyed (Checking)';
const POST_QUANTUM_LABEL = 'Post-quantum';
// An account rekeyed to a post-quantum key in this wallet (per network).
const POST_QUANTUM_REKEYED_LABEL = 'Post-quantum (rekeyed)';
// This network's status couldn't be read and chain state hasn't loaded: say
// so rather than show a blank label.
const REKEY_UNKNOWN = 'Rekey status unknown';

interface AccountListItemProps {
  account: AccountMetadata;
  isActive: boolean;
  balance?: string | number | bigint;
  onSelect: (accountId: string) => void;
  onEdit?: (accountId: string) => void;
  onDelete?: (accountId: string, expected: AccountDeletionExpectation) => void;
  shouldLoadBalance?: boolean;
  hideBalance?: boolean;
}

export default function AccountListItem({
  account,
  isActive,
  balance,
  onSelect,
  onEdit,
  onDelete,
  shouldLoadBalance = true,
  hideBalance = false,
}: AccountListItemProps) {
  const styles = useThemedStyles(createStyles);
  const colors = useThemeColors();
  const enlarged = useEnlargedText();
  const [nameWidth, setNameWidth] = useState(0);
  const setActiveAccount = useWalletStore((state) => state.setActiveAccount);
  const walletAccounts = useWalletStore((state) => state.wallet?.accounts);
  const accountBalanceData = useAccountBalance(account.id);
  const currentNetwork = useCurrentNetwork();
  const rekeyState = useRekeyState(account.address, currentNetwork);
  // TASK-458: the last refresh's display-only status labels the account while
  // this network's chain state loads, so an external rekey shows after the
  // next refresh. The stored type is the fallback only when that is unknown.
  const displayRekey = useRekeyDisplayStatus(account.address, currentNetwork);
  const currentNetworkConfig = useCurrentNetworkConfig();
  const [deletionProtection, setDeletionProtection] = useState<{
    account: AccountMetadata;
    protected: boolean;
  } | null>(null);

  useEffect(() => {
    if (account.type !== AccountType.REKEYED) return;
    let cancelled = false;
    void isListDeletionProtected(account).then((protectedAccount) => {
      if (!cancelled) {
        setDeletionProtection({ account, protected: protectedAccount });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [account]);

  // A result belongs only to the metadata it checked; pending stays hidden.
  // A post-quantum account holds its own key, like a standard one.
  const canDelete =
    account.type !== AccountType.STANDARD &&
    account.type !== AccountType.FALCON &&
    (account.type !== AccountType.REKEYED ||
      (deletionProtection?.account === account &&
        !deletionProtection.protected));

  // Extract values without destructuring to avoid infinite loops
  const centralizedBalance = accountBalanceData.balance;
  const isBalanceLoading = accountBalanceData.isLoading;

  // Don't load individual balances - the modal will batch load all balances
  // This prevents each item from triggering separate state updates

  // Use provided balance, or fall back to centralized balance
  const displayBalance =
    balance !== undefined ? balance : centralizedBalance?.amount;

  const formatAddress = (address: string) => {
    return `${address.slice(0, 6)}...${address.slice(-4)}`;
  };

  const formatBalance = (amount: string | number | bigint | undefined) => {
    if (amount === undefined) return null; // Only return null if undefined (not loaded)
    if (typeof amount === 'string') return amount;
    return formatNativeBalance(amount, currentNetworkConfig.nativeToken);
  };

  const signerLabel = (authAddress: string | undefined) => {
    const signer = walletAccounts?.find(
      (candidate) => candidate.address === authAddress
    );
    if (signer?.type === AccountType.LEDGER) return 'Ledger';
    if (signer?.type === AccountType.REMOTE_SIGNER) return 'Airgap';
    if (signer?.type === AccountType.FALCON) return POST_QUANTUM_REKEYED_LABEL;
    return null;
  };

  const getAccountTypeLabel = (account: AccountMetadata) => {
    // Replaces only the blank outcomes; every other label stays.
    const blank =
      rekeyState.status !== 'loaded' && displayRekey?.status === 'unknown'
        ? REKEY_UNKNOWN
        : '';
    if (
      rekeyState.status === 'loaded' &&
      !displayOverridesLoaded(displayRekey, rekeyState)
    ) {
      if (rekeyState.isRekeyed) {
        return (
          signerLabel(rekeyState.authAddress) ??
          (rekeyState.custodyUnconfirmed
            ? REKEYED_CHECKING
            : rekeyState.canSign
              ? 'Rekeyed'
              : 'Rekeyed (No Key)')
        );
      }
    } else if (displayRekey?.status === 'delegated') {
      // Custody is unconfirmed until chain state (re)loads: never imply a key.
      return signerLabel(displayRekey.authAddress) ?? REKEYED_CHECKING;
    } else if (displayRekey?.status !== 'self') {
      if (account.type === AccountType.REKEYED) return REKEYED_CHECKING;
    } else if (account.type === AccountType.REKEYED) {
      return '';
    }
    switch (account.type) {
      case AccountType.STANDARD:
        return blank;
      case AccountType.WATCH:
        return 'Watch Only';
      case AccountType.LEDGER:
        return 'Ledger';
      case AccountType.REMOTE_SIGNER:
        return 'Airgap';
      case AccountType.FALCON:
        return POST_QUANTUM_LABEL;
      default:
        return blank;
    }
  };

  const handleSelect = async () => {
    try {
      if (!isActive) {
        await setActiveAccount(account.id);
      }
      onSelect(account.id);
    } catch (error) {
      console.error('Failed to switch account:', error);
      Alert.alert('Error', 'Failed to switch account');
    }
  };

  const handleCopyAddress = async () => {
    try {
      // A post-quantum address is copied only once its key check passes.
      const refusal = await falconAddressCopyRefusal(account);
      if (refusal) {
        Alert.alert(FALCON_COPY_BLOCKED_TITLE, refusal);
        return;
      }
      await Clipboard.setStringAsync(account.address);
      Alert.alert('Copied', 'Address copied to clipboard');
    } catch (error) {
      console.error('Failed to copy address:', error);
      Alert.alert('Error', 'Failed to copy address');
    }
  };

  const handleEdit = () => {
    if (onEdit) {
      onEdit(account.id);
    }
  };

  const handleDelete = () => {
    if (onDelete && canDelete) {
      Alert.alert(
        'Delete Account',
        `Are you sure you want to delete "${account.label || 'this account'}"?`,
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Delete',
            style: 'destructive',
            // The account can change (or gain its key) while the alert is
            // open: re-check its CURRENT metadata before deleting.
            onPress: async () => {
              const current = () =>
                useWalletStore
                  .getState()
                  .wallet?.accounts.find((a) => a.id === account.id) ?? account;
              const checked = current();
              const isProtected = await isListDeletionProtected(checked);
              // The verdict only holds for the metadata it checked: if the
              // account changed during the probe, don't act on a stale answer.
              if (isProtected || current() !== checked) {
                Alert.alert(
                  'Account not deleted',
                  'This account holds its own key, or it changed while you were confirming, so it wasn’t deleted from the account list.'
                );
                return;
              }
              // TASK-424: the service re-checks this identity, and that the
              // account is still keyless, before it deletes anything.
              onDelete(account.id, {
                address: checked.address,
                type: checked.type,
                keyless: true,
              });
            },
          },
        ]
      );
    }
  };

  const name = account.label || 'Account';
  const typeLabel = getAccountTypeLabel(account);
  const amountText = formatBalance(displayBalance);
  const balanceText =
    amountText !== null
      ? `${amountText} ${currentNetworkConfig.nativeToken}`
      : isBalanceLoading
        ? 'Loading...'
        : 'Unavailable';
  const isBalanceUpdating =
    !hideBalance && accountBalanceData.isRefreshingStale;

  // The row is one accessible element, so on iOS a screen reader cannot reach
  // the nested copy / edit / delete buttons and would otherwise read their
  // labels as if the row performed them. Name the row from what it shows and
  // expose the nested buttons as custom actions instead.
  const rowAccessibilityLabel = [
    name,
    typeLabel,
    formatAddress(account.address),
    hideBalance ? '' : balanceText,
    isBalanceUpdating ? 'updating' : '',
    isActive ? 'Active' : '',
  ]
    .filter(Boolean)
    .join(', ');

  const rowAccessibilityActions = [
    { name: 'copy', label: 'Copy address' },
    ...(onEdit ? [{ name: 'edit', label: 'Edit account' }] : []),
    ...(onDelete && canDelete
      ? [{ name: 'delete', label: 'Delete account' }]
      : []),
  ];

  const handleAccessibilityAction = (event: AccessibilityActionEvent) => {
    switch (event.nativeEvent.actionName) {
      case 'copy':
        void handleCopyAddress();
        break;
      case 'edit':
        handleEdit();
        break;
      case 'delete':
        handleDelete();
        break;
    }
  };

  return (
    <TouchableOpacity
      style={[styles.container, isActive && styles.activeContainer]}
      onPress={handleSelect}
      activeOpacity={0.7}
      accessibilityRole="button"
      accessibilityLabel={rowAccessibilityLabel}
      accessibilityHint={isActive ? undefined : 'Switches to this account'}
      accessibilityActions={rowAccessibilityActions}
      onAccessibilityAction={handleAccessibilityAction}
    >
      <View
        style={
          enlarged ? [styles.content, styles.wrappedContent] : styles.content
        }
      >
        <AccountAvatar
          address={account.address}
          size={40}
          showActiveIndicator={isActive}
          account={account}
          showRekeyIndicator={true}
        />

        <View style={styles.accountInfo}>
          <View
            style={enlarged ? styles.stackedName : styles.nameRow}
            onLayout={
              enlarged
                ? (event) => setNameWidth(event.nativeEvent.layout.width)
                : undefined
            }
          >
            <Text
              style={[
                enlarged
                  ? [styles.accountName, styles.wrappedName]
                  : styles.accountName,
                isActive && styles.activeText,
              ]}
              numberOfLines={enlarged ? undefined : 1}
              maxFontSizeMultiplier={
                enlarged
                  ? wordFitMultiplier(
                      name,
                      styles.accountName.fontSize,
                      nameWidth
                    )
                  : undefined
              }
            >
              {name}
            </Text>
            {typeLabel && (
              <Text
                style={
                  enlarged
                    ? [styles.typeLabel, styles.stackedType]
                    : styles.typeLabel
                }
              >
                {typeLabel}
              </Text>
            )}
          </View>
          <Text
            style={[
              styles.accountAddress,
              isActive && styles.activeAddressText,
            ]}
            {...(enlarged ? FIT_ONE_LINE : { numberOfLines: 1 })}
          >
            {formatAddress(account.address)}
          </Text>
        </View>

        <View
          style={
            enlarged
              ? [styles.balanceContainer, styles.wrappedBalance]
              : styles.balanceContainer
          }
        >
          {!hideBalance && (
            <View style={styles.balanceRow}>
              {isBalanceUpdating && <BalanceRefreshIndicator />}
              <Text
                style={[styles.balance, isActive && styles.activeText]}
                {...(enlarged && FIT_ONE_LINE)}
              >
                {balanceText}
              </Text>
            </View>
          )}

          <View style={styles.actions}>
            <TouchableOpacity
              style={styles.actionButton}
              onPress={handleCopyAddress}
              accessibilityRole="button"
              accessibilityLabel="Copy address"
            >
              <Ionicons
                name="copy-outline"
                size={16}
                color={colors.textMuted}
              />
            </TouchableOpacity>

            {onEdit && (
              <TouchableOpacity
                style={styles.actionButton}
                onPress={handleEdit}
                accessibilityRole="button"
                accessibilityLabel="Edit account"
              >
                <Ionicons
                  name="pencil-outline"
                  size={16}
                  color={colors.textMuted}
                />
              </TouchableOpacity>
            )}

            {onDelete && canDelete && (
              <TouchableOpacity
                style={styles.actionButton}
                onPress={handleDelete}
                accessibilityRole="button"
                accessibilityLabel="Delete account"
              >
                <Ionicons name="trash-outline" size={16} color={colors.error} />
              </TouchableOpacity>
            )}
          </View>
        </View>
      </View>
    </TouchableOpacity>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: {
      paddingLeft: theme.spacing.sm + theme.spacing.xs,
      paddingRight: theme.spacing.xs,
      paddingVertical: theme.spacing.sm + theme.spacing.xs,
    },
    activeContainer: {
      backgroundColor: theme.colors.primaryLight,
      borderLeftWidth: 3,
      borderLeftColor: theme.colors.primaryDark,
    },
    content: {
      flexDirection: 'row',
      alignItems: 'center',
    },
    wrappedContent: {
      flexWrap: 'wrap',
    },
    accountInfo: {
      flex: 1,
      marginLeft: theme.spacing.sm + 4,
      marginRight: theme.spacing.sm,
    },
    nameRow: {
      flexDirection: 'row',
      alignItems: 'center',
      marginBottom: theme.spacing.xs,
    },
    stackedName: {
      flexDirection: 'column',
      marginBottom: theme.spacing.xs,
    },
    wrappedName: {
      flex: 0,
    },
    stackedType: {
      alignSelf: 'flex-start',
      marginLeft: 0,
      maxWidth: '100%',
    },
    accountName: {
      fontSize: 16,
      fontWeight: '500',
      color: theme.colors.text,
      flex: 1,
    },
    activeText: {
      fontWeight: '600',
      color: theme.colors.primaryDark,
    },
    typeLabel: {
      maxWidth: '55%',
      fontSize: 11,
      fontWeight: '500',
      color: theme.colors.textMuted,
      backgroundColor: theme.colors.surface,
      paddingHorizontal: 6,
      paddingVertical: 2,
      borderRadius: theme.borderRadius.sm,
      marginLeft: theme.spacing.sm,
    },
    rekeyIconContainer: {
      marginLeft: 6,
      paddingHorizontal: theme.spacing.xs,
      paddingVertical: 2,
    },
    rekeyIcon: {
      opacity: 0.8,
    },
    accountAddress: {
      fontSize: 12,
      fontFamily: 'monospace',
      color: theme.colors.textMuted,
    },
    activeAddressText: {
      color: theme.colors.primaryDark,
    },
    balanceContainer: {
      alignItems: 'flex-end',
    },
    wrappedBalance: {
      ...WRAPPED_ROW_ITEM,
      width: '100%',
      marginTop: theme.spacing.xs,
    },
    balanceRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.spacing.xs,
    },
    balance: {
      flexShrink: 1,
      fontSize: 14,
      fontWeight: '500',
      color: theme.colors.success,
      marginBottom: theme.spacing.xs,
    },
    actions: {
      flexDirection: 'row',
      alignItems: 'center',
    },
    actionButton: {
      minWidth: 44,
      minHeight: 44,
      alignItems: 'center',
      justifyContent: 'center',
    },
    envoiName: {
      fontSize: 13,
      fontWeight: '500',
      color: theme.colors.primary,
      marginBottom: 2,
    },
    activeEnvoiName: {
      color: theme.colors.primaryDark,
    },
  });
