import React, { useState } from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { GlassSheet } from '@/components/common/GlassSheet';
import { Ionicons } from '@/components/common/Ionicons';
import { Theme } from '@/constants/themes';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { ClaimableItem } from '@/types/claimable';
import { copyToClipboard } from '@/utils/clipboard';
import { UNKNOWN_AMOUNT_TEXT } from '@/utils/unresolvedAssets';
import { formatTokenAmount } from './formatTokenAmount';

interface InsufficientClaimSheetProps {
  /** The token to explain, or null to close the sheet. */
  item: ClaimableItem | null;
  onClose: () => void;
}

/** Why a token whose owner no longer holds enough of it can't be claimed. */
export default function InsufficientClaimSheet({
  item,
  onClose,
}: InsufficientClaimSheetProps) {
  const styles = useThemedStyles(createStyles);
  // The last item stays on the sheet while it slides out.
  const [shown, setShown] = useState(item);
  if (item && item !== shown) setShown(item);
  if (!shown) return null;

  const { owner, ownerEnvoiName, tokenDecimals, tokenName, tokenSymbol } =
    shown;
  const amountText = (amount: bigint) =>
    tokenDecimals === undefined
      ? UNKNOWN_AMOUNT_TEXT
      : `${formatTokenAmount(amount, tokenDecimals)} ${tokenSymbol}`;
  const rows = [
    ['Token', `${tokenName} (${tokenSymbol})`],
    ['Approved for you', amountText(shown.amount)],
    ['Account holds', amountText(shown.ownerBalance)],
  ];

  return (
    <GlassSheet
      visible={item !== null}
      onClose={onClose}
      onLink={onClose}
      title="Can't Be Claimed Yet"
      scrollable
    >
      <Text style={styles.message}>
        {`${ownerEnvoiName || 'Another account'} approved you to take this token from their account, but that account no longer holds enough of it, so there is nothing to claim right now.`}
      </Text>
      <View style={styles.details}>
        {rows.map(([label, value]) => (
          <View key={label}>
            <Text style={styles.label}>{label}</Text>
            <Text style={styles.value}>{value}</Text>
          </View>
        ))}
        <View>
          <Text style={styles.label}>Account</Text>
          {!!ownerEnvoiName && (
            <Text style={styles.value}>{ownerEnvoiName}</Text>
          )}
          <TouchableOpacity
            style={styles.copy}
            onPress={() =>
              void copyToClipboard(owner, 'Address copied to clipboard')
            }
            accessibilityRole="button"
            accessibilityLabel={`Copy address ${owner}`}
          >
            <Text style={styles.address}>{owner}</Text>
            <Ionicons
              name="copy-outline"
              size={20}
              color={styles.copyIcon.color}
            />
          </TouchableOpacity>
        </View>
      </View>
      <Text style={styles.message}>
        {`You don't need to do anything. If the account is topped up, the token shows up here to claim.`}
      </Text>
    </GlassSheet>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    message: {
      fontSize: 15,
      lineHeight: 22,
      color: theme.colors.text,
    },
    details: {
      gap: theme.spacing.md,
      marginVertical: theme.spacing.md,
      padding: theme.spacing.md,
      borderRadius: theme.borderRadius.md,
      backgroundColor: theme.colors.surfaceAlt,
    },
    label: {
      fontSize: 13,
      color: theme.colors.textSecondary,
      marginBottom: 2,
    },
    value: {
      fontSize: 16,
      fontWeight: '600',
      color: theme.colors.text,
    },
    copy: {
      minHeight: 44,
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.spacing.sm,
    },
    address: {
      flex: 1,
      fontSize: 14,
      lineHeight: 20,
      color: theme.colors.text,
    },
    copyIcon: { color: theme.colors.primaryDark },
  });
