import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { GlassSurface } from '@/components/common/GlassSurface';
import { Ionicons } from '@/components/common/Ionicons';
import { Theme } from '@/constants/themes';
import { useThemedStyles, useThemeColors } from '@/hooks/useThemedStyles';
import { getNetworkConfig } from '@/services/network/config';
import {
  useCurrentNetwork,
  useNetworkStore,
  useSelectableNetworks,
} from '@/store/networkStore';
import type { NetworkId } from '@/types/network';
import { customNetworkTagColor, networkMark } from './NetworkBadge';

interface NetworkListProps {
  onSelect: (networkId: NetworkId) => void;
  /** While a switch is in flight no row can be chosen. */
  disabled?: boolean;
}

/**
 * The networks the person can switch to (built-ins, then custom networks
 * marked UNVERIFIED), one row each: its name and token, its
 * features, its health (neutral until checked), and the active one checked. The network pill's sheet
 * and Settings > Network both show this list.
 */
export default function NetworkList({
  onSelect,
  disabled = false,
}: NetworkListProps) {
  const styles = useThemedStyles(createStyles);
  const themeColors = useThemeColors();
  const selectableNetworks = useSelectableNetworks();
  const currentNetwork = useCurrentNetwork();
  const status = useNetworkStore((state) => state.status);

  return (
    <GlassSurface level={2} style={styles.list}>
      {selectableNetworks.map((networkId) => {
        const config = getNetworkConfig(networkId);
        const isSelected = networkId === currentNetwork;
        const mark = networkMark(config.kind);
        const health = status?.[networkId];
        // Every check stamps lastSync; until one has run the network is
        // unknown, not unhealthy, and its dot stays neutral.
        const isChecked = !!health && health.lastSync > 0;
        const isHealthy = !!health?.isConnected && !!health?.indexerHealth;
        const healthColor = !isChecked
          ? themeColors.textMuted
          : isHealthy
            ? themeColors.success
            : themeColors.error;
        return (
          <TouchableOpacity
            key={networkId}
            style={[styles.row, isSelected && styles.selectedRow]}
            onPress={() => onSelect(networkId)}
            disabled={isSelected || disabled}
            accessibilityRole="button"
            accessibilityLabel={config.name}
            accessibilityState={{ selected: isSelected, disabled }}
          >
            <View
              style={[
                styles.colorDot,
                { backgroundColor: mark ? mark.color : config.color },
              ]}
            />
            <View style={styles.info}>
              <View style={styles.nameRow}>
                <Text
                  style={[styles.name, isSelected && styles.selectedName]}
                  numberOfLines={1}
                >
                  {config.kind === 'custom' ? config.shortName : config.name}
                </Text>
                {mark && (
                  <Text
                    style={[
                      styles.testnetTag,
                      config.kind === 'custom' && styles.customTag,
                    ]}
                  >
                    {mark.label}
                  </Text>
                )}
              </View>
              <Text style={styles.currency}>
                {config.nativeTokenName} ({config.nativeToken})
              </Text>
              <View style={styles.features}>
                {config.capabilities.mimir && (
                  <Text style={styles.feature}>ARC-200</Text>
                )}
                {(config.capabilities.envoi || config.capabilities.names) && (
                  <Text style={styles.feature}>Names</Text>
                )}
                {config.capabilities.pricing && (
                  <Text style={styles.feature}>Pricing</Text>
                )}
              </View>
            </View>
            <View style={styles.status}>
              <View
                testID={`network-health-${networkId}`}
                style={[styles.healthDot, { backgroundColor: healthColor }]}
              />
              {isSelected && (
                <Ionicons
                  name="checkmark-circle"
                  size={24}
                  color={themeColors.primaryDark}
                />
              )}
            </View>
          </TouchableOpacity>
        );
      })}
    </GlassSurface>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    list: { borderRadius: theme.borderRadius.xl },
    row: {
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.colors.border,
      flexDirection: 'row',
      alignItems: 'center',
      padding: theme.spacing.md,
    },
    selectedRow: { backgroundColor: theme.colors.surfacePressed },
    colorDot: {
      width: 12,
      height: 12,
      borderRadius: 6,
      marginRight: 12,
    },
    info: {
      flex: 1,
    },
    nameRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      marginBottom: 2,
    },
    name: {
      fontSize: 16,
      fontWeight: '600',
      color: theme.colors.text,
      flexShrink: 1,
    },
    selectedName: {
      color: theme.colors.primaryDark,
    },
    testnetTag: {
      fontSize: 10,
      fontWeight: '700',
      color: theme.colors.text,
      backgroundColor: theme.colors.warningLight,
      paddingHorizontal: 6,
      paddingVertical: 2,
      borderRadius: 4,
      overflow: 'hidden',
    },
    // A lighter slate on a dark theme; the text stays theme text on a light one.
    customTag: {
      backgroundColor: theme.colors.surface,
      borderWidth: 1,
      borderColor: customNetworkTagColor(theme),
      ...(theme.mode === 'dark' && { color: customNetworkTagColor(theme) }),
    },
    currency: {
      fontSize: 14,
      color: theme.colors.textMuted,
      marginBottom: 8,
    },
    features: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 6,
    },
    feature: {
      ...theme.typography.caption,
      color: theme.colors.textSecondary,
      backgroundColor: theme.colors.surfaceVariant,
      paddingHorizontal: theme.spacing.sm,
      paddingVertical: 2,
      borderRadius: theme.borderRadius.pill,
      overflow: 'hidden',
    },
    status: {
      alignItems: 'center',
      gap: 8,
    },
    healthDot: {
      width: 8,
      height: 8,
      borderRadius: 4,
    },
  });
