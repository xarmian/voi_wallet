import React, { memo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { GlassCard } from '@/components/common/GlassCard';
import { GlassButton } from '@/components/common/GlassButton';
import { WRAPPED_ROW_ITEM, useEnlargedText } from '@/hooks/useEnlargedText';
import { useCardWordFit } from './useCardWordFit';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { Theme } from '@/constants/themes';
import type { RewardsFigure } from '@/services/reti/history';
import { StakingBadge } from './StakingBadge';
import { formatBaseUnits } from './format';
import type { StakeGroup, StakePool } from './stakeGroups';

interface StakeGroupCardProps {
  group: StakeGroup;
  name?: string;
  nativeToken: string;
  /** The reward token's unit and decimals, when it has one and they're known. */
  rewardToken?: { unit: string; decimals: number } | null;
  locale?: string;
  onPress: (validatorId: bigint) => void;
  /** Withdraw from one pool; no button without it. */
  onWithdraw?: (pool: StakePool) => void;
  /**
   * Claim one pool's pending reward token; no button without it, nor for a
   * validator without a reward token or a pool with none pending.
   */
  onClaim?: (pool: StakePool) => void;
}

export function rewardsText(
  rewards: RewardsFigure,
  nativeToken: string,
  locale?: string
): { value: string; note?: string } {
  switch (rewards.kind) {
    case 'history':
      return {
        value: `${formatBaseUnits(rewards.amount, 6, 6, locale)} ${nativeToken}`,
      };
    case 'reportedByPool':
      return {
        value: `${formatBaseUnits(rewards.amount, 6, 6, locale)} ${nativeToken}`,
        note: 'reported by pool',
      };
    case 'updating':
      return { value: 'Updating…' };
    default:
      return { value: '—', note: 'History unavailable' };
  }
}

/** One validator's stakes: total, rewards, reward token and each pool. */
export const StakeGroupCard = memo(function StakeGroupCard({
  group,
  name,
  nativeToken,
  rewardToken,
  locale,
  onPress,
  onWithdraw,
  onClaim,
}: StakeGroupCardProps) {
  const styles = useThemedStyles(createStyles);
  const wordFit = useCardWordFit();
  const title = name ?? `Validator #${group.validatorId}`;
  const staked = `${formatBaseUnits(group.staked, 6, 6, locale)} ${nativeToken}`;
  const rewards = rewardsText(group.rewards, nativeToken, locale);
  const hasRewardToken = group.validator.config.rewardTokenId !== 0n;
  // The pending reward token as its row shows it; null without a reward token.
  const pending = !hasRewardToken
    ? null
    : rewardToken
      ? `${formatBaseUnits(group.rewardTokenBalance, rewardToken.decimals, rewardToken.decimals, locale)} ${rewardToken.unit}`
      : `${group.rewardTokenBalance.toString()} base units`;
  const label =
    `${title}, staked ${staked}, rewards ${rewards.value}` +
    (rewards.note ? `, ${rewards.note}` : '') +
    (pending !== null ? `, pending reward token ${pending}` : '');
  // Only the header is the card's button: the pool lines sit beside it, so a
  // screen reader reaches each pool's Claim and Withdraw on their own.
  return (
    <GlassCard variant="light" padding="md" style={styles.card}>
      <Pressable
        onPress={() => onPress(group.validatorId)}
        accessibilityRole="button"
        accessibilityLabel={label}
        testID={`stake-group-${group.validatorId}`}
        style={({ pressed }) => (pressed ? styles.headerPressed : undefined)}
      >
        <Text style={styles.title} numberOfLines={1} ellipsizeMode="middle">
          {title}
        </Text>
        <View style={styles.row}>
          <Text style={styles.label}>Staked</Text>
          <Text
            style={styles.value}
            maxFontSizeMultiplier={wordFit(staked, 14)}
          >
            {staked}
            {group.partial ? ' +' : ''}
          </Text>
        </View>
        <View style={styles.row}>
          <Text style={styles.label}>Rewards</Text>
          <View style={styles.valueColumn}>
            <Text
              style={styles.value}
              maxFontSizeMultiplier={wordFit(rewards.value, 14)}
            >
              {rewards.value}
            </Text>
            {rewards.note ? (
              <Text style={styles.note}>{rewards.note}</Text>
            ) : null}
          </View>
        </View>
        {pending !== null && (
          <View style={styles.row}>
            <Text style={styles.label}>Pending reward token</Text>
            <Text
              style={styles.value}
              maxFontSizeMultiplier={wordFit(pending, 14)}
            >
              {pending}
            </Text>
          </View>
        )}
      </Pressable>
      {group.pools.map((pool) => (
        <PoolLine
          key={pool.key.poolAppId.toString()}
          pool={pool}
          nativeToken={nativeToken}
          locale={locale}
          onWithdraw={onWithdraw}
          onClaim={hasRewardToken ? onClaim : undefined}
        />
      ))}
    </GlassCard>
  );
});

function PoolLine({
  pool,
  nativeToken,
  locale,
  onWithdraw,
  onClaim,
}: {
  pool: StakePool;
  nativeToken: string;
  locale?: string;
  onWithdraw?: (pool: StakePool) => void;
  /** Given only when the validator has a reward token. */
  onClaim?: (pool: StakePool) => void;
}) {
  const styles = useThemedStyles(createStyles);
  const enlarged = useEnlargedText();
  const wordFit = useCardWordFit();
  const balance = pool.info
    ? `${formatBaseUnits(pool.info.balance, 6, 6, locale)} ${nativeToken}`
    : "Couldn't read this pool";
  return (
    <View style={styles.pool}>
      <View style={[styles.poolHeader, enlarged && styles.poolHeaderWrapped]}>
        <Text
          style={[styles.poolTitle, enlarged ? WRAPPED_ROW_ITEM : styles.fill]}
        >
          Pool {pool.key.poolId.toString()} · app{' '}
          {pool.key.poolAppId.toString()}
        </Text>
        <StakingBadge label="Verified" tone="success" />
      </View>
      <View style={styles.poolFooter}>
        <Text
          style={styles.poolValue}
          maxFontSizeMultiplier={wordFit(balance, 14)}
        >
          {balance}
        </Text>
        <View style={styles.poolActions}>
          {onClaim && pool.info && pool.info.rewardTokenBalance > 0n && (
            <GlassButton
              label="Claim"
              size="sm"
              variant="secondary"
              onPress={() => onClaim(pool)}
              accessibilityLabel={`Claim reward token from pool ${pool.key.poolId}`}
              testID={`claim-pool-${pool.key.poolAppId}`}
            />
          )}
          {onWithdraw && pool.info && pool.info.balance > 0n && (
            <GlassButton
              label="Withdraw"
              size="sm"
              variant="secondary"
              onPress={() => onWithdraw(pool)}
              accessibilityLabel={`Withdraw from pool ${pool.key.poolId}`}
              testID={`withdraw-pool-${pool.key.poolAppId}`}
            />
          )}
        </View>
      </View>
    </View>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    card: { marginBottom: theme.spacing.sm },
    headerPressed: { opacity: 0.7 },
    title: {
      fontSize: 16,
      fontWeight: '600',
      color: theme.colors.text,
      marginBottom: 6,
    },
    // At large text sizes a value that doesn't fit beside its label wraps to
    // its own line under it, still right-aligned, instead of shrinking away.
    row: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      justifyContent: 'space-between',
      alignItems: 'flex-start',
      marginTop: 4,
      gap: 12,
    },
    label: { flexShrink: 1, fontSize: 13, color: theme.colors.textSecondary },
    valueColumn: { alignItems: 'flex-end', flexGrow: 1, flexShrink: 1 },
    value: {
      flexGrow: 1,
      flexShrink: 1,
      fontSize: 14,
      fontWeight: '600',
      color: theme.colors.text,
      textAlign: 'right',
    },
    note: { fontSize: 11, color: theme.colors.textMuted },
    pool: {
      marginTop: 10,
      paddingTop: 8,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.colors.border,
    },
    poolHeader: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    // Above the default text size the badge moves below a title it doesn't
    // fit beside, so the app id stays whole.
    poolHeaderWrapped: { flexWrap: 'wrap' },
    poolTitle: { fontSize: 13, color: theme.colors.textSecondary },
    fill: { flex: 1 },
    poolValue: {
      flexShrink: 1,
      fontSize: 14,
      color: theme.colors.text,
      marginTop: 2,
    },
    poolFooter: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 8,
    },
    // At large text sizes the buttons wrap under the balance and each other.
    poolActions: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      justifyContent: 'flex-end',
      gap: 8,
      marginLeft: 'auto',
    },
  });
