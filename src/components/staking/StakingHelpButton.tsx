/**
 * The header button that opens About staking, for a staking screen's
 * UniversalHeader rightAction.
 */
import React from 'react';
import { TouchableOpacity } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { Ionicons } from '@/components/common/Ionicons';
import { useTheme } from '@/contexts/ThemeContext';
import type { WalletStackParamList } from '@/navigation/AppNavigator';

export function StakingHelpButton() {
  const { theme } = useTheme();
  const navigation =
    useNavigation<NativeStackNavigationProp<WalletStackParamList>>();
  return (
    <TouchableOpacity
      style={{
        minWidth: 44,
        minHeight: 44,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: theme.glassLevels[2].fill,
        borderRadius: theme.borderRadius.pill,
        borderWidth: 1,
        borderColor: theme.glassLevels[2].border,
        borderTopColor: theme.glassLevels[2].highlight,
      }}
      onPress={() => navigation.navigate('StakingHelp')}
      hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
      accessibilityRole="button"
      accessibilityLabel="About staking"
    >
      <Ionicons
        name="help-circle-outline"
        size={26}
        color={theme.colors.primaryDark}
      />
    </TouchableOpacity>
  );
}
