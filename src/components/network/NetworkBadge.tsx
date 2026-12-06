import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { getNetworkConfig } from '@/services/network/config';
import { useThemeColors } from '@/hooks/useThemedStyles';
import { useCurrentNetwork } from '@/store/networkStore';
import type { NetworkId } from '@/types/network';

/** A test network is marked amber whatever its own colour. */
export const TEST_NETWORK_COLOR = '#F59E0B';

interface NetworkBadgeProps {
  /** The network to name; the active one by default. */
  networkId?: NetworkId;
  size?: 'small' | 'medium';
  /** False shows the dot alone (the label still names the network). */
  showName?: boolean;
  /**
   * For a screen header, where the title needs the room: the short name at
   * the small size (a test network keeps its TESTNET mark).
   */
  compact?: boolean;
}

/**
 * Names a network: a colour dot and its name, amber with "TESTNET" for a
 * network that isn't a mainnet. Not interactive; NetworkPill wraps it to
 * open the switcher. Compact, it shows the short name; the accessibility
 * label always has the full name.
 */
export default function NetworkBadge({
  networkId,
  size = 'medium',
  showName = true,
  compact = false,
}: NetworkBadgeProps) {
  const themeColors = useThemeColors();
  const activeNetworkId = useCurrentNetwork();
  const config = getNetworkConfig(networkId ?? activeNetworkId);
  const isTestNetwork = config.kind !== 'mainnet';
  const color = isTestNetwork ? TEST_NETWORK_COLOR : config.color;
  const small = compact || size === 'small';

  return (
    <View
      accessible
      accessibilityLabel={`Network: ${config.name}`}
      style={[
        styles.badge,
        small ? styles.badgeSmall : styles.badgeMedium,
        // Network colours are 6-digit hex: a light wash of the same colour.
        { borderColor: color, backgroundColor: `${color}1F` },
      ]}
    >
      <View
        style={[
          styles.dot,
          small ? styles.dotSmall : styles.dotMedium,
          { backgroundColor: color },
        ]}
      />
      {showName && (
        <Text
          style={[
            styles.name,
            small ? styles.textSmall : styles.textMedium,
            { color: themeColors.text },
          ]}
          numberOfLines={1}
        >
          {compact ? config.shortName : config.name}
        </Text>
      )}
      {isTestNetwork && (
        <Text
          style={[
            styles.testnet,
            small ? styles.textSmall : styles.textMedium,
            { color },
          ]}
        >
          TESTNET
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    borderWidth: 1,
    gap: 4,
  },
  badgeSmall: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 8,
  },
  badgeMedium: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 12,
  },
  dot: {},
  dotSmall: { width: 6, height: 6, borderRadius: 3 },
  dotMedium: { width: 8, height: 8, borderRadius: 4 },
  name: {
    fontWeight: '600',
    flexShrink: 1,
  },
  testnet: {
    fontWeight: '700',
  },
  textSmall: { fontSize: 10 },
  textMedium: { fontSize: 12 },
});
