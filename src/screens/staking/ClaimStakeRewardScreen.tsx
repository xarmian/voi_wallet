import { useTabBarLayout } from '@/components/navigation/TabBarInsets';
/**
 * Claim the reward token pending in one Réti pool, without withdrawing any
 * stake. Offered only when the validator has a reward token and some is
 * pending in this pool; a fresh read at Continue checks that again. The
 * group is built for a verified pool, summarised from its bytes, then
 * signed and submitted.
 */
import { NoticeSurface } from '@/components/common/NoticeSurface';
import Animated from 'react-native-reanimated';
import { useHeaderFrost } from '@/hooks/useHeaderFrost';
import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { StyleSheet, Text, View } from 'react-native';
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
import { CapabilityGate } from '@/components/network/CapabilityGate';
import { RouteNetworkGate } from '@/components/network/NetworkSwitchPrompt';
import { formatBaseUnits } from '@/components/staking/format';
import { useAssetUnit } from '@/components/staking/hooks';
import {
  SummaryRow,
  buildErrorText,
  useSignerCheck,
} from '@/components/staking/StakingFlowParts';
import { useSignBuiltGroup } from '@/components/signing/useSignBuiltGroup';
import { useStakingSubmit } from '@/components/staking/useStakingSubmit';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { Theme } from '@/constants/themes';
import type { WalletStackParamList } from '@/navigation/AppNavigator';
import { NetworkService } from '@/services/network';
import type { PoolKey } from '@/services/reti/decode';
import { RetiError } from '@/services/reti/errors';
import {
  buildClaimGroup,
  type BuiltStakingGroup,
} from '@/services/reti/groups';
import {
  loadAccountFunds,
  loadStakerInfos,
  loadValidator,
} from '@/services/reti/reads';
import { retiSourceFor } from '@/services/reti/source';
import { releaseWalletBuiltGroup } from '@/services/transactions/walletBuiltGroups';
import { useIsStakingEnabled } from '@/store/experimentalStore';
import { useCurrentNetworkConfig } from '@/store/networkStore';
import {
  useStakesFor,
  useStakingStore,
  useStakingValidators,
} from '@/store/stakingStore';
import { useActiveAccount } from '@/store/walletStore';
import { resolveLocale } from '@/utils/formatting';

type Nav = NativeStackNavigationProp<WalletStackParamList, 'ClaimStakeReward'>;
type Route = RouteProp<WalletStackParamList, 'ClaimStakeReward'>;

const TITLE = 'Claim reward token';
const NO_REWARD_TOKEN = 'This validator has no reward token.';
const NOTHING_PENDING = 'Nothing to claim from this pool right now.';

const ID = /^[1-9][0-9]{0,19}$/;
const toId = (text: string): bigint | null =>
  ID.test(text) ? BigInt(text) : null;

export default function ClaimStakeRewardScreen() {
  const route = useRoute<Route>();
  const navigation = useNavigation<Nav>();
  // Staking is an experimental feature: leave while its setting is off,
  // outside the network gates so it also applies while one is showing.
  const stakingEnabled = useIsStakingEnabled();
  useEffect(() => {
    if (!stakingEnabled) navigation.goBack();
  }, [stakingEnabled, navigation]);
  return (
    <NFTBackground>
      <RouteNetworkGate
        networkId={route.params.networkId}
        title={TITLE}
        cancelLabel="Cancel"
      >
        <CapabilityGate capability="reti" title={TITLE}>
          <ClaimStakeReward />
        </CapabilityGate>
      </RouteNetworkGate>
    </NFTBackground>
  );
}

interface Review {
  group: BuiltStakingGroup;
  /**
   * The pending balance read at build. The pool pays what is pending when
   * the group runs, which can be more (an epoch payout) or nothing (a claim
   * or withdrawal made elsewhere meanwhile).
   */
  pending: bigint;
}

function ClaimStakeReward() {
  const tabBar = useTabBarLayout();
  const styles = useThemedStyles(createStyles);
  const { scrollY, onScroll } = useHeaderFrost();
  const navigation = useNavigation<Nav>();
  const route = useRoute<Route>();
  const { networkId } = route.params;
  const config = useCurrentNetworkConfig();
  const locale = useMemo(() => resolveLocale(), []);
  const validatorId = toId(route.params.validatorId);
  const poolAppId = toId(route.params.poolAppId);
  const poolId = toId(route.params.poolId);
  const key: PoolKey | null =
    validatorId !== null && poolAppId !== null && poolId !== null
      ? { validatorId, poolId, poolAppId }
      : null;
  const validators = useStakingValidators();
  const loadMyStakes = useStakingStore((s) => s.loadMyStakes);
  const account = useActiveAccount();
  const address = account?.address;
  const stakes = useStakesFor(address);
  const validator = validators.find((v) => v.id === validatorId);
  const index =
    stakes?.keys.findIndex(
      (k) =>
        key !== null &&
        k.poolAppId === key.poolAppId &&
        k.validatorId === key.validatorId &&
        k.poolId === key.poolId
    ) ?? -1;
  const entry = index >= 0 ? stakes?.infos[index] : undefined;
  const info = entry?.ok ? entry.info : undefined;

  useFocusEffect(
    useCallback(() => {
      if (address) void loadMyStakes(address);
    }, [address, loadMyStakes])
  );

  const signer = useSignerCheck(networkId, account);
  const rewardTokenId = validator?.config.rewardTokenId ?? 0n;
  const rewardToken = useAssetUnit(networkId, rewardTokenId);
  const format = useCallback(
    (v: bigint) => `${formatBaseUnits(v, 6, 6, locale)} ${config.nativeToken}`,
    [locale, config.nativeToken]
  );

  const [phase, setPhase] = useState<'edit' | 'building' | 'review'>('edit');
  const [review, setReview] = useState<Review | null>(null);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);
  useEffect(
    () => () => {
      mounted.current = false;
    },
    []
  );
  useEffect(() => {
    if (!review) return;
    const { transactions, networkId: built } = review.group;
    return () => releaseWalletBuiltGroup(transactions, built);
  }, [review]);
  // The active account's address now, for a build in flight to check it
  // is still the account the build started for.
  const addressRef = useRef(address);
  useLayoutEffect(() => {
    addressRef.current = address;
  }, [address]);
  // Another account became active: a summary built for the last one is
  // dropped (the effect above releases its group), and so is any error.
  const [shownFor, setShownFor] = useState(address);
  if (shownFor !== address) {
    setShownFor(address);
    setReview(null);
    setPhase((p) => (p === 'review' ? 'edit' : p));
    setError(null);
  }

  const blockText =
    signer.reason ??
    (!key || !validator
      ? 'This pool is not one of the listed validators’ pools.'
      : rewardTokenId === 0n
        ? NO_REWARD_TOKEN
        : info && info.rewardTokenBalance <= 0n
          ? NOTHING_PENDING
          : null);
  const canContinue =
    phase === 'edit' &&
    signer.checked &&
    !signer.reason &&
    !!key &&
    !!validator &&
    rewardTokenId !== 0n &&
    !!info &&
    info.rewardTokenBalance > 0n;

  const onContinue = async () => {
    if (!canContinue || !key || !address) return;
    const source = retiSourceFor(networkId);
    if (!source) return;
    // The account this build is for. When the screen is gone, or another
    // account is active, by the time a read or the build comes back, the
    // result is dropped and the screen is back at edit.
    const builtFor = address;
    const abandoned = (): boolean => {
      if (!mounted.current) return true;
      if (addressRef.current === builtFor) return false;
      setPhase('edit');
      return true;
    };
    setPhase('building');
    setError(null);
    try {
      const [fresh, [freshEntry], funds] = await Promise.all([
        loadValidator(source, key.validatorId),
        loadStakerInfos(source, address, [key]),
        loadAccountFunds(source, address),
      ]);
      if (abandoned()) return;
      if (!fresh)
        throw new RetiError(
          'readFailed',
          `No validator #${key.validatorId} in the Réti registry.`
        );
      if (!freshEntry?.ok)
        throw new RetiError('readFailed', "Couldn't read your stake here.");
      const token = fresh.config.rewardTokenId;
      const pending = freshEntry.info.rewardTokenBalance;
      if (token === 0n || pending <= 0n) {
        if (!mounted.current) return;
        setError(token === 0n ? NO_REWARD_TOKEN : NOTHING_PENDING);
        setPhase('edit');
        return;
      }
      // The pool pays the token out by an inner transfer, which needs the
      // account opted in.
      const optIn = !funds.held.some((h) => h.assetId === token);
      const group = await buildClaimGroup({
        source,
        networkService: NetworkService.getInstance(networkId),
        staker: address,
        validator: fresh,
        pool: key,
        rewardTokenBalance: pending,
        optIn,
      });
      if (abandoned()) {
        releaseWalletBuiltGroup(group.transactions, group.networkId);
        return;
      }
      setReview({ group, pending });
      setPhase('review');
    } catch (e) {
      if (abandoned()) return;
      setError(buildErrorText(e));
      setPhase('edit');
    }
  };

  const submitTarget = useMemo(
    () => ({
      networkId,
      address: address ?? '',
      accountId: account?.id ?? '',
      what: 'Claim' as const,
    }),
    [networkId, address, account?.id]
  );
  const submit = useStakingSubmit(submitTarget);
  // Back from the signing screen without a submitted claim: the group is
  // dropped, and Continue builds a fresh one.
  const onReturn = useCallback(() => {
    setReview(null);
    setPhase('edit');
  }, []);
  const { sign: signBuilt, submitting } = useSignBuiltGroup({
    account,
    title: 'Confirm claim',
    onSigned: submit,
    onReturn,
  });
  const onSign = () => {
    // A signed group is still being sent: nothing else is signed meanwhile.
    if (!review || submitting) return;
    if (!signBuilt(review.group)) {
      setReview(null);
      setPhase('edit');
      setError('This summary expired. Review it again.');
    }
  };

  const tokenText = (value: bigint) =>
    rewardToken
      ? `${formatBaseUnits(value, rewardToken.decimals, rewardToken.decimals, locale)} ${rewardToken.unit}`
      : `${value.toString()} base units`;

  const renderReview = (r: Review) => (
    <GlassCard variant="medium" padding="md" style={styles.card}>
      <Text style={styles.cardTitle} accessibilityRole="header">
        Summary
      </Text>
      <SummaryRow
        label="Reward token pending now"
        value={tokenText(r.pending)}
        note="The pool pays out what is pending when this runs"
        strong
      />
      {r.group.optInAssetId !== null && (
        <Text style={styles.note}>
          {`Includes an opt-in; locks 0.1 ${config.nativeToken} of minimum balance`}
        </Text>
      )}
      <SummaryRow label="Network fees" value={format(r.group.fees)} />
      {r.group.postQuantumFees > 0n && (
        <SummaryRow
          label="Post-quantum signature"
          value={format(r.group.postQuantumFees)}
          note="Included in the network fees"
        />
      )}
      <SummaryRow
        label="Total leaving the account"
        value={format(r.group.totalLeaving)}
      />
      <SummaryRow
        label="Pool"
        value={`Pool ${r.group.pool.poolId} · app ${r.group.pool.poolAppId}`}
        note="Verified"
      />
      <View style={styles.actions}>
        <GlassButton
          label="Sign and claim"
          variant="primary"
          fullWidth
          disabled={submitting}
          onPress={onSign}
          testID="claim-sign"
        />
        <GlassButton
          label="Cancel"
          variant="secondary"
          fullWidth
          onPress={() => {
            setReview(null);
            setPhase('edit');
          }}
        />
      </View>
    </GlassCard>
  );

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <UniversalHeader
        scrollY={scrollY}
        title={TITLE}
        subtitle={
          key ? `Validator #${key.validatorId} · pool ${key.poolId}` : undefined
        }
        showBackButton
        onBackPress={() => navigation.goBack()}
        showAccountSelector={false}
        onAccountSelectorPress={() => {}}
      />
      <Animated.ScrollView
        onScroll={onScroll}
        scrollEventThrottle={16}
        contentContainerStyle={tabBar.content(styles.content)}
      >
        {phase === 'review' && review ? (
          renderReview(review)
        ) : (
          <GlassCard variant="medium" padding="md" style={styles.card}>
            <SummaryRow
              label="Pending reward token"
              value={info ? tokenText(info.rewardTokenBalance) : '—'}
            />
            <SummaryRow
              label="Staked in this pool"
              value={info ? format(info.balance) : '—'}
            />
            {(error ?? blockText) && (
              <NoticeSurface tone="error" style={styles.errorContainer}>
                <Text style={styles.error} testID="claim-blocked">
                  {error ?? blockText}
                </Text>
              </NoticeSurface>
            )}
            <View style={styles.actions}>
              <GlassButton
                label={
                  submitting
                    ? 'Sending…'
                    : phase === 'building'
                      ? 'Preparing…'
                      : 'Continue'
                }
                variant="primary"
                fullWidth
                loading={phase === 'building'}
                disabled={!canContinue || submitting}
                onPress={() => void onContinue()}
                testID="claim-continue"
              />
            </View>
          </GlassCard>
        )}
      </Animated.ScrollView>
    </SafeAreaView>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: { flex: 1 },
    content: { padding: theme.spacing.md, paddingBottom: 40 },
    card: { marginBottom: theme.spacing.md, gap: 4 },
    cardTitle: {
      ...theme.typography.heading3,
      color: theme.colors.text,
      marginBottom: theme.spacing.sm,
      paddingBottom: theme.spacing.sm,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.colors.border,
    },
    note: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textMuted,
      textAlign: 'right',
    },
    errorContainer: {
      padding: theme.spacing.sm,
      borderRadius: theme.borderRadius.md,
      marginTop: 8,
    },
    error: {
      ...theme.typography.body,
      color: theme.colors.error,
    },
    actions: { gap: 8, marginTop: theme.spacing.md },
  });
