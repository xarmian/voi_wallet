import React from 'react';
import { View, Text, StyleSheet, TouchableOpacity } from 'react-native';
import { useCurrentNetworkConfig } from '@/store/networkStore';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { Theme } from '@/constants/themes';

interface NetworkIndicatorProps {
  onPress?: () => void;
  showName?: boolean;
  size?: 'small' | 'medium' | 'large';
}

export default function NetworkIndicator({
  onPress,
  showName = true,
  size = 'medium',
}: NetworkIndicatorProps) {
  const networkConfig = useCurrentNetworkConfig();
  const styles = useThemedStyles(createStyles);

  const sizeStyles = {
    small: {
      pill: { paddingHorizontal: 4, paddingVertical: 2, borderRadius: 8 },
      text: { fontSize: 9 },
    },
    medium: {
      pill: { paddingHorizontal: 6, paddingVertical: 2, borderRadius: 10 },
      text: { fontSize: 10 },
    },
    large: {
      pill: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 12 },
      text: { fontSize: 11 },
    },
  }[size];

  const Container = onPress ? TouchableOpacity : View;

  // The active network, as a pill
  const shortName = networkConfig.name
    .replace(' Network', '')
    .replace(' Mainnet', '')
    .replace(' Testnet', '')
    .trim();

  return (
    <Container style={styles.container} onPress={onPress} disabled={!onPress}>
      <View
        style={[
          styles.networkPill,
          sizeStyles.pill,
          { backgroundColor: networkConfig.color },
        ]}
      >
        {showName && (
          <Text style={[styles.pillText, sizeStyles.text]}>{shortName}</Text>
        )}
      </View>
    </Container>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: {
      flexDirection: 'row',
      alignItems: 'center',
    },
    networkPill: {
      // Size and color set dynamically
    },
    // Fixed white ink: pills are filled with the network's brand colour.
    pillText: {
      color: '#FFFFFF',
      fontWeight: '600',
      textTransform: 'uppercase',
    },
  });
