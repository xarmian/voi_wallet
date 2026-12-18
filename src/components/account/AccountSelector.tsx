import React from 'react';
import { TouchableOpacity } from 'react-native';
import {
  HeaderSelector,
  selectorChromeWidth,
} from '@/components/common/HeaderSelector';
import { Ionicons } from '@/components/common/Ionicons';
import { useActiveAccount } from '@/store/walletStore';
import AccountAvatar from './AccountAvatar';
import { useTheme } from '@/contexts/ThemeContext';

const AVATAR_SIZE = 30;
export const ACCOUNT_SELECTOR_WIDTH = AVATAR_SIZE + selectorChromeWidth;

export default function AccountSelector({ onPress }: { onPress: () => void }) {
  const { theme } = useTheme();
  const activeAccount = useActiveAccount();

  return (
    <TouchableOpacity
      style={{ width: ACCOUNT_SELECTOR_WIDTH, minHeight: 44 }}
      onPress={onPress}
      activeOpacity={0.7}
      accessibilityRole="button"
      accessibilityLabel={
        activeAccount
          ? `Account selector. Current account: ${activeAccount.label || 'Account 1'}`
          : 'Account selector. No account'
      }
      accessibilityHint="Tap to switch accounts"
    >
      <HeaderSelector>
        {activeAccount ? (
          <AccountAvatar
            address={activeAccount.address}
            size={AVATAR_SIZE}
            showActiveIndicator={false}
            account={activeAccount}
            showRekeyIndicator={true}
          />
        ) : (
          <Ionicons
            name="person-circle-outline"
            size={AVATAR_SIZE}
            color={theme.colors.textSecondary}
          />
        )}
      </HeaderSelector>
    </TouchableOpacity>
  );
}
