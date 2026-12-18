import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import {
  CUSTOM_NETWORK_COLOR,
  getNetworkConfig,
} from '@/services/network/config';
import { networkMarks, type Theme } from '@/constants/themes';
import { useEnlargedText } from '@/hooks/useEnlargedText';
import { useThemedStyles, useThemeColors } from '@/hooks/useThemedStyles';
import { useCurrentNetwork } from '@/store/networkStore';
import type { NetworkId } from '@/types/network';

/** A test network is marked amber whatever its own colour. */
export const TEST_NETWORK_COLOR = networkMarks.test;
/** A custom network is marked slate, with UNVERIFIED. */
export { CUSTOM_NETWORK_COLOR };
/**
 * UNVERIFIED's text and border on a dark theme: a lighter slate, so the tag
 * reads on the dark pill and rows (about 7:1). Its dot stays
 * CUSTOM_NETWORK_COLOR, and a light theme keeps that for the tag too.
 */
export const CUSTOM_NETWORK_TAG_COLOR_DARK = networkMarks.unverifiedDark;

/** The colour of the UNVERIFIED tag's text and border on `theme`. */
export function customNetworkTagColor(theme: Theme): string {
  return theme.mode === 'dark'
    ? CUSTOM_NETWORK_TAG_COLOR_DARK
    : CUSTOM_NETWORK_COLOR;
}

/**
 * The mark beside a network's name, and its colour: TESTNET in amber for a
 * test network, UNVERIFIED in slate for a custom one, none for a mainnet.
 */
export function networkMark(kind: 'mainnet' | 'testnet' | 'custom'): {
  label: string;
  color: string;
} | null {
  if (kind === 'testnet')
    return { label: 'TESTNET', color: TEST_NETWORK_COLOR };
  if (kind === 'custom')
    return { label: 'UNVERIFIED', color: CUSTOM_NETWORK_COLOR };
  return null;
}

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
 * Names a network: a colour dot and its name, amber with "TESTNET" for a test
 * network, slate with "UNVERIFIED" for a custom one. Not interactive;
 * NetworkPill wraps it to open the switcher. Compact, it shows the short name
 * (a custom network always does, so a truncated name never drops its
 * "(Unverified)"); the accessibility label always has the full name.
 */
export default function NetworkBadge({
  networkId,
  size = 'medium',
  showName = true,
  compact = false,
}: NetworkBadgeProps) {
  const themeColors = useThemeColors();
  const themed = useThemedStyles(createThemedStyles);
  const enlarged = useEnlargedText();
  const activeNetworkId = useCurrentNetwork();
  const config = getNetworkConfig(networkId ?? activeNetworkId);
  const mark = networkMark(config.kind);
  const color = mark ? mark.color : config.color;
  const small = compact || size === 'small';
  const shortName = compact || config.kind === 'custom';
  const isCustom = config.kind === 'custom';

  return (
    <View
      accessible
      accessibilityLabel={`Network: ${config.name}`}
      style={[
        styles.badge,
        small ? styles.badgeSmall : styles.badgeMedium,
        compact && styles.compact,
        enlarged && styles.badgeEnlarged,
        // Network colours are 6-digit hex: a light wash of the same colour.
        { borderColor: color, backgroundColor: `${color}1F` },
        isCustom && themed.customMarkBorder,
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
          {shortName ? config.shortName : config.name}
        </Text>
      )}
      {mark && (
        <Text
          style={[
            styles.testnet,
            small ? styles.textSmall : styles.textMedium,
            { color: themeColors.warning },
            isCustom && themed.customMarkText,
          ]}
        >
          {mark.label}
        </Text>
      )}
    </View>
  );
}

// UNVERIFIED's text and border follow the theme; the dot and wash don't.
const createThemedStyles = (theme: Theme) =>
  StyleSheet.create({
    customMarkText: { color: customNetworkTagColor(theme) },
    customMarkBorder: { borderColor: customNetworkTagColor(theme) },
  });

const styles = StyleSheet.create({
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    borderWidth: StyleSheet.hairlineWidth,
    gap: 4,
  },
  // Wider than its line, the badge truncates the name; the mark stays whole.
  compact: { flexShrink: 1, alignSelf: 'center' },
  badgeEnlarged: { maxWidth: '100%' },
  badgeSmall: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 20,
  },
  badgeMedium: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 24,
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
