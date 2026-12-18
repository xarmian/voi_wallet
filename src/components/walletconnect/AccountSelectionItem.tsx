import { GlassSurface } from '@/components/common/GlassSurface';
import React from 'react';
import { View, Text, StyleSheet, TouchableOpacity, Switch } from 'react-native';
import { AccountMetadata, AccountType } from '@/types/wallet';
import type { NetworkId } from '@/types/network';
import { useCurrentNetwork } from '@/store/networkStore';
import {
  useRekeyDisplayStatuses,
  type RekeyDisplayEntry,
} from '@/store/rekeyDisplayStatus';
import { getNetworkConfig } from '@/services/network/config';

import { truncateAddress } from '@/services/walletconnect/utils';
import { useTheme } from '@/contexts/ThemeContext';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { Theme } from '@/constants/themes';

const REKEYED_CHECKING = `${AccountType.REKEYED} (checking)`;

interface AccountSelectionItemProps {
  account: AccountMetadata;
  isSelected: boolean;
  onToggleSelection: (accountId: string) => void;
  /** The networks the session asks for, one label each; default the active one. */
  networkIds?: NetworkId[];
}

// A known self hides a stale REKEYED type, as the account list does. This row
// never confirms custody, so a rekeyed label stays neutral (Codex pass C #1).
function typeLabelFor(
  account: AccountMetadata,
  displayRekey: RekeyDisplayEntry | undefined
): string {
  return displayRekey?.status === 'delegated'
    ? REKEYED_CHECKING
    : displayRekey?.status === 'self'
      ? account.type === AccountType.REKEYED
        ? ''
        : account.type
      : account.type === AccountType.REKEYED
        ? REKEYED_CHECKING
        : account.type;
}

export default function AccountSelectionItem({
  account,
  isSelected,
  onToggleSelection,
  networkIds,
}: AccountSelectionItemProps) {
  const { theme } = useTheme();
  const styles = useThemedStyles(createStyles);
  // TASK-458: label from the last refresh's display-only rekey status; the
  // stored type is the fallback only when that is unknown. Display only:
  // proposal eligibility reads chain (resolveProposalEligibility). Each
  // requested network is read on its own: rekey state differs per network.
  const activeNetwork = useCurrentNetwork();
  const networks = networkIds?.length ? networkIds : [activeNetwork];
  const displayRekeys = useRekeyDisplayStatuses(account.address, networks);
  const typeLabels =
    networks.length === 1
      ? [typeLabelFor(account, displayRekeys[0])]
      : networks.map((networkId, index) => {
          const label = typeLabelFor(account, displayRekeys[index]);
          return label ? `${getNetworkConfig(networkId).name}: ${label}` : '';
        });

  const handlePress = () => {
    onToggleSelection(account.id);
  };

  // The row is the one control screen readers reach, so it names the account
  // as shown (label, address, type) and carries the Switch's value; an
  // unlabelled account starts with the address, announced once.
  const shortAddress = truncateAddress(account.address);
  const rowLabel = [account.label, shortAddress, ...typeLabels]
    .filter(Boolean)
    .join(', ');

  return (
    <GlassSurface level={2} noBlur style={styles.row}>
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
            {/* Several labels go under the address: in a column of their own
              they would take the width the name needs. */}
            {networks.length > 1 &&
              typeLabels.map((label, index) =>
                label ? (
                  <Text
                    key={networks[index]}
                    style={[styles.accountType, styles.accountTypeBelow]}
                  >
                    {label}
                  </Text>
                ) : null
              )}
          </View>
          {networks.length === 1 && (
            <View>
              <Text style={styles.accountType}>{typeLabels[0]}</Text>
            </View>
          )}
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
          thumbColor={theme.colors.buttonText}
        />
      </TouchableOpacity>
    </GlassSurface>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    row: {
      marginHorizontal: 8,
      marginBottom: 8,
      borderRadius: theme.borderRadius.lg,
    },
    container: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingVertical: 12,
      paddingHorizontal: 12,
    },
    selectedContainer: {
      backgroundColor: theme.colors.primaryLight,
      borderLeftWidth: 3,
      borderLeftColor: theme.colors.primaryDark,
      paddingLeft: 9,
    },
    accountInfo: {
      flexDirection: 'row',
      alignItems: 'center',
      flex: 1,
      marginRight: 8,
      flexWrap: 'wrap',
      rowGap: 4,
    },
    accountColor: {
      width: 12,
      height: 12,
      borderRadius: 6,
      marginRight: 12,
    },
    accountDetails: {
      flex: 1,
      minWidth: 130,
    },
    accountLabel: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '500',
      color: theme.colors.text,
      marginBottom: 2,
    },
    accountAddress: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
    },
    accountType: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.primaryDark,
      marginRight: 4,
      flexShrink: 1,
      textTransform: 'uppercase',
    },
    accountTypeBelow: {
      marginTop: 2,
      marginRight: 0,
    },
  });
