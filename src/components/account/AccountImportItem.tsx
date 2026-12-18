import React, { useState } from 'react';
import { GlassSurface } from '@/components/common/GlassSurface';
import { View, Text, StyleSheet, TextInput } from 'react-native';
import { ThemedSwitch } from '@/components/common/ThemedSwitch';
import { Ionicons } from '@/components/common/Ionicons';
import { ScannedAccount } from '@/utils/accountQRParser';
import AccountAvatar from '@/components/account/AccountAvatar';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { useTheme } from '@/contexts/ThemeContext';
import { Theme } from '@/constants/themes';

interface AccountImportItemProps {
  account: ScannedAccount;
  isSelected: boolean;
  onToggleSelection: (accountId: string) => void;
  onNameChange: (accountId: string, name: string) => void;
}

export default function AccountImportItem({
  account,
  isSelected,
  onToggleSelection,
  onNameChange,
}: AccountImportItemProps) {
  const styles = useThemedStyles(createStyles);
  const { theme } = useTheme();
  const colors = createColors(theme);
  const [name, setName] = useState(account.name || '');

  const handleNameChange = (newName: string) => {
    setName(newName);
    onNameChange(account.id, newName);
  };

  const formatAddress = (address: string) => {
    if (!address) return 'Invalid Address';
    return `${address.slice(0, 6)}...${address.slice(-6)}`;
  };

  const getStatusColor = () => {
    if (!account.isValid) return colors.errorColor;
    if (account.isDuplicate) return colors.warningColor;
    if (account.isUpgrade) return colors.infoColor;
    return colors.successColor;
  };

  const getStatusIcon = () => {
    if (!account.isValid) return 'close-circle';
    if (account.isDuplicate) return 'warning';
    if (account.isUpgrade) return 'arrow-up-circle';
    return 'checkmark-circle';
  };

  const getStatusText = () => {
    if (!account.isValid) return account.errorMessage || 'Invalid';
    if (account.isDuplicate) return 'Already exists';
    if (account.isUpgrade) return 'Upgrade watch account';
    return 'Ready to import';
  };

  const getTypeIcon = () => {
    return account.type === 'standard' ? 'key' : 'eye';
  };

  const getTypeText = () => {
    return account.type === 'standard' ? 'Full Account' : 'Watch Account';
  };

  const canBeSelected =
    account.isValid && (!account.isDuplicate || account.isUpgrade);

  return (
    <GlassSurface
      noBlur
      level={2}
      style={[styles.container, !canBeSelected && styles.disabledContainer]}
    >
      {/* Main content row */}
      <View style={styles.mainRow}>
        {/* Avatar and basic info */}
        <View style={styles.accountInfo}>
          <AccountAvatar
            address={account.address}
            size={48}
            style={!canBeSelected ? styles.disabledAvatar : undefined}
          />
          <View style={styles.accountDetails}>
            <View style={styles.addressRow}>
              <Text
                style={[styles.address, !canBeSelected && styles.disabledText]}
              >
                {formatAddress(account.address)}
              </Text>
              <View
                style={[
                  styles.typeBadge,
                  {
                    backgroundColor:
                      account.type === 'standard'
                        ? theme.colors.infoLight
                        : theme.colors.successLight,
                  },
                ]}
              >
                <Ionicons
                  name={getTypeIcon()}
                  size={12}
                  color={
                    account.type === 'standard'
                      ? colors.infoColor
                      : colors.successColor
                  }
                />
                <Text
                  style={[
                    styles.typeText,
                    {
                      color:
                        account.type === 'standard'
                          ? colors.infoColor
                          : colors.successColor,
                    },
                  ]}
                >
                  {getTypeText()}
                </Text>
              </View>
            </View>

            {/* Status row */}
            <View style={styles.statusRow}>
              <Ionicons
                name={getStatusIcon()}
                size={14}
                color={getStatusColor()}
              />
              <Text style={[styles.statusText, { color: getStatusColor() }]}>
                {getStatusText()}
              </Text>
            </View>
          </View>
        </View>

        {/* Selection toggle. The row height lives on the wrapper: the iOS
            Switch paints its background over its whole frame. */}
        <View style={styles.toggleFrame}>
          <ThemedSwitch
            value={isSelected}
            onValueChange={() => onToggleSelection(account.id)}
            disabled={!canBeSelected}
            trackColor={{
              true: canBeSelected
                ? `${theme.colors.primary}80`
                : theme.colors.border,
            }}
          />
        </View>
      </View>

      {/* Name input (only show if selected and valid) */}
      {isSelected && canBeSelected && (
        <View style={styles.nameInputContainer}>
          <Text style={styles.nameLabel}>Account Name:</Text>
          <TextInput
            style={styles.nameInput}
            value={name}
            onChangeText={handleNameChange}
            placeholder="Enter account name"
            placeholderTextColor={colors.placeholderColor}
            maxLength={50}
          />
        </View>
      )}
    </GlassSurface>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: {
      borderRadius: theme.borderRadius.xl,
      marginBottom: theme.spacing.md,
      padding: theme.spacing.md,
    },
    disabledContainer: { borderWidth: 1, borderColor: theme.colors.border },
    toggleFrame: { minHeight: 44, justifyContent: 'center' },
    mainRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    accountInfo: {
      marginRight: theme.spacing.sm,
      flexDirection: 'row',
      alignItems: 'center',
      flex: 1,
    },
    disabledAvatar: {
      opacity: 0.5,
    },
    accountDetails: { marginLeft: theme.spacing.sm, flex: 1 },
    addressRow: {
      flexWrap: 'wrap',
      rowGap: theme.spacing.xs,
      flexDirection: 'row',
      alignItems: 'center',
      marginBottom: 6,
    },
    address: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      color: theme.colors.text,
      fontFamily: 'monospace',
      marginRight: theme.spacing.sm,
    },
    disabledText: {
      color: theme.colors.textMuted,
    },
    typeBadge: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: theme.spacing.sm,
      paddingVertical: 2,
      borderRadius: theme.borderRadius.lg,
    },
    typeText: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      marginLeft: theme.spacing.xs,
    },
    statusRow: {
      flexDirection: 'row',
      alignItems: 'center',
    },
    statusText: {
      flexShrink: 1,
      fontSize: theme.typography.body.fontSize,
      marginLeft: theme.spacing.xs,
      fontWeight: '500',
    },
    nameInputContainer: {
      marginTop: theme.spacing.md,
      paddingTop: theme.spacing.md,
      borderTopWidth: 1,
      borderTopColor: theme.colors.borderLight,
    },
    nameLabel: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      color: theme.colors.textSecondary,
      marginBottom: theme.spacing.sm,
    },
    nameInput: {
      minHeight: 48,
      borderWidth: 1,
      borderColor: theme.colors.inputBorder,
      borderRadius: theme.borderRadius.md,
      paddingHorizontal: theme.spacing.lg,
      paddingVertical: 10,
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.text,
      backgroundColor: theme.colors.inputBackground,
    },
  });

// Raw color strings kept out of StyleSheet.create (RN NamedStyles rejects
// string values); referenced directly as color props by consumers.
const createColors = (theme: Theme) => ({
  placeholderColor: theme.colors.placeholder,
  errorColor: theme.colors.error,
  warningColor: theme.colors.warning,
  successColor: theme.colors.success,
  infoColor: theme.colors.info,
});
