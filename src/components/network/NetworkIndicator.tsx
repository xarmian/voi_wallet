import React from 'react';
import { TouchableOpacity, View } from 'react-native';
import NetworkBadge from './NetworkBadge';

interface NetworkIndicatorProps {
  onPress?: () => void;
  showName?: boolean;
  size?: 'small' | 'medium' | 'large';
}

/** The active network's badge, pressable when given onPress. */
export default function NetworkIndicator({
  onPress,
  showName = true,
  size = 'medium',
}: NetworkIndicatorProps) {
  const badge = (
    <NetworkBadge
      size={size === 'small' ? 'small' : 'medium'}
      showName={showName}
    />
  );
  if (!onPress) return <View>{badge}</View>;
  return (
    <TouchableOpacity
      style={{ minWidth: 44, minHeight: 44, justifyContent: 'center' }}
      onPress={onPress}
      accessibilityRole="button"
    >
      {badge}
    </TouchableOpacity>
  );
}
