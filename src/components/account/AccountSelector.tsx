import React from 'react';
import { View, TouchableOpacity, StyleSheet } from 'react-native';
import { Ionicons } from '@/components/common/Ionicons';
import { useActiveAccount } from '@/store/walletStore';
import AccountAvatar from './AccountAvatar';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { useTheme } from '@/contexts/ThemeContext';
import { Theme } from '@/constants/themes';

/**
 * The header's account selector is the avatar and a chevron, in this fixed
 * width on every screen (padding 2x8, avatar 24, gap 4, chevron 14), so its
 * size never depends on the account's name or address.
 */
export const ACCOUNT_SELECTOR_WIDTH = 58;

const AVATAR_SIZE = 24;
const CHEVRON_SIZE = 14;

// The selector is 36 pt tall to fit the header row; the slop takes its tap
// target to 44 pt without changing the layout.
const HIT_SLOP = { top: 4, bottom: 4 };

interface AccountSelectorProps {
  onPress: () => void;
}

export default function AccountSelector({ onPress }: AccountSelectorProps) {
  const styles = useThemedStyles(createStyles);
  const { theme } = useTheme();
  const colors = createColors(theme);
  const activeAccount = useActiveAccount();

  const chevron = (
    <Ionicons
      name="chevron-down"
      size={CHEVRON_SIZE}
      color={colors.chevronColor}
      style={styles.chevron}
    />
  );

  if (!activeAccount) {
    return (
      <TouchableOpacity
        style={styles.container}
        onPress={onPress}
        hitSlop={HIT_SLOP}
        activeOpacity={0.7}
        accessible={true}
        accessibilityRole="button"
        accessibilityLabel="Account selector. No account"
        accessibilityHint="Tap to switch accounts"
      >
        <View style={styles.content}>
          <Ionicons
            name="person-circle-outline"
            size={AVATAR_SIZE}
            color={colors.chevronColor}
          />
          {chevron}
        </View>
      </TouchableOpacity>
    );
  }

  return (
    <TouchableOpacity
      style={styles.container}
      onPress={onPress}
      hitSlop={HIT_SLOP}
      activeOpacity={0.7}
      accessible={true}
      accessibilityRole="button"
      accessibilityLabel={`Account selector. Current account: ${activeAccount.label || 'Account 1'}`}
      accessibilityHint="Tap to switch accounts"
    >
      <View style={styles.content}>
        <AccountAvatar
          address={activeAccount.address}
          size={AVATAR_SIZE}
          showActiveIndicator={false}
          account={activeAccount}
          showRekeyIndicator={true}
        />
        {chevron}
      </View>
    </TouchableOpacity>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: {
      width: ACCOUNT_SELECTOR_WIDTH,
      backgroundColor: theme.glassLevels[1].fill,
      borderTopWidth: 1,
      borderTopColor: theme.glassLevels[1].highlight,
      borderRadius: theme.borderRadius.pill,
      ...theme.shadows.sm,
      paddingHorizontal: theme.spacing.sm,
      paddingVertical: theme.spacing.xs,
      minHeight: 36,
      justifyContent: 'center',
    },
    content: {
      flexDirection: 'row',
      alignItems: 'center',
    },
    chevron: {
      marginLeft: theme.spacing.xs,
    },
  });

// Raw color string kept out of StyleSheet.create (RN NamedStyles rejects
// string values); referenced directly as a color prop.
const createColors = (theme: Theme) => ({
  chevronColor: theme.colors.textSecondary,
});
