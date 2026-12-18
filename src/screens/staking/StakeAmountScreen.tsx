import { useTabBarLayout } from '@/components/navigation/TabBarInsets';
/**
 * Stake with a Réti validator: an amount, the checks the contract would
 * make, then a group built from fresh reads, a summary taken from its bytes,
 * and signing and submitting it.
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
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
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
import {
  formatBaseUnits,
  shortAddress,
  toSeconds,
} from '@/components/staking/format';
import {
  useAssetUnit,
  useGatingEligibility,
  useNfdSegmentCheck,
} from '@/components/staking/hooks';
import {
  maxStakeable,
  stakeBlockText,
  stakeButtonBlock,
} from '@/components/staking/stakeFlow';
import {
  SummaryRow,
  buildErrorText,
  useAccountFunds,
  useSignerCheck,
} from '@/components/staking/StakingFlowParts';
import { FirstStakeAcknowledgement } from '@/components/staking/FirstStakeAcknowledgement';
import { StakingHelpButton } from '@/components/staking/StakingHelpButton';
import { useCardWordFit } from '@/components/staking/useCardWordFit';
import { useSignBuiltGroup } from '@/components/signing/useSignBuiltGroup';
import { useStakingSubmit } from '@/components/staking/useStakingSubmit';
import { WRAPPED_ROW_ITEM, useEnlargedText } from '@/hooks/useEnlargedText';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { Theme } from '@/constants/themes';
import type { WalletStackParamList } from '@/navigation/AppNavigator';
import { NetworkService } from '@/services/network';
import { STAKING_BLOCK_DELAY } from '@/services/reti/abi';
import type { Validator } from '@/services/reti/decode';
import { RetiError } from '@/services/reti/errors';
import {
  buildStakeGroup,
  type BuiltStakingGroup,
} from '@/services/reti/groups';
import { parseValidatorReference } from '@/services/reti/links';
import {
  loadAccountFunds,
  loadGatingAssetIds,
  loadStakerPoolKeys,
  loadValidator,
} from '@/services/reti/reads';
import {
  gatingRequirement,
  pickValueToVerify,
  rewardEligibilityPct,
  stakeCheck,
  type StakeWarning,
} from '@/services/reti/rules';
import { retiSourceFor } from '@/services/reti/source';
import { FALCON_FEE_MULTIPLIER } from '@/services/secure/falcon/postQuantum';
import { releaseWalletBuiltGroup } from '@/services/transactions/walletBuiltGroups';
import { useIsStakingEnabled } from '@/store/experimentalStore';
import { useCurrentNetworkConfig } from '@/store/networkStore';
import {
  useFirstStakeAcknowledged,
  useStakingPrefsStore,
} from '@/store/stakingPrefsStore';
import {
  useStakesFor,
  useStakingConstraints,
  useStakingListFetchedAt,
  useStakingListStatus,
  useStakingLookups,
  useStakingMbr,
  useStakingPoolStates,
  useStakingStore,
  useStakingValidators,
} from '@/store/stakingStore';
import { useActiveAccount } from '@/store/walletStore';
import {
  parseAmountToBaseUnits,
  sanitizeAmountInput,
  formatBaseUnitsToAmount,
} from '@/utils/bigint';
import { resolveLocale } from '@/utils/formatting';

type Nav = NativeStackNavigationProp<WalletStackParamList, 'StakeAmount'>;
type Route = RouteProp<WalletStackParamList, 'StakeAmount'>;

/** Transactions in a stake group without and with the opt-in. */
const STAKE_TXNS = 4n;

const WARNING_TEXT: Record<StakeWarning, string> = {
  saturated: 'This validator is saturated: rewards are reduced.',
  sunsetScheduled: 'This validator plans to stop taking stake.',
  highCommission: 'This validator takes a high commission.',
};

export default function StakeAmountScreen() {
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
        title="Stake"
        cancelLabel="Cancel"
      >
        <CapabilityGate capability="reti" title="Stake">
          <StakeAmount />
        </CapabilityGate>
      </RouteNetworkGate>
    </NFTBackground>
  );
}

interface Review {
  group: BuiltStakingGroup;
  validator: Validator;
  amount: bigint;
  storageFee: bigint;
  warnings: StakeWarning[];
}

function StakeAmount() {
  const tabBar = useTabBarLayout();
  const styles = useThemedStyles(createStyles);
  const { scrollY, onScroll } = useHeaderFrost();
  const wordFit = useCardWordFit();
  const enlarged = useEnlargedText();
  const navigation = useNavigation<Nav>();
  const route = useRoute<Route>();
  const { networkId } = route.params;
  const config = useCurrentNetworkConfig();
  const locale = useMemo(() => resolveLocale(), []);
  const id = parseValidatorReference(route.params.validatorId);
  const validators = useStakingValidators();
  const lookups = useStakingLookups();
  const listStatus = useStakingListStatus();
  const fetchedAt = useStakingListFetchedAt();
  const constraints = useStakingConstraints();
  const mbr = useStakingMbr();
  const poolStates = useStakingPoolStates();
  const loadValidators = useStakingStore((s) => s.loadValidators);
  const lookupValidator = useStakingStore((s) => s.lookupValidator);
  const loadMyStakes = useStakingStore((s) => s.loadMyStakes);
  const account = useActiveAccount();
  const address = account?.address;
  const stakes = useStakesFor(address);
  const firstStakeAcknowledged = useFirstStakeAcknowledged();
  const acknowledgeFirstStake = useStakingPrefsStore(
    (s) => s.acknowledgeFirstStake
  );

  const fromList =
    id === null ? undefined : validators.find((v) => v.id === id);
  const lookup = id === null ? undefined : lookups[id.toString()];
  const validator =
    fromList ?? (lookup?.status === 'found' ? lookup.validator : undefined);

  useFocusEffect(
    useCallback(() => {
      void loadValidators();
      if (address) void loadMyStakes(address);
    }, [address, loadMyStakes, loadValidators])
  );
  useEffect(() => {
    if (id !== null && !fromList && listStatus === 'ready')
      void lookupValidator(id);
  }, [id, fromList, listStatus, lookupValidator]);

  const signer = useSignerCheck(networkId, account);
  const {
    funds,
    failed: fundsFailed,
    retry: retryFunds,
  } = useAccountFunds(networkId, address);
  const eligibility = useGatingEligibility(networkId, validator, address);
  const nfd = useNfdSegmentCheck(networkId, validator, address);
  const requirement = validator ? gatingRequirement(validator.config) : null;
  const rewardTokenId = validator?.config.rewardTokenId ?? 0n;
  const rewardToken = useAssetUnit(networkId, rewardTokenId);
  const registryAppId = BigInt(config.capabilities.reti?.registryAppId ?? 0);
  const format = useCallback(
    (v: bigint) => `${formatBaseUnits(v, 6, 6, locale)} ${config.nativeToken}`,
    [locale, config.nativeToken]
  );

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
  // A summary left behind gives up its registration.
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
  try {
    amount = amountText ? parseAmountToBaseUnits(amountText, 6) : null;
  } catch {
    amount = null;
  }

  const stakesReady = stakes?.status === 'ready' || !!stakes?.fetchedAt;
  const storageFee =
    stakesReady && mbr ? (stakes?.boxExists ? 0n : mbr.addStakerMbr) : null;
  const holdsToken =
    rewardTokenId === 0n ||
    !!funds?.held.some((h) => h.assetId === rewardTokenId);
  const feePer = funds
    ? funds.minFee * (signer.postQuantum ? FALCON_FEE_MULTIPLIER : 1n)
    : 0n;
  const fees = (STAKE_TXNS + (holdsToken ? 0n : 1n)) * feePer;
  const maxAmount =
    funds && storageFee !== null
      ? maxStakeable({
          spendable: funds.spendable,
          fees,
          storageFee,
          optIn: !holdsToken,
        })
      : null;

  let gatingMet: boolean | undefined;
  if (!requirement || requirement.type === 'none') gatingMet = true;
  else if (requirement.type === 'nfdSegment')
    gatingMet =
      nfd.status === 'met' ? true : nfd.status === 'notMet' ? false : undefined;
  else
    gatingMet =
      eligibility === 'met'
        ? true
        : eligibility === 'notMet'
          ? false
          : undefined;

  const nowSeconds = toSeconds(fetchedAt);
  const check =
    validator && constraints && amount !== null && amount > 0n
      ? stakeCheck({
          validator,
          constraints,
          amount,
          stakerKeys: stakes?.keys ?? [],
          nowSeconds,
          gatingMet,
          spendable: maxAmount ?? undefined,
        })
      : null;
  const block = stakeButtonBlock(check?.blocked, requirement?.type, nfd.status);
  const blockText =
    signer.reason ??
    (block && validator && constraints
      ? stakeBlockText(block, {
          validator,
          constraints,
          stakerKeys: stakes?.keys ?? [],
          format,
        })
      : null);
  const ready =
    !!validator &&
    !!constraints &&
    !!funds &&
    storageFee !== null &&
    signer.checked;
  const canContinue =
    phase === 'edit' && ready && !!check && !block && !signer.reason;

  const onAmount = (value: string) => {
    const clean = sanitizeAmountInput(value);
    if (clean === null) return;
    setAmountText(clean);
    setError(null);
  };

  const onContinue = async () => {
    if (!canContinue || !validator || !constraints || !mbr || !address) return;
    if (amount === null) return;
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
      // Fresh reads, whatever the caches hold.
      const [fresh, poolSet, freshFunds] = await Promise.all([
        loadValidator(source, validator.id),
        loadStakerPoolKeys(source, address),
        loadAccountFunds(source, address),
      ]);
      if (abandoned()) return;
      if (!fresh)
        throw new RetiError(
          'readFailed',
          `No validator #${validator.id} in the Réti registry.`
        );
      const storage = poolSet.boxExists ? 0n : mbr.addStakerMbr;
      const token = fresh.config.rewardTokenId;
      const optIn =
        token !== 0n && !freshFunds.held.some((h) => h.assetId === token);
      const freshRequirement = gatingRequirement(fresh.config);
      let valueToVerify = 0n;
      if (freshRequirement.type === 'nfdSegment')
        valueToVerify = nfd.valueToVerify;
      else if (freshRequirement.type !== 'none') {
        const qualifying = await loadGatingAssetIds(source, freshRequirement);
        valueToVerify = qualifying
          ? pickValueToVerify(freshRequirement, freshFunds.held, qualifying)
          : 0n;
        if (abandoned()) return;
      }
      const recheck = stakeCheck({
        validator: fresh,
        constraints,
        amount,
        stakerKeys: poolSet.keys,
        nowSeconds,
        gatingMet: freshRequirement.type === 'none' || valueToVerify !== 0n,
        spendable: maxStakeable({
          spendable: freshFunds.spendable,
          fees: (STAKE_TXNS + (optIn ? 1n : 0n)) * feePer,
          storageFee: storage,
          optIn,
        }),
      });
      if (recheck.blocked) {
        if (!mounted.current) return;
        setError(
          stakeBlockText(recheck.blocked, {
            validator: fresh,
            constraints,
            stakerKeys: poolSet.keys,
            format,
          })
        );
        setPhase('edit');
        return;
      }
      const group = await buildStakeGroup({
        source,
        networkService: NetworkService.getInstance(networkId),
        staker: address,
        validator: fresh,
        amount,
        storageFee: storage,
        valueToVerify,
        optIn,
      });
      if (abandoned()) {
        releaseWalletBuiltGroup(group.transactions, group.networkId);
        return;
      }
      setReview({
        group,
        validator: fresh,
        amount,
        storageFee: storage,
        warnings: recheck.warnings,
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
      what: 'Stake' as const,
    }),
    [networkId, address, account?.id]
  );
  const submit = useStakingSubmit(submitTarget);
  // Back from the signing screen without a submitted stake: the group is
  // dropped, and Continue builds a fresh one.
  const onReturn = useCallback(() => {
    setReview(null);
    setPhase('edit');
  }, []);
  const { sign: signBuilt, submitting } = useSignBuiltGroup({
    account,
    title: 'Confirm stake',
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

  const onEdit = () => {
    setReview(null);
    setPhase('edit');
  };

  const name = validator ? `Validator #${validator.id}` : 'Validator';

  const renderReview = (r: Review) => {
    const { group } = r;
    const poolState = poolStates.get(group.pool.poolAppId.toString())?.state;
    const pct = rewardEligibilityPct(
      r.validator.config.epochRoundLength,
      poolState?.lastPayout ?? 0n,
      group.firstValid + STAKING_BLOCK_DELAY
    );
    return (
      <GlassCard variant="medium" padding="md" style={styles.card}>
        <Text style={styles.cardTitle} accessibilityRole="header">
          Summary
        </Text>
        <SummaryRow label="Stake" value={format(r.amount)} />
        {r.storageFee > 0n && (
          <SummaryRow
            label="Storage fee (one time)"
            value={format(r.storageFee)}
            note="Non-refundable; charged on your first Réti stake only"
          />
        )}
        {group.optInAssetId !== null && (
          <SummaryRow
            label="Reward token opt-in"
            value={
              rewardToken
                ? `${rewardToken.name} (${rewardToken.unit})`
                : `Asset ${group.optInAssetId}`
            }
            note={`Locks 0.1 ${config.nativeToken} of minimum balance`}
          />
        )}
        <SummaryRow label="Network fees" value={format(group.fees)} />
        {group.postQuantumFees > 0n && (
          <SummaryRow
            label="Post-quantum signature"
            value={format(group.postQuantumFees)}
            note="Included in the network fees"
          />
        )}
        <SummaryRow
          label="Total leaving the account"
          value={format(group.totalLeaving)}
          strong
        />
        <SummaryRow
          label="Recipient"
          value={`Réti registry, app ${registryAppId}`}
          note={shortAddress(retiSourceFor(networkId)?.registryAddress ?? '')}
        />
        <SummaryRow
          label="Pool"
          value={`Pool ${group.pool.poolId} · app ${group.pool.poolAppId}`}
          note="Verified"
        />
        <Text style={styles.note}>
          {pct === null
            ? 'Rewards accrue from your entry round.'
            : `Rewards accrue from your entry round; this epoch pays about ${pct}%.`}
        </Text>
        {r.warnings.map((w) => (
          <NoticeSurface tone="warning" key={w} style={styles.warningContainer}>
            <Text style={styles.warning}>{WARNING_TEXT[w]}</Text>
          </NoticeSurface>
        ))}
        <TouchableOpacity
          onPress={() => navigation.navigate('StakingHelp')}
          accessibilityRole="button"
          accessibilityHint="Opens About staking"
          style={styles.about}
        >
          <Text style={styles.note}>
            Rewards come from the pool and are not guaranteed. Voi Wallet does
            not run or control any pool.
          </Text>
        </TouchableOpacity>
        {firstStakeAcknowledged ? (
          <View style={styles.actions}>
            <GlassButton
              label="Sign and stake"
              variant="primary"
              fullWidth
              disabled={submitting}
              onPress={onSign}
              testID="stake-sign"
            />
            <GlassButton
              label="Change amount"
              variant="secondary"
              fullWidth
              onPress={onEdit}
            />
          </View>
        ) : (
          // Asked once per install, before the first stake.
          <FirstStakeAcknowledgement
            onAcknowledge={acknowledgeFirstStake}
            onCancel={onEdit}
            onAbout={() => navigation.navigate('StakingHelp')}
          />
        )}
      </GlassCard>
    );
  };

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <UniversalHeader
        scrollY={scrollY}
        title="Stake"
        subtitle={name}
        showBackButton
        onBackPress={() => navigation.goBack()}
        showAccountSelector={false}
        onAccountSelectorPress={() => {}}
        rightAction={<StakingHelpButton />}
      />
      <Animated.ScrollView
        onScroll={onScroll}
        scrollEventThrottle={16}
        contentContainerStyle={tabBar.content(styles.content)}
        keyboardShouldPersistTaps="handled"
      >
        {phase === 'review' && review ? (
          renderReview(review)
        ) : (
          <GlassCard variant="medium" padding="md" style={styles.card}>
            <GlassInput
              value={amountText}
              onChangeText={onAmount}
              placeholder={`Amount (${config.nativeToken})`}
              keyboardType="decimal-pad"
              accessibilityLabel="Amount to stake"
              editable={phase === 'edit'}
              testID="stake-amount"
            />
            {maxAmount !== null && (
              <View style={[styles.maxRow, enlarged && styles.maxRowWrapped]}>
                <Text
                  style={[
                    styles.available,
                    enlarged ? WRAPPED_ROW_ITEM : styles.maxText,
                  ]}
                  maxFontSizeMultiplier={wordFit(format(maxAmount), 13)}
                >
                  Available to stake: {format(maxAmount)}
                </Text>
                <GlassButton
                  label="Max"
                  size="md"
                  variant="secondary"
                  onPress={() =>
                    onAmount(formatBaseUnitsToAmount(maxAmount, 6))
                  }
                />
              </View>
            )}
            {fundsFailed ? (
              <View style={styles.fundsError} testID="stake-funds-error">
                <NoticeSurface tone="error" style={styles.errorContainer}>
                  <Text style={styles.error}>
                    {
                      "Couldn't read this account's balance, so the amount can't be checked yet."
                    }
                  </Text>
                </NoticeSurface>
                <GlassButton
                  label="Retry"
                  size="md"
                  variant="secondary"
                  onPress={retryFunds}
                  testID="stake-funds-retry"
                />
              </View>
            ) : (
              !funds &&
              address && (
                <Text style={styles.note}>
                  {"Reading this account's balance…"}
                </Text>
              )
            )}
            {validator && (
              <SummaryRow
                label="Minimum entry"
                value={format(validator.config.minEntryStake)}
              />
            )}
            {storageFee !== null && storageFee > 0n && (
              <SummaryRow
                label="Storage fee (one time)"
                value={format(storageFee)}
                note="Added to your first Réti stake; non-refundable"
              />
            )}
            {requirement?.type === 'nfdSegment' && nfd.status !== 'met' && (
              <View style={styles.nfd}>
                <Text style={styles.note}>
                  Checking asks NFDomains, which receives this account’s
                  address.
                </Text>
                <GlassButton
                  label={
                    nfd.status === 'checking'
                      ? 'Checking…'
                      : 'Check eligibility'
                  }
                  variant="secondary"
                  size="md"
                  disabled={nfd.status === 'checking'}
                  onPress={() => void nfd.check()}
                  testID="stake-check-eligibility"
                />
                {nfd.status === 'notMet' && (
                  <NoticeSurface tone="warning" style={styles.warningContainer}>
                    <Text style={styles.warning}>
                      {"This account doesn't own a segment of this NFD."}
                    </Text>
                  </NoticeSurface>
                )}
                {nfd.status === 'error' && (
                  <NoticeSurface tone="warning" style={styles.warningContainer}>
                    <Text style={styles.warning}>
                      {"Couldn't check with NFDomains. Try again."}
                    </Text>
                  </NoticeSurface>
                )}
              </View>
            )}
            {check?.warnings.map((w) => (
              <NoticeSurface
                tone="warning"
                key={w}
                style={styles.warningContainer}
              >
                <Text style={styles.warning}>{WARNING_TEXT[w]}</Text>
              </NoticeSurface>
            ))}
            {(error ?? blockText) && (
              <NoticeSurface tone="error" style={styles.errorContainer}>
                <Text style={styles.error} testID="stake-blocked">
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
                testID="stake-continue"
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
    maxRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginTop: 8,
    },
    // Above the default text size Max moves below a text it doesn't fit
    // beside, right-aligned.
    maxRowWrapped: { flexWrap: 'wrap', justifyContent: 'flex-end', gap: 8 },
    maxText: { flexShrink: 1 },
    nfd: { gap: 8, marginTop: 8 },
    fundsError: { gap: 8, marginTop: 8, alignItems: 'flex-start' },
    note: {
      ...theme.typography.body,
      color: theme.colors.textSecondary,
      marginTop: theme.spacing.xs,
    },
    about: { minHeight: 44, justifyContent: 'center' },
    available: {
      fontSize: 13,
      color: theme.colors.textSecondary,
      marginTop: 4,
    },
    warningContainer: {
      padding: theme.spacing.sm,
      borderRadius: theme.borderRadius.md,
      marginTop: 4,
    },
    warning: {
      ...theme.typography.body,
      color: theme.colors.warning,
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
