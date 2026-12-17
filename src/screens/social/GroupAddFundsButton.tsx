import React from 'react';
import { useNavigation } from '@react-navigation/native';
import type { BottomTabNavigationProp } from '@react-navigation/bottom-tabs';
import { GlassButton } from '@/components/common/GlassButton';
import type { MainTabParamList } from '@/navigation/AppNavigator';
import type { GroupNavigation } from './GroupRoute';

export function GroupAddFundsButton({ group }: { group: string }) {
  const navigation = useNavigation<GroupNavigation>();
  return (
    <GlassButton
      label="Add funds"
      icon="add"
      variant="secondary"
      onPress={() =>
        navigation
          .getParent<BottomTabNavigationProp<MainTabParamList>>()
          .navigate('Home', {
            screen: 'Send',
            params: { recipient: group },
            initial: false,
          })
      }
    />
  );
}
