/**
 * Withdraw from one Réti pool, part or all: the amount must leave nothing or
 * at least the pool's minimum. The group is built from fresh reads for a
 * verified pool, summarised from its bytes, then signed and submitted.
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
import { StyleSheet, Switch, Text, View } from 'react-native';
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
import { GlassInput } from '@/components/common/GlassInput';
import { CapabilityGate } from '@/components/network/CapabilityGate';
import { RouteNetworkGate } from '@/components/network/NetworkSwitchPrompt';
import { formatBaseUnits } from '@/components/staking/format';
import { useAssetUnit } from '@/components/staking/hooks';
import { withdrawBlockText } from '@/components/staking/stakeFlow';
import {
  SummaryRow,
  buildErrorText,
  useSignerCheck,
} from '@/components/staking/StakingFlowParts';
import { useSignBuiltGroup } from '@/components/signing/useSignBuiltGroup';
import { useStakingSubmit } from '@/components/staking/useStakingSubmit';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { useTheme } from '@/contexts/ThemeContext';
import { Theme } from '@/constants/themes';
import type { WalletStackParamList } from '@/navigation/AppNavigator';
import { NetworkService } from '@/services/network';
import type { PoolKey, Validator } from '@/services/reti/decode';
import { RetiError } from '@/services/reti/errors';
import {
  buildWithdrawGroup,
  type BuiltStakingGroup,
} from '@/services/reti/groups';
import {
  loadAccountFunds,
  loadStakerInfos,
  loadValidator,
} from '@/services/reti/reads';
import { withdrawCheck } from '@/services/reti/rules';
import { retiSourceFor } from '@/services/reti/source';
import { releaseWalletBuiltGroup } from '@/services/transactions/walletBuiltGroups';
import { useIsStakingEnabled } from '@/store/experimentalStore';
import { useCurrentNetworkConfig } from '@/store/networkStore';
import {
  useStakesFor,
  useStakingPoolStates,
  useStakingStore,
  useStakingValidators,
} from '@/store/stakingStore';
import { useActiveAccount } from '@/store/walletStore';
import { parseAmountToBaseUnits, sanitizeAmountInput } from '@/utils/bigint';
import { resolveLocale } from '@/utils/formatting';

type Nav = NativeStackNavigationProp<WalletStackParamList, 'WithdrawStake'>;
type Route = RouteProp<WalletStackParamList, 'WithdrawStake'>;

const ID = /^[1-9][0-9]{0,19}$/;
const toId = (text: string): bigint | null =>
  ID.test(text) ? BigInt(text) : null;

export default function WithdrawStakeScreen() {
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
        title="Withdraw"
        cancelLabel="Cancel"
      >
        <CapabilityGate capability="reti" title="Withdraw">
          <WithdrawStake />
        </CapabilityGate>
      </RouteNetworkGate>
    </NFTBackground>
  );
}

interface Review {
  group: BuiltStakingGroup;
  validator: Validator;
  back: bigint;
  /** Withdraw all: `back` is the balance read at build, a lower bound. */
  all: boolean;
  rewardTokenBalance: bigint;
}

function WithdrawStake() {
  const styles = useThemedStyles(createStyles);
  const { scrollY, onScroll } = useHeaderFrost();
  const { theme } = useTheme();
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
  const poolStates = useStakingPoolStates();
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
  const minEntryStake =
    (key && poolStates.get(key.poolAppId.toString())?.state.minEntryStake) ??
    validator?.config.minEntryStake ??
    0n;

  useFocusEffect(
    useCallback(() => {
      if (address) void loadMyStakes(address);
    }, [address, loadMyStakes])
  );

  const signer = useSignerCheck(networkId, account);
  const rewardToken = useAssetUnit(
    networkId,
    validator?.config.rewardTokenId ?? 0n
  );
  const format = useCallback(
    (v: bigint) => `${formatBaseUnits(v, 6, 6, locale)} ${config.nativeToken}`,
    [locale, config.nativeToken]
  );

  const [all, setAll] = useState(false);
  const [amountText, setAmountText] = useState('');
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

  let amount: bigint | null = null;
  if (all) amount = 0n;
  else {
    try {
      amount = amountText ? parseAmountToBaseUnits(amountText, 6) : null;
    } catch {
      amount = null;
    }
  }
  const check =
    info && amount !== null && (all || amount > 0n)
      ? withdrawCheck(info.balance, amount, minEntryStake)
      : null;
  const blockText =
    signer.reason ??
    (!key || !validator
      ? 'This pool is not one of the listed validators’ pools.'
      : check && !check.ok
        ? withdrawBlockText(check.blocked, minEntryStake, format)
        : null);
  const canContinue =
    phase === 'edit' &&
    signer.checked &&
    !signer.reason &&
    !!key &&
    !!validator &&
    !!check?.ok;

  const onAmount = (value: string) => {
    const clean = sanitizeAmountInput(value);
    if (clean === null) return;
    setAmountText(clean);
    setError(null);
  };

  const onContinue = async () => {
    if (!canContinue || !key || !validator || !address || amount === null)
      return;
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
      const balance = freshEntry.info.balance;
      const recheck = withdrawCheck(balance, amount, minEntryStake);
      if (!recheck.ok) {
        if (!mounted.current) return;
        setError(withdrawBlockText(recheck.blocked, minEntryStake, format));
        setPhase('edit');
        return;
      }
      const token = fresh.config.rewardTokenId;
      const pending = freshEntry.info.rewardTokenBalance;
      // The pool pays the reward token out only when some is pending.
      const optIn =
        token !== 0n &&
        pending > 0n &&
        !funds.held.some((h) => h.assetId === token);
      const group = await buildWithdrawGroup({
        source,
        networkService: NetworkService.getInstance(networkId),
        staker: address,
        validator: fresh,
        pool: key,
        amount,
        optIn,
      });
      if (abandoned()) {
        releaseWalletBuiltGroup(group.transactions, group.networkId);
        return;
      }
      setReview({
        group,
        validator: fresh,
        back: amount === 0n ? balance : amount,
        all: amount === 0n,
        rewardTokenBalance: pending,
      });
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
      what: 'Withdrawal' as const,
    }),
    [networkId, address, account?.id]
  );
  const submit = useStakingSubmit(submitTarget);
  // Back from the signing screen without a submitted withdrawal: the group
  // is dropped, and Continue builds a fresh one.
  const onReturn = useCallback(() => {
    setReview(null);
    setPhase('edit');
  }, []);
  const { sign: signBuilt, submitting } = useSignBuiltGroup({
    account,
    title: 'Confirm withdrawal',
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
      {r.all ? (
        <SummaryRow
          label="Back to you, at least"
          value={format(r.back)}
          note="Rewards paid to the pool before this runs are added"
          strong
        />
      ) : (
        <SummaryRow label="Back to you" value={format(r.back)} strong />
      )}
      {r.validator.config.rewardTokenId !== 0n && r.rewardTokenBalance > 0n && (
        <SummaryRow
          label="Reward token paid out"
          value={tokenText(r.rewardTokenBalance)}
          note={
            r.group.optInAssetId !== null
              ? `Includes an opt-in; locks 0.1 ${config.nativeToken} of minimum balance`
              : undefined
          }
        />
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
          label="Sign and withdraw"
          variant="primary"
          fullWidth
          disabled={submitting}
          onPress={onSign}
          testID="withdraw-sign"
        />
        <GlassButton
          label="Change amount"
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
        title="Withdraw"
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
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
      >
        {phase === 'review' && review ? (
          renderReview(review)
        ) : (
          <GlassCard variant="medium" padding="md" style={styles.card}>
            <SummaryRow
              label="Staked in this pool"
              value={info ? format(info.balance) : '—'}
            />
            <SummaryRow label="Pool minimum" value={format(minEntryStake)} />
            <View style={styles.allRow}>
              <Text style={styles.label}>Withdraw all</Text>
              <Switch
                thumbColor={theme.colors.buttonText}
                value={all}
                onValueChange={(value) => {
                  setAll(value);
                  setError(null);
                }}
                accessibilityLabel="Withdraw all"
                trackColor={{ true: theme.colors.primary }}
                disabled={phase !== 'edit'}
              />
            </View>
            {!all && (
              <>
                <GlassInput
                  value={amountText}
                  onChangeText={onAmount}
                  placeholder={`Amount (${config.nativeToken})`}
                  keyboardType="decimal-pad"
                  accessibilityLabel="Amount to withdraw"
                  editable={phase === 'edit'}
                  testID="withdraw-amount"
                />
                {info && (
                  <View style={styles.maxRow}>
                    <GlassButton
                      label="Max"
                      size="md"
                      variant="secondary"
                      // Max is all: the balance grows with each reward
                      // payout, so a fixed amount could leave a remainder.
                      onPress={() => {
                        setAll(true);
                        setError(null);
                      }}
                    />
                  </View>
                )}
              </>
            )}
            {(error ?? blockText) && (
              <NoticeSurface tone="error" style={styles.errorContainer}>
                <Text style={styles.error} testID="withdraw-blocked">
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
                testID="withdraw-continue"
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
    label: {
      flexShrink: 1,
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
    },
    allRow: {
      minHeight: 52,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.colors.border,
      marginBottom: theme.spacing.sm,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingVertical: 6,
    },
    maxRow: { flexDirection: 'row', justifyContent: 'flex-end', marginTop: 8 },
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
