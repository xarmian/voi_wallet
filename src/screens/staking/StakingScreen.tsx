import { useTabBarLayout } from '@/components/navigation/TabBarInsets';
/**
 * Staking: the Réti validators on the active network and the active account's
 * stakes, with a way to withdraw from each pool (WithdrawStakeScreen builds
 * and signs) and to claim a pool's pending reward token
 * (ClaimStakeRewardScreen).
 */
import { NoticeSurface } from '@/components/common/NoticeSurface';
import { useHeaderFrost } from '@/hooks/useHeaderFrost';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  useFocusEffect,
  useNavigation,
  useRoute,
  type RouteProp,
} from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { Ionicons } from '@/components/common/Ionicons';
import { NFTBackground } from '@/components/common/NFTBackground';
import UniversalHeader from '@/components/common/UniversalHeader';
import { GlassCard } from '@/components/common/GlassCard';
import { GlassInput } from '@/components/common/GlassInput';
import { ListEmptyState } from '@/components/common/ListEmptyState';
import { ErrorStateView } from '@/components/common/ErrorStateView';
import { CapabilityGate } from '@/components/network/CapabilityGate';
import { FilterChips } from '@/components/staking/FilterChips';
import { StakeGroupCard } from '@/components/staking/StakeGroupCard';
import { StakingHelpButton } from '@/components/staking/StakingHelpButton';
import { ValidatorRow } from '@/components/staking/ValidatorRow';
import {
  buildStakeGroups,
  type StakePool,
} from '@/components/staking/stakeGroups';
import { formatBaseUnits, toSeconds } from '@/components/staking/format';
import { useAssetUnit } from '@/components/staking/hooks';
import {
  DEFAULT_FILTERS,
  applyValidatorFilters,
  needsAllNames,
  type ValidatorFilters,
} from '@/components/staking/validatorFilters';
import { FIT_ONE_LINE, useEnlargedText } from '@/hooks/useEnlargedText';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { useTheme } from '@/contexts/ThemeContext';
import { Theme } from '@/constants/themes';
import type { WalletStackParamList } from '@/navigation/AppNavigator';
import type { Validator } from '@/services/reti/decode';
import { parseValidatorReference } from '@/services/reti/links';
import { useIsStakingEnabled } from '@/store/experimentalStore';
import { useCurrentNetworkConfig } from '@/store/networkStore';
import {
  useStakesFor,
  useStakingConstraints,
  useStakingListError,
  useStakingListFetchedAt,
  useStakingListStatus,
  useStakingLookups,
  useStakingNfdNames,
  useStakingPoolStates,
  useStakingStore,
  useStakingValidators,
} from '@/store/stakingStore';
import { useActiveAccount } from '@/store/walletStore';
import { parseAmountToBaseUnits, sanitizeAmountInput } from '@/utils/bigint';
import { resolveLocale } from '@/utils/formatting';

type Nav = NativeStackNavigationProp<WalletStackParamList, 'Staking'>;
type Route = RouteProp<WalletStackParamList, 'Staking'>;
type Tab = 'validators' | 'stakes';

/** Names read for the rows first on screen. */
const FIRST_NAMES = 15;

export default function StakingScreen() {
  const navigation = useNavigation<Nav>();
  // Staking is an experimental feature: leave while its setting is off,
  // outside the network gates so it also applies while one is showing.
  const stakingEnabled = useIsStakingEnabled();
  useEffect(() => {
    if (!stakingEnabled) navigation.goBack();
  }, [stakingEnabled, navigation]);
  return (
    <CapabilityGate capability="reti" title="Staking">
      <Staking />
    </CapabilityGate>
  );
}

function Staking() {
  const styles = useThemedStyles(createStyles);
  const { scrollY } = useHeaderFrost();
  const navigation = useNavigation<Nav>();
  const route = useRoute<Route>();
  const enlarged = useEnlargedText();
  const [tab, setTab] = useState<Tab>(route.params?.tab ?? 'validators');
  const loadValidators = useStakingStore((s) => s.loadValidators);

  useFocusEffect(
    useCallback(() => {
      void loadValidators();
    }, [loadValidators])
  );

  const tabButton = (value: Tab, label: string) => {
    const selected = tab === value;
    return (
      <TouchableOpacity
        style={[styles.tab, selected && styles.tabActive]}
        onPress={() => setTab(value)}
        accessibilityRole="tab"
        accessibilityLabel={label}
        accessibilityState={{ selected }}
        testID={`staking-tab-${value}`}
      >
        <Text
          style={[
            styles.tabText,
            selected && styles.tabTextActive,
            enlarged && styles.tabTextEnlarged,
          ]}
          {...(enlarged && FIT_ONE_LINE)}
        >
          {label}
        </Text>
      </TouchableOpacity>
    );
  };

  return (
    <NFTBackground>
      <SafeAreaView style={styles.container} edges={['top']}>
        <UniversalHeader
          scrollY={scrollY}
          title="Staking"
          showBackButton
          onBackPress={() => navigation.goBack()}
          showAccountSelector={false}
          onAccountSelectorPress={() => {}}
          rightAction={<StakingHelpButton />}
        />
        <View style={styles.tabs} accessibilityRole="tablist">
          {tabButton('validators', 'Validators')}
          {tabButton('stakes', 'My stakes')}
        </View>
        {tab === 'validators' ? (
          <ValidatorsTab scrollY={scrollY} />
        ) : (
          <MyStakesTab scrollY={scrollY} />
        )}
      </SafeAreaView>
    </NFTBackground>
  );
}

/** "Updated 14:05" for a stale list. */
function updatedAt(ms: number | null): string {
  if (ms === null) return '';
  const time = new Date(ms).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  });
  return `Updated ${time}`;
}

function StaleBanner({
  fetchedAt,
  onRetry,
}: {
  fetchedAt: number | null;
  onRetry: () => void;
}) {
  const styles = useThemedStyles(createStyles);
  return (
    <NoticeSurface
      tone="warning"
      accessibilityRole="alert"
      style={styles.staleBanner}
    >
      <Ionicons
        name="cloud-offline-outline"
        size={16}
        color={styles.staleText.color}
      />
      <Text style={styles.staleText}>
        Couldn&apos;t refresh. {updatedAt(fetchedAt)}
      </Text>
      <TouchableOpacity
        onPress={onRetry}
        style={styles.retry}
        accessibilityRole="button"
        accessibilityLabel="Retry loading staking data"
      >
        <Text style={styles.retryText}>Retry</Text>
      </TouchableOpacity>
    </NoticeSurface>
  );
}

/** Names for the rows that scroll into view (a stable module function). */
function loadVisibleNames({
  viewableItems,
}: {
  viewableItems: { item?: Validator | null }[];
}) {
  const visible = viewableItems
    .map((token) => token.item)
    .filter((item): item is Validator => !!item);
  void useStakingStore
    .getState()
    .loadNfdNames(
      visible.map((v) => ({ validatorId: v.id, nfdAppId: v.config.nfdForInfo }))
    );
}

type TabScrollProps = Pick<ReturnType<typeof useHeaderFrost>, 'scrollY'>;
function ValidatorsTab({ scrollY }: TabScrollProps) {
  const tabBar = useTabBarLayout();
  const styles = useThemedStyles(createStyles);
  const { theme } = useTheme();
  const navigation = useNavigation<Nav>();
  const config = useCurrentNetworkConfig();
  const locale = useMemo(() => resolveLocale(), []);
  const validators = useStakingValidators();
  const status = useStakingListStatus();
  const error = useStakingListError();
  const fetchedAt = useStakingListFetchedAt();
  const constraints = useStakingConstraints();
  const pools = useStakingPoolStates();
  const names = useStakingNfdNames();
  const lookups = useStakingLookups();
  const loadValidators = useStakingStore((s) => s.loadValidators);
  const loadNfdNames = useStakingStore((s) => s.loadNfdNames);
  const lookupValidator = useStakingStore((s) => s.lookupValidator);

  const [query, setQuery] = useState('');
  const [filters, setFilters] = useState<ValidatorFilters>(DEFAULT_FILTERS);
  const [minStakeOpen, setMinStakeOpen] = useState(false);
  const [minStakeText, setMinStakeText] = useState('');
  const [refreshing, setRefreshing] = useState(false);

  const reference = useMemo(() => parseValidatorReference(query), [query]);
  const text = reference === null ? query.trim().toLowerCase() : '';
  const now = toSeconds(fetchedAt);
  const nameEntries = useCallback(
    (list: readonly Validator[]) =>
      list.map((v) => ({ validatorId: v.id, nfdAppId: v.config.nfdForInfo })),
    []
  );

  const filtered = useMemo(
    () =>
      applyValidatorFilters(validators, filters, {
        constraints,
        pools,
        names,
        nowSeconds: now,
        text,
      }),
    [validators, filters, constraints, pools, names, now, text]
  );

  const wantsAllNames = needsAllNames(filters, text);
  useEffect(() => {
    if (wantsAllNames) void loadNfdNames(nameEntries(validators));
  }, [wantsAllNames, validators, loadNfdNames, nameEntries]);

  useEffect(() => {
    void loadNfdNames(nameEntries(filtered.slice(0, FIRST_NAMES)));
  }, [filtered, loadNfdNames, nameEntries]);

  const inList =
    reference !== null ? validators.find((v) => v.id === reference) : undefined;
  const lookup = reference !== null ? lookups[reference.toString()] : undefined;
  useEffect(() => {
    if (reference !== null && !inList && status === 'ready')
      void lookupValidator(reference);
  }, [reference, inList, status, lookupValidator]);

  const openValidator = useCallback(
    (id: bigint) =>
      navigation.navigate('ValidatorDetail', { validatorId: id.toString() }),
    [navigation]
  );
  const onRowPress = useCallback(
    (v: Validator) => openValidator(v.id),
    [openValidator]
  );

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await loadValidators({ force: true });
    } finally {
      setRefreshing(false);
    }
  }, [loadValidators]);

  const onMinStakeChange = (value: string) => {
    const clean = sanitizeAmountInput(value);
    if (clean === null) return;
    setMinStakeText(clean);
    let limit: bigint | null = null;
    try {
      limit = clean ? parseAmountToBaseUnits(clean, 6) : null;
    } catch {
      limit = null;
    }
    setFilters((f) => ({ ...f, maxMinStake: limit }));
  };

  const minStakeLabel =
    filters.maxMinStake === null
      ? null
      : `Min ≤ ${formatBaseUnits(filters.maxMinStake, 6, 2, locale)} ${config.nativeToken}`;

  const referenceRow = () => {
    if (reference === null) return null;
    const found =
      inList ?? (lookup?.status === 'found' ? lookup.validator : undefined);
    if (found)
      return (
        <GlassCard
          variant="medium"
          noBlur
          animated={false}
          padding="none"
          style={styles.referenceRow}
        >
          <Pressable
            style={({ pressed }) => [
              styles.referenceContent,
              styles.referenceTarget,
              pressed && styles.referencePressed,
            ]}
            onPress={() => openValidator(found.id)}
            accessibilityRole="button"
            accessibilityLabel={`Open validator ${found.id}`}
            testID="staking-open-reference"
          >
            <Ionicons
              name="open-outline"
              size={18}
              color={theme.colors.primary}
            />
            <Text style={styles.referenceText}>
              Open validator #{found.id.toString()}
            </Text>
          </Pressable>
        </GlassCard>
      );
    const message =
      lookup?.status === 'missing'
        ? `No validator #${reference} in the Réti registry`
        : lookup?.status === 'error'
          ? `Couldn't look up validator #${reference}`
          : `Looking up validator #${reference}…`;
    return (
      <View style={styles.referenceNoteContainer}>
        <Text style={styles.referenceNote}>{message}</Text>
      </View>
    );
  };

  const header = (
    <View>
      <View style={styles.search}>
        <GlassInput
          value={query}
          onChangeText={setQuery}
          placeholder="Validator id, NFD name or Réti link"
          leftIcon="search"
          autoCapitalize="none"
          autoCorrect={false}
          accessibilityLabel="Search validators"
          testID="staking-search"
        />
      </View>
      <FilterChips
        filters={filters}
        onChange={setFilters}
        minStakeLabel={minStakeLabel}
        onMinStakePress={() => setMinStakeOpen((open) => !open)}
      />
      {minStakeOpen && (
        <View style={styles.search}>
          <GlassInput
            value={minStakeText}
            onChangeText={onMinStakeChange}
            placeholder={`Largest minimum stake (${config.nativeToken})`}
            keyboardType="decimal-pad"
            accessibilityLabel="Largest minimum stake to show"
            testID="staking-min-stake"
          />
        </View>
      )}
      {status === 'error' && validators.length > 0 && (
        <StaleBanner fetchedAt={fetchedAt} onRetry={onRefresh} />
      )}
      {referenceRow()}
    </View>
  );

  const empty = () => {
    if (status === 'error' && validators.length === 0)
      return (
        <ErrorStateView
          error={error}
          onRetry={onRefresh}
          fallbackMessage="Couldn't load the validators."
        />
      );
    if (validators.length === 0)
      return (
        <View style={styles.loading}>
          <ActivityIndicator color={theme.colors.primary} />
          <Text style={styles.loadingText}>Loading validators…</Text>
        </View>
      );
    return (
      <ListEmptyState
        icon="filter-outline"
        title="No validators match"
        subtitle="Change the search or the filters."
      />
    );
  };

  const renderItem = useCallback(
    ({ item }: { item: Validator }) => (
      <ValidatorRow
        validator={item}
        name={names[item.id.toString()]}
        constraints={constraints}
        nativeToken={config.nativeToken}
        nowSeconds={now}
        locale={locale}
        onPress={onRowPress}
      />
    ),
    [names, constraints, config.nativeToken, now, locale, onRowPress]
  );

  return (
    <FlatList
      onScroll={(event) => {
        scrollY.set(event.nativeEvent.contentOffset.y);
      }}
      scrollEventThrottle={16}
      style={styles.list}
      data={filtered}
      keyExtractor={(v) => v.id.toString()}
      renderItem={renderItem}
      ListHeaderComponent={header}
      ListEmptyComponent={empty()}
      contentContainerStyle={tabBar.content(styles.listContent)}
      keyboardShouldPersistTaps="handled"
      onViewableItemsChanged={loadVisibleNames}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={onRefresh}
          tintColor={theme.colors.primary}
        />
      }
      initialNumToRender={12}
      windowSize={11}
      removeClippedSubviews={false}
    />
  );
}

function MyStakesTab({ scrollY }: TabScrollProps) {
  const tabBar = useTabBarLayout();
  const styles = useThemedStyles(createStyles);
  const { theme } = useTheme();
  const navigation = useNavigation<Nav>();
  const config = useCurrentNetworkConfig();
  const locale = useMemo(() => resolveLocale(), []);
  const account = useActiveAccount();
  const address = account?.address;
  const entry = useStakesFor(address);
  const validators = useStakingValidators();
  const listStatus = useStakingListStatus();
  const listError = useStakingListError();
  const pools = useStakingPoolStates();
  const names = useStakingNfdNames();
  const loadValidators = useStakingStore((s) => s.loadValidators);
  const loadMyStakes = useStakingStore((s) => s.loadMyStakes);
  const loadNfdNames = useStakingStore((s) => s.loadNfdNames);
  const [refreshing, setRefreshing] = useState(false);
  const registryAppId = BigInt(config.capabilities.reti?.registryAppId ?? 0);

  const listReady = validators.length > 0;
  // After the list, whose pools verify the stakes without further reads.
  useFocusEffect(
    useCallback(() => {
      if (address && listReady) void loadMyStakes(address);
    }, [address, listReady, loadMyStakes])
  );

  const { groups, unrecognized } = useMemo(
    () =>
      listReady
        ? buildStakeGroups(entry, validators, pools, registryAppId)
        : { groups: [], unrecognized: [] },
    [listReady, entry, validators, pools, registryAppId]
  );

  useEffect(() => {
    void loadNfdNames(
      groups.map((g) => ({
        validatorId: g.validatorId,
        nfdAppId: g.validator.config.nfdForInfo,
      }))
    );
  }, [groups, loadNfdNames]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await Promise.all([
        loadValidators({ force: true }),
        address ? loadMyStakes(address, { force: true }) : undefined,
      ]);
    } finally {
      setRefreshing(false);
    }
  }, [address, loadMyStakes, loadValidators]);

  const openValidator = useCallback(
    (id: bigint) =>
      navigation.navigate('ValidatorDetail', { validatorId: id.toString() }),
    [navigation]
  );
  const withdraw = useCallback(
    (pool: StakePool) =>
      navigation.navigate('WithdrawStake', {
        validatorId: pool.key.validatorId.toString(),
        poolId: pool.key.poolId.toString(),
        poolAppId: pool.key.poolAppId.toString(),
        networkId: config.id,
      }),
    [navigation, config.id]
  );
  const claim = useCallback(
    (pool: StakePool) =>
      navigation.navigate('ClaimStakeReward', {
        validatorId: pool.key.validatorId.toString(),
        poolId: pool.key.poolId.toString(),
        poolAppId: pool.key.poolAppId.toString(),
        networkId: config.id,
      }),
    [navigation, config.id]
  );

  const refresh = (
    <RefreshControl
      refreshing={refreshing}
      onRefresh={onRefresh}
      tintColor={theme.colors.primary}
    />
  );

  if (!address)
    return (
      <ListEmptyState
        icon="wallet-outline"
        title="No account selected"
        subtitle="Choose an account to see its stakes."
      />
    );

  const hasData = (entry?.fetchedAt ?? null) !== null;
  let body: React.ReactNode;
  if (entry?.status === 'error' && !hasData) {
    body = (
      <ErrorStateView
        error={entry.error}
        onRetry={onRefresh}
        fallbackMessage="Couldn't load your stakes."
      />
    );
  } else if (listStatus === 'error' && !listReady) {
    body = (
      <ErrorStateView
        error={listError}
        onRetry={onRefresh}
        fallbackMessage="Couldn't load the validators."
      />
    );
  } else if (!hasData || !listReady) {
    body = (
      <View style={styles.loading}>
        <ActivityIndicator color={theme.colors.primary} />
        <Text style={styles.loadingText}>Loading your stakes…</Text>
      </View>
    );
  } else if (groups.length === 0 && unrecognized.length === 0) {
    body = (
      <ListEmptyState
        icon="layers-outline"
        title="No stakes yet"
        subtitle="Stakes this account holds in Réti pools show here."
      />
    );
  } else {
    body = (
      <>
        {entry?.status === 'error' && (
          <StaleBanner fetchedAt={entry.fetchedAt} onRetry={onRefresh} />
        )}
        {groups.map((group) => (
          <StakeGroupWithToken
            key={group.validatorId.toString()}
            group={group}
            name={names[group.validatorId.toString()]}
            nativeToken={config.nativeToken}
            networkId={config.id}
            locale={locale}
            onPress={openValidator}
            onWithdraw={withdraw}
            onClaim={claim}
          />
        ))}
        {unrecognized.map((pool) => (
          <GlassCard
            key={`unrecognized-${pool.key.poolAppId}`}
            variant="medium"
            noBlur
            animated={false}
            padding="md"
            style={styles.unrecognized}
          >
            <View style={styles.referenceContent}>
              <Ionicons
                name="help-circle-outline"
                size={18}
                color={theme.colors.warning}
              />
              <Text style={styles.unrecognizedTitle}>Unrecognized pool</Text>
            </View>
            <Text style={styles.unrecognizedText}>
              App {pool.key.poolAppId.toString()}
              {pool.info
                ? ` · ${formatBaseUnits(pool.info.balance, 6, 6, locale)} ${config.nativeToken}`
                : ''}
            </Text>
          </GlassCard>
        ))}
      </>
    );
  }

  return (
    <ScrollView
      onScroll={(event) => {
        scrollY.set(event.nativeEvent.contentOffset.y);
      }}
      scrollEventThrottle={16}
      style={styles.list}
      contentContainerStyle={tabBar.content(styles.listContent)}
      refreshControl={refresh}
    >
      {body}
    </ScrollView>
  );
}

function StakeGroupWithToken(
  props: Omit<React.ComponentProps<typeof StakeGroupCard>, 'rewardToken'> & {
    networkId: string;
  }
) {
  const { networkId, ...rest } = props;
  const unit = useAssetUnit(
    networkId,
    props.group.validator.config.rewardTokenId
  );
  return <StakeGroupCard {...rest} rewardToken={unit} />;
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: { flex: 1 },
    tabs: {
      flexDirection: 'row',
      marginHorizontal: theme.spacing.md,
      marginBottom: theme.spacing.xs,
      borderRadius: theme.borderRadius.md,
      backgroundColor: theme.glassLevels[2].fill,
      borderColor: theme.glassLevels[2].border,
      borderWidth: 1,
      padding: 4,
    },
    tab: {
      minHeight: 44,
      justifyContent: 'center',
      flex: 1,
      alignItems: 'center',
      paddingVertical: 8,
      borderRadius: theme.borderRadius.sm,
    },
    tabActive: { backgroundColor: theme.colors.primary, ...theme.shadows.sm },
    tabText: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '500',
      color: theme.colors.textSecondary,
    },
    tabTextActive: { color: theme.colors.buttonText, fontWeight: '600' },
    // The label is fitted to its box: the whole tab.
    tabTextEnlarged: {
      alignSelf: 'stretch',
      textAlign: 'center',
      marginHorizontal: 6,
    },
    list: { flex: 1 },
    listContent: {
      paddingHorizontal: theme.spacing.md,
      paddingBottom: 32,
      flexGrow: 1,
    },
    search: { paddingVertical: theme.spacing.xs },
    loading: {
      backgroundColor: theme.glassLevels[2].fill,
      borderRadius: theme.borderRadius.xl,
      marginTop: theme.spacing.sm,
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: 80,
    },
    loadingText: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
      marginTop: 12,
    },
    staleBanner: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      borderRadius: theme.borderRadius.md,
      paddingVertical: 8,
      paddingHorizontal: 12,
      marginVertical: theme.spacing.xs,
    },
    staleText: {
      flex: 1,
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.warning,
    },
    retry: {
      minWidth: 44,
      minHeight: 44,
      alignItems: 'center',
      justifyContent: 'center',
    },
    retryText: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      color: theme.colors.primaryDark,
    },
    referenceRow: { marginVertical: theme.spacing.xs },
    referenceTarget: { padding: theme.spacing.md },
    referencePressed: { opacity: 0.85 },
    referenceContent: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    referenceText: {
      flexShrink: 1,
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      color: theme.colors.primaryDark,
    },
    referenceNoteContainer: {
      backgroundColor: theme.glassLevels[2].fill,
      borderRadius: theme.borderRadius.md,
      paddingVertical: theme.spacing.sm,
    },
    referenceNote: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
      textAlign: 'center',
    },
    unrecognized: { marginBottom: theme.spacing.sm },
    unrecognizedTitle: {
      flexShrink: 1,
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      color: theme.colors.text,
    },
    unrecognizedText: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
      marginTop: 4,
    },
  });
