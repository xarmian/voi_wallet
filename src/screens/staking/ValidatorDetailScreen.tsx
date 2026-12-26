import { useTabBarLayout } from '@/components/navigation/TabBarInsets';
/**
 * One Réti validator: commission, epoch, limits, pools, saturation, APY,
 * payout health, reward token, entry requirement, sunset and this account's
 * stake here, and the way in to staking with it (disabled, with the reason,
 * when a stake would be refused).
 */
import { NoticeSurface } from '@/components/common/NoticeSurface';
import Animated from 'react-native-reanimated';
import { useHeaderFrost } from '@/hooks/useHeaderFrost';
import React, { useCallback, useEffect, useMemo } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  useFocusEffect,
  useNavigation,
  useRoute,
  type RouteProp,
} from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { NFTBackground } from '@/components/common/NFTBackground';
import UniversalHeader from '@/components/common/UniversalHeader';
import { GlassCard } from '@/components/common/GlassCard';
import { GlassButton } from '@/components/common/GlassButton';
import { ListEmptyState } from '@/components/common/ListEmptyState';
import { CapabilityGate } from '@/components/network/CapabilityGate';
import { SaturationBar } from '@/components/staking/SaturationBar';
import { stakeBlockText } from '@/components/staking/stakeFlow';
import {
  SummaryRow,
  useSignerCheck,
} from '@/components/staking/StakingFlowParts';
import { StakingBadge } from '@/components/staking/StakingBadge';
import {
  formatBaseUnits,
  formatBps,
  formatCommission,
  toSeconds,
} from '@/components/staking/format';
import {
  useAssetUnit,
  useGatingEligibility,
  type Eligibility,
} from '@/components/staking/hooks';
import {
  ROW_ITEM,
  WRAPPED_ROW_ITEM,
  useEnlargedText,
} from '@/hooks/useEnlargedText';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { useTheme } from '@/contexts/ThemeContext';
import { Theme } from '@/constants/themes';
import type { WalletStackParamList } from '@/navigation/AppNavigator';
import { HIGH_COMMISSION } from '@/services/reti/abi';
import type { Validator } from '@/services/reti/decode';
import { parseValidatorReference } from '@/services/reti/links';
import {
  apyBps,
  gatingRequirement,
  maxStakePerPool,
  payoutsStalled,
  saturationBps,
  stakeCheck,
  type GatingRequirement,
} from '@/services/reti/rules';
import { verifyPool } from '@/services/reti/verify';
import { useIsStakingEnabled } from '@/store/experimentalStore';
import { useCurrentNetworkConfig } from '@/store/networkStore';
import {
  useStakesFor,
  useStakingConstraints,
  useStakingListFetchedAt,
  useStakingListRound,
  useStakingListStatus,
  useStakingLookups,
  useStakingNfdNames,
  useStakingPoolStates,
  useStakingStore,
  useStakingValidators,
} from '@/store/stakingStore';
import { useActiveAccount } from '@/store/walletStore';
import { resolveLocale } from '@/utils/formatting';
import { truncateAddress } from '@/utils/truncateAddress';

type Nav = NativeStackNavigationProp<WalletStackParamList, 'ValidatorDetail'>;
type Route = RouteProp<WalletStackParamList, 'ValidatorDetail'>;

/** The latest moment a Date can hold, in seconds (8.64e15 ms). */
const MAX_DATE_SECONDS = 8_640_000_000_000n;

export default function ValidatorDetailScreen() {
  const navigation = useNavigation<Nav>();
  // Staking is an experimental feature: leave while its setting is off,
  // outside the network gates so it also applies while one is showing.
  const stakingEnabled = useIsStakingEnabled();
  useEffect(() => {
    if (!stakingEnabled) navigation.goBack();
  }, [stakingEnabled, navigation]);
  return (
    <CapabilityGate capability="reti" title="Validator">
      <ValidatorDetail />
    </CapabilityGate>
  );
}

function ValidatorDetail() {
  const tabBar = useTabBarLayout();
  const styles = useThemedStyles(createStyles);
  const { scrollY, onScroll } = useHeaderFrost();
  const { theme } = useTheme();
  const navigation = useNavigation<Nav>();
  const route = useRoute<Route>();
  const id = parseValidatorReference(route.params.validatorId);
  const validators = useStakingValidators();
  const lookups = useStakingLookups();
  const listStatus = useStakingListStatus();
  const names = useStakingNfdNames();
  const loadValidators = useStakingStore((s) => s.loadValidators);
  const lookupValidator = useStakingStore((s) => s.lookupValidator);
  const loadNfdNames = useStakingStore((s) => s.loadNfdNames);

  const fromList =
    id === null ? undefined : validators.find((v) => v.id === id);
  const lookup = id === null ? undefined : lookups[id.toString()];
  const validator =
    fromList ?? (lookup?.status === 'found' ? lookup.validator : undefined);

  useFocusEffect(
    useCallback(() => {
      void loadValidators();
    }, [loadValidators])
  );
  useEffect(() => {
    if (id !== null && !fromList && listStatus === 'ready')
      void lookupValidator(id);
  }, [id, fromList, listStatus, lookupValidator]);
  useEffect(() => {
    if (validator)
      void loadNfdNames([
        { validatorId: validator.id, nfdAppId: validator.config.nfdForInfo },
      ]);
  }, [validator, loadNfdNames]);

  const name = validator ? names[validator.id.toString()] : undefined;
  const title = name ?? (id !== null ? `Validator #${id}` : 'Validator');

  let body: React.ReactNode;
  if (id === null || lookup?.status === 'missing') {
    body = (
      <ListEmptyState
        style={tabBar.aboveBar}
        icon="help-circle-outline"
        title={
          id === null
            ? 'Not a validator id'
            : `No validator #${id} in the Réti registry`
        }
      />
    );
  } else if (!validator) {
    body = (
      <View style={[styles.loading, tabBar.aboveBar]}>
        <ActivityIndicator color={theme.colors.primary} />
      </View>
    );
  } else {
    body = <Details validator={validator} onScroll={onScroll} />;
  }

  return (
    <NFTBackground>
      <SafeAreaView style={styles.container} edges={['top']}>
        <UniversalHeader
          scrollY={scrollY}
          title={title}
          subtitle={name && id !== null ? `Validator #${id}` : undefined}
          showBackButton
          onBackPress={() => navigation.goBack()}
          showAccountSelector={false}
          onAccountSelectorPress={() => {}}
        />
        {body}
      </SafeAreaView>
    </NFTBackground>
  );
}

/** A summary row whose value has at most two lines at the default text size. */
function Row(
  props: Omit<React.ComponentProps<typeof SummaryRow>, 'valueLines'>
) {
  return <SummaryRow {...props} valueLines={2} />;
}

function Section({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  const styles = useThemedStyles(createStyles);
  return (
    <GlassCard variant="medium" padding="md" style={styles.section}>
      <Text style={styles.sectionTitle} accessibilityRole="header">
        {title}
      </Text>
      {children}
    </GlassCard>
  );
}

function requirementText(
  requirement: GatingRequirement,
  locale: string
): string {
  switch (requirement.type) {
    case 'assetsCreatedBy':
      return `Hold at least ${formatBaseUnits(requirement.minBalance, 0, 0, locale)} base units of an asset created by ${truncateAddress(requirement.creator)}`;
    case 'assetIds':
      return `Hold at least ${formatBaseUnits(requirement.minBalance, 0, 0, locale)} base units of asset ${requirement.assetIds.map(String).join(', ')}`;
    case 'nfdCreatorAddresses':
      return `Hold at least ${formatBaseUnits(requirement.minBalance, 0, 0, locale)} base units of an asset created by an address linked to NFD app ${requirement.nfdAppId}`;
    case 'nfdSegment':
      return `Own a segment of NFD app ${requirement.rootNfdAppId}`;
    default:
      return 'None';
  }
}

const ELIGIBILITY: Record<Eligibility, string> = {
  none: '',
  unchecked: 'Not checked',
  checking: 'Checking…',
  met: 'This account qualifies',
  notMet: "This account doesn't qualify",
  unknown: "Couldn't check",
};

function Details({
  validator,
  onScroll,
}: {
  validator: Validator;
  onScroll: ReturnType<typeof useHeaderFrost>['onScroll'];
}) {
  const tabBar = useTabBarLayout();
  const styles = useThemedStyles(createStyles);
  const enlarged = useEnlargedText();
  const navigation = useNavigation<Nav>();
  const config = useCurrentNetworkConfig();
  const locale = useMemo(() => resolveLocale(), []);
  const constraints = useStakingConstraints();
  const pools = useStakingPoolStates();
  const round = useStakingListRound();
  const fetchedAt = useStakingListFetchedAt();
  const account = useActiveAccount();
  const stakes = useStakesFor(account?.address);
  const token = config.nativeToken;
  const algo = (amount: bigint, fraction = 2) =>
    `${formatBaseUnits(amount, 6, fraction, locale)} ${token}`;
  const registryAppId = BigInt(config.capabilities.reti?.registryAppId ?? 0);
  const { config: c, state } = validator;
  const now = toSeconds(fetchedAt);

  const rewardToken = useAssetUnit(config.id, c.rewardTokenId);
  const requirement = gatingRequirement(c);
  const eligibility = useGatingEligibility(
    config.id,
    validator,
    account?.address
  );

  const capacity = constraints ? maxStakePerPool(validator, constraints) : null;
  const saturation = constraints ? saturationBps(validator, constraints) : null;
  const apy = apyBps(validator, pools);
  const firstPool = validator.pools[0]
    ? pools.get(validator.pools[0].poolAppId.toString())?.state
    : undefined;
  const roundsPerDay = firstPool?.roundsPerDay;
  const epochHours =
    roundsPerDay && roundsPerDay > 0n
      ? formatBaseUnits(
          (c.epochRoundLength * 2400n) / roundsPerDay,
          2,
          1,
          locale
        )
      : null;
  const stalled =
    round !== null &&
    validator.pools.some(
      (p) =>
        p.totalAlgoStaked > 0n &&
        payoutsStalled(
          c.epochRoundLength,
          pools.get(p.poolAppId.toString())?.state.lastPayout,
          round
        )
    );

  const loadMyStakes = useStakingStore((s) => s.loadMyStakes);
  const address = account?.address;
  useFocusEffect(
    useCallback(() => {
      if (address) void loadMyStakes(address);
    }, [address, loadMyStakes])
  );
  const yourStake = (stakes?.keys ?? []).reduce((sum, key, i) => {
    const info = stakes?.infos[i];
    if (key.validatorId !== validator.id || !info?.ok) return sum;
    const entry = pools.get(key.poolAppId.toString());
    const verified = verifyPool(key.poolAppId, key, {
      registryAppId,
      creator: entry?.creator,
      state: entry?.state,
      validator,
    }).ok;
    return verified ? sum + info.info.balance : sum;
  }, 0n);

  // Whether a stake would be refused before anything is built: a top-up
  // into a pool this account is in, else a new stake at the minimum.
  const signer = useSignerCheck(config.id, account);
  const inValidator = (stakes?.keys ?? []).some(
    (k) => k.validatorId === validator.id
  );
  const entryCheck = constraints
    ? stakeCheck({
        validator,
        constraints,
        amount: inValidator ? 1n : c.minEntryStake,
        stakerKeys: stakes?.keys ?? [],
        nowSeconds: now,
        gatingMet: eligibility === 'notMet' ? false : undefined,
      })
    : null;
  const stakeBlocked =
    signer.reason ??
    (entryCheck?.blocked && constraints
      ? stakeBlockText(entryCheck.blocked, {
          validator,
          constraints,
          stakerKeys: stakes?.keys ?? [],
          format: (v) => algo(v, 6),
        })
      : null);
  const canStake = !!account && signer.checked && !!entryCheck && !stakeBlocked;

  // A timestamp in seconds the validator's owner sets: shown as a date only
  // within the range a Date holds (exact as a number there).
  const sunset =
    c.sunsettingOn === 0n
      ? null
      : c.sunsettingOn <= MAX_DATE_SECONDS
        ? new Date(Number(c.sunsettingOn) * 1000).toLocaleDateString(locale)
        : `Timestamp ${c.sunsettingOn.toString()}`;

  return (
    <Animated.ScrollView
      onScroll={onScroll}
      scrollEventThrottle={16}
      contentContainerStyle={tabBar.content(styles.content)}
    >
      <Section title="Commission">
        <Row
          label="Commission"
          value={formatCommission(c.percentToValidator, locale)}
          note={
            c.percentToValidator >= HIGH_COMMISSION
              ? 'High commission'
              : undefined
          }
          tone={c.percentToValidator >= HIGH_COMMISSION ? 'warning' : undefined}
        />
        <Row
          label="Paid to"
          value={truncateAddress(c.validatorCommissionAddress)}
        />
        <Row
          label="Owner"
          value={truncateAddress(c.owner)}
          note="Run independently, not by Voi Wallet."
        />
        <Row label="Manager" value={truncateAddress(c.manager)} />
      </Section>

      <Section title="Stake">
        <Row
          label="Epoch"
          value={`${c.epochRoundLength.toString()} rounds`}
          note={epochHours ? `About ${epochHours} hours` : undefined}
        />
        <Row label="Minimum entry" value={algo(c.minEntryStake)} />
        {capacity !== null && (
          <Row label="Capacity per pool" value={algo(capacity, 0)} />
        )}
        <Row label="Total staked" value={algo(state.totalAlgoStaked, 0)} />
        {saturation !== null && constraints && (
          <View style={styles.saturation}>
            <Row
              label="Saturation"
              value={formatBps(saturation, locale)}
              note={`Saturated at ${algo(constraints.amtConsideredSaturated, 0)}`}
              tone={saturation >= 10_000n ? 'warning' : undefined}
            />
            <SaturationBar bps={saturation} />
          </View>
        )}
        {constraints && (
          <Row
            label="Hard cap"
            value={algo(constraints.maxAlgoPerValidator, 0)}
          />
        )}
        <Row
          label="Est. APY"
          value={apy === null ? '—' : formatBps(apy, locale)}
          note="Based on recent rewards across this validator's pools. Not guaranteed."
        />
        <Row
          label="Payouts"
          value={stalled ? 'Payouts may be stalled' : 'On schedule'}
          tone={stalled ? 'warning' : undefined}
        />
      </Section>

      <Section title={`Pools (${validator.pools.length})`}>
        {validator.pools.length === 0 && (
          <Text style={styles.note}>This validator has no pools yet.</Text>
        )}
        {validator.pools.map((pool) => {
          const entry = pools.get(pool.poolAppId.toString());
          const verified = verifyPool(
            pool.poolAppId,
            {
              validatorId: validator.id,
              poolId: pool.poolId,
            },
            {
              registryAppId,
              creator: entry?.creator,
              state: entry?.state,
              validator,
            }
          ).ok;
          return (
            <View key={pool.poolAppId.toString()} style={styles.pool}>
              <View
                style={[
                  styles.poolHeader,
                  enlarged && styles.poolHeaderWrapped,
                ]}
              >
                <Text
                  style={[
                    styles.poolTitle,
                    enlarged ? WRAPPED_ROW_ITEM : ROW_ITEM,
                  ]}
                  numberOfLines={enlarged ? undefined : 1}
                >
                  Pool {pool.poolId.toString()} · app{' '}
                  {pool.poolAppId.toString()}
                </Text>
                {verified ? (
                  <StakingBadge label="Verified" tone="success" />
                ) : (
                  <StakingBadge label="Unverified" tone="warning" />
                )}
              </View>
              <Text style={styles.poolText}>
                {pool.totalStakers.toString()} of 200 stakers ·{' '}
                {algo(pool.totalAlgoStaked, 0)}
                {capacity !== null ? ` of ${algo(capacity, 0)}` : ''}
              </Text>
            </View>
          );
        })}
      </Section>

      {(c.rewardTokenId !== 0n || requirement.type !== 'none') && (
        <Section title="Token and entry">
          {c.rewardTokenId !== 0n && (
            <Row
              label="Reward token"
              value={
                rewardToken
                  ? `${rewardToken.name} (${rewardToken.unit})`
                  : `Asset ${c.rewardTokenId}`
              }
              note={
                rewardToken
                  ? `${formatBaseUnits(c.rewardPerPayout, rewardToken.decimals, rewardToken.decimals, locale)} ${rewardToken.unit} per epoch, shared by stake`
                  : `${c.rewardPerPayout.toString()} base units per epoch`
              }
            />
          )}
          {requirement.type !== 'none' && (
            <Row
              label="Entry requirement"
              value={requirementText(requirement, locale)}
              note={ELIGIBILITY[eligibility]}
              tone={eligibility === 'notMet' ? 'warning' : undefined}
            />
          )}
        </Section>
      )}

      {(sunset || c.sunsettingTo !== 0n) && (
        <Section title="Sunset">
          {sunset && (
            <Row
              label={c.sunsettingOn <= now ? 'Sunset on' : 'Sunsets on'}
              value={sunset}
              tone="warning"
            />
          )}
          {c.sunsettingTo !== 0n && (
            <Row label="Moving to" value={`Validator #${c.sunsettingTo}`} />
          )}
        </Section>
      )}

      {account && (
        <Section title="Your stake here">
          <Row
            label="Staked"
            value={stakes?.fetchedAt ? algo(yourStake, 6) : '—'}
          />
        </Section>
      )}

      {account && (
        <View style={styles.stake}>
          <GlassButton
            label="Stake"
            variant="primary"
            fullWidth
            disabled={!canStake}
            onPress={() =>
              navigation.navigate('StakeAmount', {
                validatorId: validator.id.toString(),
                networkId: config.id,
              })
            }
            testID="validator-stake"
          />
          {stakeBlocked && (
            <NoticeSurface tone="warning" style={styles.blockedContainer}>
              <Text style={styles.blocked} testID="validator-stake-blocked">
                {stakeBlocked}
              </Text>
            </NoticeSurface>
          )}
        </View>
      )}
    </Animated.ScrollView>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: { flex: 1 },
    content: { padding: theme.spacing.md, paddingBottom: 40 },
    loading: { flex: 1, alignItems: 'center', justifyContent: 'center' },
    section: { marginBottom: theme.spacing.md },
    sectionTitle: {
      ...theme.typography.heading3,
      color: theme.colors.text,
      marginBottom: theme.spacing.sm,
    },
    note: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textMuted,
      textAlign: 'right',
      marginTop: 2,
    },
    saturation: { gap: 4, paddingBottom: 4 },
    pool: {
      paddingVertical: 8,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.colors.border,
    },
    poolHeader: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    // Above the default text size the badge moves below a title it doesn't
    // fit beside, so the app id stays whole.
    poolHeaderWrapped: { flexWrap: 'wrap' },
    poolTitle: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      color: theme.colors.text,
    },
    poolText: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
      marginTop: 2,
    },
    stake: { gap: 8, marginBottom: theme.spacing.md },
    blockedContainer: {
      borderRadius: theme.borderRadius.lg,
      padding: theme.spacing.md,
    },
    blocked: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.warning,
      textAlign: 'center',
    },
  });
