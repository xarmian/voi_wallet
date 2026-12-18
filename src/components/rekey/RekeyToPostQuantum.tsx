import React from 'react';
import { GlassSurface } from '@/components/common/GlassSurface';
import { StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@/components/common/Ionicons';
import { useThemedStyles, useThemeColors } from '@/hooks/useThemedStyles';
import { Theme } from '@/constants/themes';

/** What upgrading an account to its post-quantum key means, point by point. */
export const POST_QUANTUM_UPGRADE_POINTS = {
  phrase:
    'It signs with a post-quantum key made from the same recovery phrase. Your existing backup of that phrase is still enough.',
  olderWallets:
    "Older Voi Wallet versions, and wallets without post-quantum support, will show it as rekeyed and can't send from it.",
  fee: 'Each send costs 3x the network fee.',
  stops:
    "Swaps, claims and the airgap signer stop working for this account in this version. Many dApps don't support post-quantum accounts yet.",
  exposed:
    "If this phrase may have been exposed, don't upgrade: move the funds to a new account instead.",
} as const;

/** The confirmation shown before the upgrade starts. */
export const POST_QUANTUM_UPGRADE_CONFIRM_COPY = [
  'This account will sign with a post-quantum key made from the same recovery phrase. Your existing backup of that phrase is still enough.',
  `• ${POST_QUANTUM_UPGRADE_POINTS.olderWallets}`,
  `• ${POST_QUANTUM_UPGRADE_POINTS.fee}`,
  `• ${POST_QUANTUM_UPGRADE_POINTS.stops}`,
  POST_QUANTUM_UPGRADE_POINTS.exposed,
].join('\n\n');

export interface RekeyToPostQuantumProps {
  /** The network the rekey runs on, as shown to the user. */
  networkName: string;
}

const POINTS: { icon: string; text: string }[] = [
  { icon: 'key-outline', text: POST_QUANTUM_UPGRADE_POINTS.phrase },
  { icon: 'cash-outline', text: POST_QUANTUM_UPGRADE_POINTS.fee },
  { icon: 'time-outline', text: POST_QUANTUM_UPGRADE_POINTS.olderWallets },
  { icon: 'ban-outline', text: POST_QUANTUM_UPGRADE_POINTS.stops },
];

/**
 * The 'postquantum' rekey flow's panel: what the upgrade does, what it costs
 * and what stops working, and when not to do it. Presentational only; the
 * screen owns the confirmation and the request.
 */
const RekeyToPostQuantum: React.FC<RekeyToPostQuantumProps> = ({
  networkName,
}) => {
  const colors = useThemeColors();
  const styles = useThemedStyles(createStyles);

  return (
    <GlassSurface level={2} style={styles.container}>
      <View style={styles.headerRow}>
        <Ionicons
          name="shield-checkmark-outline"
          size={24}
          color={colors.primary}
        />
        <View style={styles.titleGroup}>
          <Text style={[styles.title, { color: colors.text }]}>
            Post-quantum key
          </Text>
          <Text style={[styles.subtitle, { color: colors.textSecondary }]}>
            The account keeps its address. Its new signing key is added to this
            wallet as its own account. Upgrading on {networkName}.
          </Text>
        </View>
      </View>

      <View style={styles.points}>
        {POINTS.map((point) => (
          <View key={point.icon} style={styles.pointRow}>
            <Ionicons
              name={point.icon}
              size={18}
              color={colors.textSecondary}
            />
            <Text style={[styles.pointText, { color: colors.text }]}>
              {point.text}
            </Text>
          </View>
        ))}
      </View>

      <View
        style={[
          styles.notice,
          {
            backgroundColor: colors.warningLight,
            borderColor: colors.warning,
          },
        ]}
      >
        <Ionicons name="warning-outline" size={18} color={colors.warning} />
        <Text style={[styles.noticeText, { color: colors.warning }]}>
          {POST_QUANTUM_UPGRADE_POINTS.exposed}
        </Text>
      </View>
    </GlassSurface>
  );
};

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: {
      padding: theme.spacing.md,
      gap: theme.spacing.md,
      borderRadius: theme.borderRadius.xl,
    },
    headerRow: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: theme.spacing.md,
    },
    titleGroup: {
      flex: 1,
      gap: theme.spacing.xs,
    },
    title: {
      fontSize: 18,
      fontWeight: '600',
    },
    subtitle: {
      fontSize: theme.typography.body.fontSize,
      lineHeight: theme.typography.body.lineHeight,
    },
    points: {
      gap: theme.spacing.md,
    },
    pointRow: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: theme.spacing.sm,
    },
    pointText: {
      flex: 1,
      fontSize: theme.typography.body.fontSize,
      lineHeight: theme.typography.body.lineHeight,
    },
    notice: {
      borderWidth: 2,
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: theme.spacing.sm,
      borderRadius: theme.borderRadius.lg,
      padding: theme.spacing.md,
    },
    noticeText: {
      flex: 1,
      fontSize: theme.typography.body.fontSize,
      lineHeight: theme.typography.body.lineHeight,
      fontWeight: '500',
    },
  });

export default RekeyToPostQuantum;
