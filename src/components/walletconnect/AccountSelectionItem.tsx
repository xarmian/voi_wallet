import React from 'react';
import { View, Text, StyleSheet, TouchableOpacity, Switch } from 'react-native';
import { AccountMetadata, AccountType } from '@/types/wallet';
import { useCurrentNetwork } from '@/store/networkStore';
import { useRekeyDisplayStatus } from '@/store/rekeyDisplayStatus';

import { truncateAddress } from '@/services/walletconnect/utils';
import { useTheme } from '@/contexts/ThemeContext';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { Theme } from '@/constants/themes';

const REKEYED_CHECKING = `${AccountType.REKEYED} (checking)`;

interface AccountSelectionItemProps {
  account: AccountMetadata;
  isSelected: boolean;
  onToggleSelection: (accountId: string) => void;
}

export default function AccountSelectionItem({
  account,
  isSelected,
  onToggleSelection,
}: AccountSelectionItemProps) {
  const { theme } = useTheme();
  const styles = useThemedStyles(createStyles);
  // TASK-458: label from the last refresh's display-only rekey status; the
  // stored type is the fallback only when that is unknown. Display only:
  // proposal eligibility reads chain (resolveProposalEligibility).
  const displayRekey = useRekeyDisplayStatus(
    account.address,
    useCurrentNetwork()
  );
  // A known self hides a stale REKEYED type, as the account list does. This
  // row never confirms custody, so a rekeyed label stays neutral (Codex pass
  // C #1).
  const typeLabel =
    displayRekey?.status === 'delegated'
      ? REKEYED_CHECKING
      : displayRekey?.status === 'self'
        ? account.type === AccountType.REKEYED
          ? ''
          : account.type
        : account.type === AccountType.REKEYED
          ? REKEYED_CHECKING
          : account.type;

  const handlePress = () => {
    onToggleSelection(account.id);
  };

  // The row is the one control screen readers reach, so it names the account
  // as shown (label, address, type) and carries the Switch's value; an
  // unlabelled account starts with the address, announced once.
  const shortAddress = truncateAddress(account.address);
  const rowLabel = [account.label, shortAddress, typeLabel]
    .filter(Boolean)
    .join(', ');

  return (
    <TouchableOpacity
      style={[styles.container, isSelected && styles.selectedContainer]}
      onPress={handlePress}
      activeOpacity={0.7}
      accessibilityRole="switch"
      accessibilityLabel={rowLabel}
      accessibilityState={{ checked: isSelected }}
    >
      <View style={styles.accountInfo}>
        <View
          style={[styles.accountColor, { backgroundColor: account.color }]}
        />
        <View style={styles.accountDetails}>
          <Text style={styles.accountLabel}>{account.label}</Text>
          <Text style={styles.accountAddress}>{shortAddress}</Text>
        </View>
        <Text style={styles.accountType}>{typeLabel}</Text>
      </View>

      {/* Hidden: the row above speaks and toggles for it. A sighted tap on
          the Switch still toggles through onValueChange. */}
      <Switch
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        value={isSelected}
        onValueChange={() => onToggleSelection(account.id)}
        trackColor={{
          false: theme.colors.border,
          true: theme.colors.primary,
        }}
        thumbColor={isSelected ? theme.colors.buttonText : theme.colors.surface}
      />
    </TouchableOpacity>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingVertical: 12,
      paddingHorizontal: 16,
      borderBottomWidth: 1,
      borderBottomColor: theme.colors.border,
      backgroundColor: theme.colors.surface,
    },
    selectedContainer: {
      backgroundColor: theme.colors.surface,
    },
    accountInfo: {
      flexDirection: 'row',
      alignItems: 'center',
      flex: 1,
      marginRight: 16,
    },
    accountColor: {
      width: 12,
      height: 12,
      borderRadius: 6,
      marginRight: 12,
    },
    accountDetails: {
      flex: 1,
    },
    accountLabel: {
      fontSize: 14,
      fontWeight: '500',
      color: theme.colors.text,
      marginBottom: 2,
    },
    accountAddress: {
      fontSize: 12,
      color: theme.colors.textMuted,
    },
    accountType: {
      fontSize: 11,
      color: theme.colors.primary,
      textTransform: 'uppercase',
      marginRight: 12,
    },
  });
