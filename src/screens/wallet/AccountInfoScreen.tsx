import { useTabBarLayout } from '@/components/navigation/TabBarInsets';
import { getNetworkConfig } from '@/services/network/config';
import React, { useState, useEffect, useCallback } from 'react';
import {
  View,
  Text,
  StyleSheet,
  type TextStyle,
  ScrollView,
  RefreshControl,
  ActivityIndicator,
  Dimensions,
  TouchableOpacity,
} from 'react-native';
import { useNavigation, RouteProp, useRoute } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { Ionicons } from '@/components/common/Ionicons';
import { SafeAreaView } from 'react-native-safe-area-context';
import Svg, { Circle, Path } from 'react-native-svg';
import { WalletStackParamList } from '@/navigation/AppNavigator';
import { computePieSlices } from '@/utils/pieChartGeometry';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { FIT_ONE_LINE } from '@/hooks/useEnlargedText';
import { Theme } from '@/constants/themes';
import {
  useActiveAccount,
  useAccountEnvoiName,
  useActiveAccountBalance,
  useWalletStore,
} from '@/store/walletStore';
import {
  useAvailableNetworks,
  useCurrentNetwork,
  useCurrentNetworkConfig,
} from '@/store/networkStore';
import { useNetworkRekeyStatus } from '@/store/useNetworkRekeyStatus';
import {
  useRekeyDisplayStatuses,
  type RekeyDisplayEntry,
} from '@/store/rekeyDisplayStatus';
import { formatCurrency } from '@/utils/formatting';
import { isAccountNotFoundError } from '@/utils/errorMapping';
import EnvoiProfileCard from '@/components/envoi/EnvoiProfileCard';
import { NetworkService } from '@/services/network';
import { MimirApiService } from '@/services/mimir';
import type { NetworkId } from '@/types/network';
import {
  accountKeyTypeLabel,
  mimirKeyTypeOf,
  type KeyTypeRekey,
  type MimirKeyType,
} from '@/utils/accountKeyType';
import { redactError } from '@/utils/logRedaction';
import type { AssetBalance } from '@/types/wallet';
import { EnvoiService } from '@/services/envoi';
import { NFTBackground } from '@/components/common/NFTBackground';
import { BalanceRefreshIndicator } from '@/components/common/BalanceRefreshIndicator';
import Animated from 'react-native-reanimated';
import { useHeaderFrost } from '@/hooks/useHeaderFrost';
import { GlassSurface } from '@/components/common/GlassSurface';
import NativeTokenIcon from '@/components/common/NativeTokenIcon';
import UniversalHeader from '@/components/common/UniversalHeader';
import { useTheme } from '@/contexts/ThemeContext';

type AccountInfoScreenRouteProp = RouteProp<
  WalletStackParamList,
  'AccountInfo'
>;

interface AssetDistribution {
  name: string;
  population: number;
  color: string;
  percentage: number; // Percentage of total portfolio
  assetSymbol: string; // Symbol for display in detailed list
  imageUrl?: string; // Asset image URL for detailed list
}

interface NetworkStats {
  networkId: NetworkId;
  networkName: string;
  nativeBalance: bigint;
  assetCount: number;
  usdValue: number;
  nativeSymbol: string;
}

const screenWidth = Dimensions.get('window').width;

/**
 * Categorical chart palette: these encode series identity, not a semantic theme
 * role, so they stay independent of the active palette. Every entry must be a
 * distinct hue — index 6 previously repeated index 0's '#FF6384', which
 * silently gave a seventh slice the first slice's colour.
 *
 * Exported so the distinctness invariant can be asserted in a test.
 */
export const ASSET_DISTRIBUTION_COLORS = [
  '#FF6384',
  '#36A2EB',
  '#FFCE56',
  '#4BC0C0',
  '#9966FF',
  '#FF9F40',
  '#2ECC71',
  '#C9CBCF',
];

// Asset-distribution pie layout. These reproduce the resolved geometry of the
// react-native-chart-kit `PieChart` this replaced, measured from its emitted
// SVG rather than assumed: radius = height / 2.5, and the wedge group is
// translated to (width / 2 / 2 + paddingLeft, height / 2) — deliberately
// left-of-centre, because chart-kit reserved the right half for its own legend.
// Ours stays hand-rolled below the chart, so the offset is kept purely for
// visual parity.
const PIE_CHART_WIDTH = screenWidth - 60;
const PIE_CHART_HEIGHT = 220;
const PIE_CHART_PADDING_LEFT = 15;
const PIE_RADIUS = PIE_CHART_HEIGHT / 2.5;
const PIE_CENTER_X = PIE_CHART_WIDTH / 4 + PIE_CHART_PADDING_LEFT;
const PIE_CENTER_Y = PIE_CHART_HEIGHT / 2;

/**
 * Asset-distribution pie. Slice geometry comes from the pure `computePieSlices`
 * helper; this component only maps descriptors onto SVG elements and colours
 * them from the distribution, in array order, so the hand-rolled legend below
 * stays aligned with the wedges.
 *
 * Exported for the render smoke test.
 */
export function AssetDistributionPie({ data }: { data: AssetDistribution[] }) {
  const slices = computePieSlices({
    values: data.map((item) => item.population),
    radius: PIE_RADIUS,
    cx: PIE_CENTER_X,
    cy: PIE_CENTER_Y,
  });

  return (
    <Svg width={PIE_CHART_WIDTH} height={PIE_CHART_HEIGHT}>
      {slices.map((slice) =>
        slice.isFullCircle ? (
          <Circle
            key={slice.index}
            cx={PIE_CENTER_X}
            cy={PIE_CENTER_Y}
            r={PIE_RADIUS}
            fill={data[slice.index].color}
          />
        ) : (
          <Path
            key={slice.index}
            d={slice.path}
            fill={data[slice.index].color}
          />
        )
      )}
    </Svg>
  );
}

/** One network's display status, as the key-type label reads it. */
function keyTypeRekeyOf(entry: RekeyDisplayEntry | undefined): KeyTypeRekey {
  if (!entry) return { status: 'loading' };
  if (entry.status === 'delegated' && entry.authAddress)
    return { status: 'delegated', authAddress: entry.authAddress };
  if (entry.status === 'self') return { status: 'self' };
  return { status: 'failed' };
}

/** How long ago `createdMs` was, in days, months and years. */
function formatAccountAge(createdMs: number, nowMs: number): string {
  const days = Math.floor((nowMs - createdMs) / (1000 * 60 * 60 * 24));
  if (days < 30) return `${days} days`;
  if (days < 365) {
    const months = Math.floor(days / 30);
    const remainingDays = days % 30;
    return remainingDays > 0
      ? `${months} months ${remainingDays} days`
      : `${months} months`;
  }
  const years = Math.floor(days / 365);
  const yearText = `${years} year${years > 1 ? 's' : ''}`;
  const remainingDays = days % 365;
  if (remainingDays < 30)
    return remainingDays > 0 ? `${yearText} ${remainingDays} days` : yearText;
  const months = Math.floor(remainingDays / 30);
  const monthText = `${months} month${months > 1 ? 's' : ''}`;
  const remainder = remainingDays % 30;
  return remainder > 0
    ? `${yearText} ${monthText} ${remainder} days`
    : `${yearText} ${monthText}`;
}

export default function AccountInfoScreen() {
  const tabBar = useTabBarLayout();
  const [refreshing, setRefreshing] = useState(false);
  // Each read is kept with the address and network it was made for, and
  // shown only while both still match, so a late answer never describes
  // another network.
  const [chainAccount, setChainAccount] = useState<{
    key: string;
    info: any;
  } | null>(null);
  const [age, setAge] = useState<{ key: string; text: string } | null>(null);
  // Display only: Mimir's key type, read only on a network that has Mimir.
  const [mimirKeyType, setMimirKeyType] = useState<{
    key: string;
    mimir: MimirKeyType;
  } | null>(null);
  const route = useRoute<AccountInfoScreenRouteProp>();
  const navigation =
    useNavigation<NativeStackNavigationProp<WalletStackParamList>>();
  const styles = useThemedStyles(createStyles);
  const { scrollY, onScroll } = useHeaderFrost();
  const { theme } = useTheme();

  const activeAccount = useActiveAccount();

  // Use route param address if provided, otherwise use active account
  const routeParams = route.params as { address?: string } | undefined;
  const displayAddress = routeParams?.address || activeAccount?.address;
  const isOwnAccount =
    !routeParams?.address || routeParams.address === activeAccount?.address;
  // The active account's balance on the active network.
  const {
    balance: activeBalance,
    isLoading: isBalanceLoading,
    isRefreshingStale,
  } = useActiveAccountBalance();
  // Another account's profile must not show the active account's holdings.
  const accountBalance = isOwnAccount ? activeBalance : undefined;
  const currentNetworkConfig = useCurrentNetworkConfig();
  const currentNetwork = useCurrentNetwork();
  const availableNetworks = useAvailableNetworks();
  const walletAccounts = useWalletStore((state) => state.wallet?.accounts);
  const hasMimir = Boolean(currentNetworkConfig.capabilities.mimir);
  const readKey = `${displayAddress ?? ''}:${currentNetwork}`;

  // For viewing other accounts, we need to fetch their Envoi name separately
  const {
    nameInfo: envoiNameInfo,
    isLoading: isEnvoiLoading,
    reload: reloadEnvoiName,
  } = useAccountEnvoiName(activeAccount?.id || '');

  const [otherAccountEnvoiInfo, setOtherAccountEnvoiInfo] = useState<any>(null);
  const [isLoadingOtherAccountEnvoi, setIsLoadingOtherAccountEnvoi] =
    useState(false);

  // Load Envoi info for other accounts
  useEffect(() => {
    if (!isOwnAccount && displayAddress) {
      let canceled = false;
      const loadOtherAccountEnvoi = async () => {
        setIsLoadingOtherAccountEnvoi(true);
        setOtherAccountEnvoiInfo(null);
        try {
          const envoiService = EnvoiService.forNetwork(currentNetwork);

          const info = (await envoiService?.getName(displayAddress)) ?? null;
          if (canceled) return;
          console.log('Loaded Envoi info for other account:', info);
          setOtherAccountEnvoiInfo(info);
        } catch (error) {
          console.error('Failed to load Envoi info for other account:', error);
        } finally {
          if (!canceled) setIsLoadingOtherAccountEnvoi(false);
        }
      };
      loadOtherAccountEnvoi();
      return () => {
        canceled = true;
      };
    } else {
      setOtherAccountEnvoiInfo(null);
    }
  }, [isOwnAccount, displayAddress, currentNetwork]);

  const displayEnvoiInfo = isOwnAccount ? envoiNameInfo : otherAccountEnvoiInfo;
  const displayEnvoiLoading = isOwnAccount
    ? isEnvoiLoading
    : isLoadingOtherAccountEnvoi;

  const loadAccountBalance = useWalletStore(
    (state) => state.loadAccountBalance
  );

  // Age from this network's indexer; "Unable to determine" when it names no
  // creation, or the read fails.
  const loadAccountAge = useCallback(
    async (address: string, network: NetworkId) => {
      let text = 'Unable to determine';
      try {
        const createdAt =
          await NetworkService.getInstance(network).getAccountCreatedAt(
            address
          );
        if (createdAt !== null) text = formatAccountAge(createdAt, Date.now());
      } catch (error) {
        console.warn('Failed to read the account age:', redactError(error));
      }
      setAge({ key: `${address}:${network}`, text });
    },
    []
  );

  const loadMimirKeyType = useCallback(
    async (address: string, network: NetworkId) => {
      // A failed read stays a failed read: it is never taken as "Standard".
      let mimir: MimirKeyType = { read: false };
      try {
        const service = MimirApiService.forNetwork(network);
        if (service)
          mimir = mimirKeyTypeOf(await service.getAccountInfo(address));
      } catch (error) {
        console.warn('Failed to read the key type:', redactError(error));
      }
      setMimirKeyType({ key: `${address}:${network}`, mimir });
    },
    []
  );

  // Algod reads on the active network only.
  const loadAccountInfo = useCallback(async () => {
    if (!displayAddress) return;
    let info: any = null;
    try {
      info =
        await NetworkService.getInstance(currentNetwork).getAccountInfo(
          displayAddress
        );
    } catch (error) {
      console.error('Failed to load account info:', redactError(error));
      // TASK-41: classified, not string-matched against one algod message.
      if (isAccountNotFoundError(error)) {
        info = {
          address: displayAddress,
          amount: 0,
          status: 'Offline',
          round: null,
        };
      }
    }
    if (info)
      setChainAccount({ key: `${displayAddress}:${currentNetwork}`, info });
  }, [displayAddress, currentNetwork]);

  // USD value of one held asset (not the native token).
  const calculateAssetValue = useCallback((asset: AssetBalance): number => {
    if (!asset.usdValue || !asset.amount) return 0;
    const unitPrice = parseFloat(asset.usdValue);
    const amount =
      typeof asset.amount === 'bigint' ? Number(asset.amount) : asset.amount;
    return (amount / 10 ** asset.decimals) * unitPrice;
  }, []);

  // USD value of the native token on the active network.
  const nativeDecimals = currentNetworkConfig.nativeDecimals;
  const calculateNativeValue = useCallback((): number => {
    const nativePrice = accountBalance?.nativePrice;
    if (!accountBalance || !nativePrice || !accountBalance.amount) return 0;
    const amount =
      typeof accountBalance.amount === 'bigint'
        ? Number(accountBalance.amount)
        : accountBalance.amount;
    return (amount / 10 ** nativeDecimals) * nativePrice;
  }, [accountBalance, nativeDecimals]);

  const nativeToken = currentNetworkConfig.nativeToken;
  const generateAssetDistribution = useCallback((): AssetDistribution[] => {
    if (!accountBalance) return [];

    const data: AssetDistribution[] = [];
    const colors = ASSET_DISTRIBUTION_COLORS;
    let colorIndex = 0;

    const entries = [
      { symbol: nativeToken, value: calculateNativeValue() },
      ...(accountBalance.assets ?? []).map((asset) => ({
        symbol:
          asset.symbol ||
          asset.unitName ||
          asset.name ||
          `Asset ${asset.assetId}`,
        value: calculateAssetValue(asset),
        imageUrl: asset.imageUrl,
      })),
    ].filter((entry) => entry.value >= 0.01); // Filter dust

    // Calculate total portfolio value first
    const totalValue = entries.reduce((sum, entry) => sum + entry.value, 0);

    entries.forEach((entry) => {
      const percentage = totalValue > 0 ? (entry.value / totalValue) * 100 : 0;
      data.push({
        name: `${entry.symbol} (${percentage.toFixed(1)}%)`,
        population: Math.round(entry.value * 100) / 100,
        color: colors[colorIndex % colors.length],
        percentage,
        assetSymbol: entry.symbol,
        imageUrl: 'imageUrl' in entry ? entry.imageUrl : undefined,
      });
      colorIndex++;
    });

    // Sort by value descending
    return data.sort((a, b) => b.population - a.population);
  }, [accountBalance, nativeToken, calculateNativeValue, calculateAssetValue]);

  const getAssetsUsdValue = useCallback((): number => {
    if (!accountBalance) return 0;
    return (accountBalance.assets ?? []).reduce(
      (sum, asset) => sum + calculateAssetValue(asset),
      0
    );
  }, [accountBalance, calculateAssetValue]);

  const getTotalUsdValue = useCallback(
    (): string => formatCurrency(calculateNativeValue() + getAssetsUsdValue()),
    [calculateNativeValue, getAssetsUsdValue]
  );

  // One card: the active network.
  const getNetworkBreakdown = useCallback((): NetworkStats[] => {
    if (!accountBalance) return [];
    return [
      {
        networkId: currentNetworkConfig.id,
        networkName: currentNetworkConfig.name,
        nativeBalance: BigInt(accountBalance.amount),
        assetCount: 1 + (accountBalance.assets?.length ?? 0),
        usdValue: calculateNativeValue() + getAssetsUsdValue(),
        nativeSymbol: currentNetworkConfig.nativeToken,
      },
    ];
  }, [
    accountBalance,
    currentNetworkConfig,
    calculateNativeValue,
    getAssetsUsdValue,
  ]);

  const navigateToMyAccount = () => {
    navigation.navigate('AccountInfo', {});
  };

  const getConsensusStatus = (accountInfo: any) => {
    if (!accountInfo) return 'Unknown';
    return accountInfo.status === 'Online'
      ? 'Online (Participating)'
      : 'Offline';
  };

  const getKeyExpirationInfo = (accountInfo: any) => {
    // Check both camelCase and kebab-case versions
    const participation = accountInfo?.participation;
    if (!participation || !accountInfo?.round) {
      return null;
    }

    const lastValidRound =
      participation.voteLastValid || participation['vote-last-valid'];
    if (!lastValidRound) {
      return null;
    }

    const lastValidRoundNumber = Number(lastValidRound); // Convert BigInt to number
    const currentRoundNumber = Number(accountInfo.round); // Convert BigInt to number

    // Calculate seconds from now until expiration
    const SECONDS_PER_ROUND = 2.8;
    const roundsUntilExpiration = lastValidRoundNumber - currentRoundNumber;
    const secondsUntilExpiration = roundsUntilExpiration * SECONDS_PER_ROUND;

    // Calculate expiration date from now
    const now = new Date();
    const expirationDate = new Date(
      now.getTime() + secondsUntilExpiration * 1000
    );

    const result = {
      round: lastValidRoundNumber,
      date: expirationDate.toLocaleDateString(),
      time: expirationDate.toLocaleTimeString(),
      secondsUntilExpiration: Math.floor(secondsUntilExpiration),
    };

    return result;
  };

  const onRefresh = async () => {
    if (!displayAddress) return;

    setRefreshing(true);
    if (isOwnAccount && activeAccount) {
      await Promise.allSettled([
        loadAccountBalance(activeAccount.id, true),
        reloadEnvoiName(),
        loadAccountInfo(),
      ]);
    } else {
      await loadAccountInfo();
    }
    setRefreshing(false);
  };

  useEffect(() => {
    if (displayAddress) {
      loadAccountInfo();
      void loadAccountAge(displayAddress, currentNetwork);
      if (hasMimir) void loadMimirKeyType(displayAddress, currentNetwork);
      if (isOwnAccount && activeAccount) {
        reloadEnvoiName();
        loadAccountBalance(activeAccount.id);
      }
    }
  }, [
    displayAddress,
    currentNetwork,
    hasMimir,
    isOwnAccount,
    activeAccount,
    loadAccountInfo,
    loadAccountAge,
    loadMimirKeyType,
    reloadEnvoiName,
    loadAccountBalance,
  ]);

  // The key type, per network: the active network's row, then one read-only
  // line for each other network the person can use. Statuses are read
  // through the rekey status service (useNetworkRekeyStatus fetches them)
  // and shown from the display status it records, which tells a read not
  // yet made from one that failed.
  useNetworkRekeyStatus(displayAddress ?? '');
  const otherNetworks = availableNetworks.filter((id) => id !== currentNetwork);
  const [activeRekey, ...otherRekeys] = useRekeyDisplayStatuses(
    displayAddress ?? '',
    [currentNetwork, ...otherNetworks]
  );
  const accounts = walletAccounts ?? [];
  const viewedAccount = accounts.find((a) => a.address === displayAddress);
  const mimirRead = mimirKeyType?.key === readKey ? mimirKeyType : undefined;
  const keyTypeLabel =
    hasMimir && !mimirRead
      ? null
      : accountKeyTypeLabel({
          account: viewedAccount,
          rekey: keyTypeRekeyOf(activeRekey),
          accounts,
          mimir: mimirRead?.mimir,
          networkName: currentNetworkConfig.name,
        });
  const otherNetworkLines = otherNetworks.flatMap((id, index) => {
    const name = getNetworkConfig(id).name;
    const label = accountKeyTypeLabel({
      account: viewedAccount,
      rekey: keyTypeRekeyOf(otherRekeys[index]),
      accounts,
      networkName: name,
    });
    return label ? [{ id, text: `On ${name}: ${label}` }] : [];
  });
  const accountAge = age?.key === readKey ? age.text : 'Loading...';
  const accountInfo = chainAccount?.key === readKey ? chainAccount.info : null;

  const assetDistribution = generateAssetDistribution();
  const totalValue = getTotalUsdValue();
  const networkStats = getNetworkBreakdown();
  // A figure read from the balance. Without one it is never drawn as 0.
  const renderBalanceStat = (
    value: string | number,
    valueStyle: TextStyle = styles.statValue,
    fit?: typeof FIT_ONE_LINE
  ) =>
    accountBalance ? (
      <Text style={valueStyle} {...fit}>
        {value}
      </Text>
    ) : isBalanceLoading ? (
      <ActivityIndicator size="small" color={theme.colors.primary} />
    ) : (
      <Text style={valueStyle}>—</Text>
    );

  if (!displayAddress) {
    return (
      <NFTBackground>
        <SafeAreaView
          style={[styles.container, tabBar.aboveBar]}
          edges={['top']}
        >
          <UniversalHeader
            title="Account Information"
            showBackButton
            onBackPress={() => navigation.goBack()}
            showAccountSelector={false}
            onAccountSelectorPress={() => {}}
          />
          <View style={styles.loadingContainer}>
            <Text style={styles.errorText}>No account found</Text>
          </View>
        </SafeAreaView>
      </NFTBackground>
    );
  }

  return (
    <NFTBackground>
      <SafeAreaView style={styles.container} edges={['top']}>
        <UniversalHeader
          scrollY={scrollY}
          title={isOwnAccount ? 'Account Information' : 'User Profile'}
          showBackButton
          onBackPress={() => navigation.goBack()}
          showAccountSelector={false}
          onAccountSelectorPress={() => {}}
          rightAction={
            !isOwnAccount ? (
              <TouchableOpacity
                style={styles.searchButton}
                onPress={navigateToMyAccount}
                accessibilityRole="button"
                accessibilityLabel="Show my account info"
              >
                <Ionicons
                  name="person"
                  size={24}
                  color={theme.colors.primaryDark}
                />
              </TouchableOpacity>
            ) : undefined
          }
        />

        <Animated.ScrollView
          onScroll={onScroll}
          scrollEventThrottle={16}
          style={styles.scrollView}
          contentContainerStyle={tabBar.content(styles.content)}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={onRefresh}
              tintColor={theme.colors.primary}
            />
          }
        >
          {/* Account Profile */}
          <GlassSurface level={2} style={styles.profile}>
            <EnvoiProfileCard
              embedded
              address={displayAddress}
              name={displayEnvoiInfo?.name}
              envoiProfile={displayEnvoiInfo}
              isLoading={displayEnvoiLoading}
              title={isOwnAccount ? 'Account Information' : 'User Profile'}
              showVerifiedBadge={false}
            />

            {/* Account Stats */}
            <View style={styles.statsContainer}>
              {isOwnAccount && (
                <>
                  <View style={styles.portfolio}>
                    <View style={styles.statLabelRow}>
                      <Text style={[styles.statLabel, styles.statLabelInRow]}>
                        Total Portfolio
                      </Text>
                      {isRefreshingStale && <BalanceRefreshIndicator />}
                    </View>
                    {renderBalanceStat(
                      totalValue,
                      styles.portfolioValue,
                      FIT_ONE_LINE
                    )}
                  </View>

                  <View style={[styles.statCard, styles.dividedStat]}>
                    <Text style={styles.statLabel}>Total Assets</Text>
                    {/* The native token plus every held asset. */}
                    {renderBalanceStat(
                      1 + (accountBalance?.assets?.length ?? 0)
                    )}
                  </View>
                </>
              )}

              <View style={styles.statCard}>
                <Text style={styles.statLabel}>Account Age</Text>
                <Text style={styles.statValue}>{accountAge}</Text>
              </View>
            </View>
          </GlassSurface>

          <GlassSurface level={2} style={styles.card}>
            <Text style={styles.statLabel}>{currentNetworkConfig.name}</Text>
            {keyTypeLabel ? (
              <Text style={styles.statValue}>{keyTypeLabel}</Text>
            ) : (
              <ActivityIndicator size="small" color={theme.colors.primary} />
            )}
            {otherNetworkLines.map((line) => (
              <Text key={line.id} style={styles.otherNetworkLine}>
                {line.text}
              </Text>
            ))}
          </GlassSurface>

          {/* Network Breakdown */}
          {networkStats.length > 0 && (
            <GlassSurface level={2} style={styles.card}>
              <Text style={styles.cardTitle}>Network Breakdown</Text>
              {networkStats.map((network) => (
                <View key={network.networkId} style={styles.networkRow}>
                  <View style={styles.networkHeader}>
                    <NativeTokenIcon
                      config={currentNetworkConfig}
                      style={styles.networkIcon}
                    />
                    <View style={styles.networkBadge}>
                      <Text style={styles.networkBadgeText}>
                        {network.nativeSymbol}
                      </Text>
                    </View>
                    <Text style={styles.networkName}>
                      {network.networkName}
                    </Text>
                  </View>
                  <View style={styles.networkStats}>
                    <View style={styles.networkStatItem}>
                      <Text style={styles.networkStatLabel}>Balance</Text>
                      <Text style={styles.networkStatValue} {...FIT_ONE_LINE}>
                        {(Number(network.nativeBalance) / 1_000_000).toFixed(2)}{' '}
                        {network.nativeSymbol}
                      </Text>
                    </View>
                    <View style={styles.networkStatCenter}>
                      <Text style={styles.networkStatLabel}>Assets</Text>
                      <Text style={styles.networkStatValue}>
                        {network.assetCount}
                      </Text>
                    </View>
                    <View
                      style={[styles.networkStatItem, styles.networkStatEnd]}
                    >
                      <Text style={styles.networkStatLabel}>Value</Text>
                      <Text style={styles.networkStatValue} {...FIT_ONE_LINE}>
                        {formatCurrency(network.usdValue)}
                      </Text>
                    </View>
                  </View>
                </View>
              ))}
            </GlassSurface>
          )}

          {/* Consensus participation on the active network */}
          {accountInfo && (
            <GlassSurface level={2} style={styles.card}>
              <View style={styles.consensusHeader}>
                <View style={styles.consensusIcon}>
                  <Ionicons
                    name="globe-outline"
                    size={22}
                    color={theme.colors.primaryDark}
                  />
                </View>
                <Text style={styles.consensusTitle}>
                  Consensus Participation
                </Text>
                <Text style={styles.consensusStatus}>
                  Status: {getConsensusStatus(accountInfo)}
                </Text>
              </View>
              <View style={styles.networkParticipationSection}>
                <View style={styles.networkHeader}>
                  <View style={styles.networkBadge}>
                    <Text style={styles.networkBadgeText}>
                      {currentNetworkConfig.nativeToken}
                    </Text>
                  </View>
                  <Text style={styles.networkName}>
                    {currentNetworkConfig.name}
                  </Text>
                </View>
                {(() => {
                  const keyExpiration = getKeyExpirationInfo(accountInfo);
                  return (
                    keyExpiration && (
                      <View style={styles.participationDetails}>
                        <Text style={styles.participationText}>
                          Key Expires: Round {keyExpiration.round}
                        </Text>
                        <Text style={styles.participationText}>
                          Expiration: {keyExpiration.date} at{' '}
                          {keyExpiration.time}
                        </Text>
                        {keyExpiration.secondsUntilExpiration > 0 && (
                          <Text style={styles.participationText}>
                            Time Remaining:{' '}
                            {Math.floor(
                              keyExpiration.secondsUntilExpiration / 86400
                            )}{' '}
                            days,{' '}
                            {Math.floor(
                              (keyExpiration.secondsUntilExpiration % 86400) /
                                3600
                            )}{' '}
                            hours
                          </Text>
                        )}
                      </View>
                    )
                  );
                })()}
              </View>
            </GlassSurface>
          )}

          {/* Asset Distribution Chart */}
          {assetDistribution.length > 0 && (
            <GlassSurface level={2} style={styles.card}>
              <Text style={styles.cardTitle}>Asset Distribution</Text>
              <View style={styles.pieChartWrapper}>
                <AssetDistributionPie data={assetDistribution} />
              </View>
              <ScrollView
                style={styles.legendScrollContainer}
                nestedScrollEnabled={true}
              >
                <View style={styles.legendContainer}>
                  {assetDistribution.map((asset, index) => (
                    <View key={index} style={styles.legendItem}>
                      <View
                        style={[
                          styles.legendColor,
                          { backgroundColor: asset.color },
                        ]}
                      />
                      <Text style={styles.legendText} numberOfLines={2}>
                        {asset.name}
                      </Text>
                      <Text style={styles.legendValue}>
                        {formatCurrency(asset.population)}
                      </Text>
                    </View>
                  ))}
                </View>
              </ScrollView>
            </GlassSurface>
          )}
        </Animated.ScrollView>
      </SafeAreaView>
    </NFTBackground>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: {
      flex: 1,
    },
    scrollView: {
      flex: 1,
    },
    content: {
      padding: theme.spacing.md,
      paddingBottom: theme.spacing.xxl,
    },
    loadingContainer: {
      flex: 1,
      justifyContent: 'center',
      alignItems: 'center',
    },
    errorText: {
      fontSize: 16,
      color: theme.colors.textMuted,
    },
    headerCard: {
      backgroundColor: theme.colors.card,
      borderRadius: theme.borderRadius.lg,
      padding: theme.spacing.lg,
      marginBottom: theme.spacing.md,
    },
    accountHeader: {
      flexDirection: 'row',
      alignItems: 'center',
    },
    accountDetails: {
      marginLeft: theme.spacing.md,
      flex: 1,
    },
    accountName: {
      fontSize: 22,
      fontWeight: 'bold',
      color: theme.colors.primary,
      marginBottom: 4,
    },
    accountAddress: {
      fontSize: 18,
      fontWeight: '600',
      color: theme.colors.text,
      marginBottom: 4,
    },
    accountType: {
      fontSize: 14,
      color: theme.colors.textMuted,
    },
    loadingRow: {
      flexDirection: 'row',
      alignItems: 'center',
      marginBottom: 4,
    },
    loadingText: {
      fontSize: 14,
      color: theme.colors.textMuted,
      marginLeft: theme.spacing.sm,
    },
    profile: {
      borderRadius: theme.borderRadius.xl,
      marginBottom: theme.spacing.md,
      paddingBottom: theme.spacing.md,
    },
    statsContainer: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      paddingHorizontal: theme.spacing.md,
    },
    portfolio: {
      width: '100%',
      alignItems: 'center',
      paddingVertical: theme.spacing.md,
    },
    portfolioValue: {
      fontSize: 40,
      fontWeight: '800',
      letterSpacing: theme.typography.heading1.letterSpacing,
      color: theme.colors.text,
      textAlign: 'center',
    },
    statCard: {
      flexGrow: 1,
      flexBasis: '50%',
      paddingHorizontal: theme.spacing.sm,
      alignItems: 'center',
    },
    dividedStat: {
      borderRightWidth: StyleSheet.hairlineWidth,
      borderRightColor: theme.colors.border,
    },
    statLabelRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.spacing.xs,
    },
    statLabelInRow: {
      flexShrink: 1,
    },
    statLabel: {
      fontSize: 13,
      color: theme.colors.textMuted,
      marginBottom: 4,
      textAlign: 'center',
    },
    statValue: {
      fontSize: 16,
      fontWeight: '600',
      color: theme.colors.text,
      textAlign: 'center',
    },
    otherNetworkLine: {
      fontSize: 13,
      color: theme.colors.textMuted,
      textAlign: 'center',
      marginTop: theme.spacing.xs,
    },
    card: {
      padding: theme.spacing.md,
      marginBottom: theme.spacing.md,
      borderRadius: theme.borderRadius.xl,
    },
    cardTitle: {
      ...theme.typography.heading2,
      color: theme.colors.text,
      marginBottom: theme.spacing.md,
    },
    consensusHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      flexWrap: 'wrap',
      gap: theme.spacing.sm,
    },
    consensusIcon: {
      width: 36,
      height: 36,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: theme.borderRadius.md,
      backgroundColor: theme.colors.primaryLight,
    },
    consensusTitle: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      color: theme.colors.text,
      flexGrow: 1,
      flexBasis: 145,
    },
    consensusStatus: {
      fontSize: theme.typography.bodySmall.fontSize,
      fontWeight: '600',
      color: theme.colors.text,
    },
    participationDetails: {
      marginTop: theme.spacing.sm,
    },
    participationText: {
      fontSize: 14,
      color: theme.colors.textMuted,
      marginBottom: 4,
    },
    minBalanceText: {
      fontSize: 16,
      fontWeight: '500',
      color: theme.colors.text,
      marginBottom: theme.spacing.sm,
    },
    minBalanceDescription: {
      fontSize: 14,
      color: theme.colors.textMuted,
      lineHeight: 20,
    },
    pieChartWrapper: {
      alignItems: 'center',
      marginTop: theme.spacing.sm,
      marginBottom: theme.spacing.md,
    },
    legendScrollContainer: {
      maxHeight: 300,
    },
    legendContainer: {
      paddingVertical: theme.spacing.sm,
    },
    legendItem: {
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.colors.border,
      minHeight: 44,
      flexDirection: 'row',
      alignItems: 'center',
      paddingVertical: theme.spacing.sm,
      paddingHorizontal: theme.spacing.xs,
    },
    legendColor: {
      width: 12,
      height: 12,
      borderRadius: 6,
      marginRight: theme.spacing.sm,
    },
    legendText: {
      flex: 1,
      fontSize: 13,
      color: theme.colors.text,
      marginRight: theme.spacing.sm,
    },
    legendValue: {
      fontSize: 13,
      fontWeight: '600',
      color: theme.colors.text,
    },
    addressContainer: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      padding: theme.spacing.sm,
      backgroundColor: theme.colors.background,
      borderRadius: theme.borderRadius.md,
      marginBottom: theme.spacing.sm,
    },
    fullAddress: {
      fontSize: 12,
      color: theme.colors.text,
      fontFamily: 'monospace',
      lineHeight: 18,
      flex: 1,
    },
    copyIcon: {
      color: theme.colors.primary,
      marginLeft: theme.spacing.sm,
    },
    copyHint: {
      fontSize: 12,
      color: theme.colors.textMuted,
      textAlign: 'center',
    },
    socialLinks: {
      marginTop: theme.spacing.xs,
    },
    socialLinkItem: {
      flexDirection: 'row',
      alignItems: 'center',
      marginBottom: 4,
    },
    socialLinkText: {
      fontSize: 12,
      color: theme.colors.textMuted,
      marginLeft: theme.spacing.xs,
    },
    socialIcon: {
      color: theme.colors.textMuted,
    },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: theme.spacing.md,
      paddingVertical: theme.spacing.md,
      backgroundColor: theme.colors.surface,
    },
    backButton: {
      padding: theme.spacing.xs,
      borderRadius: theme.borderRadius.sm,
    },
    searchButton: {
      width: 44,
      height: 44,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.glassLevels[1].fill,
      borderRadius: theme.borderRadius.pill,
    },
    headerTitle: {
      fontSize: 18,
      fontWeight: '600',
      color: theme.colors.text,
      flex: 1,
      textAlign: 'center',
    },
    headerSpacer: {
      width: 32, // Same width as back button for centering
    },
    headerText: {
      color: theme.colors.text,
    },
    networkRow: {
      paddingVertical: theme.spacing.xs,
    },
    networkIcon: {
      width: 22,
      height: 22,
      borderRadius: 11,
      marginRight: theme.spacing.sm,
    },
    networkHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      marginBottom: theme.spacing.sm,
    },
    networkBadge: {
      backgroundColor: theme.colors.primary,
      borderRadius: theme.borderRadius.sm,
      paddingHorizontal: theme.spacing.sm,
      paddingVertical: theme.spacing.xs,
      marginRight: theme.spacing.sm,
    },
    networkBadgeText: {
      color: theme.colors.buttonText,
      fontSize: 12,
      fontWeight: '600',
    },
    networkName: {
      flexShrink: 1,
      fontSize: 16,
      fontWeight: '600',
      color: theme.colors.text,
    },
    networkStats: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      marginTop: theme.spacing.xs,
    },
    networkStatItem: {
      flex: 1,
      paddingRight: theme.spacing.xs,
    },
    networkStatCenter: {
      width: '25%',
      alignItems: 'center',
      borderColor: theme.colors.border,
      borderLeftWidth: StyleSheet.hairlineWidth,
      borderRightWidth: StyleSheet.hairlineWidth,
    },
    networkStatEnd: {
      alignItems: 'flex-end',
      paddingLeft: theme.spacing.xs,
      paddingRight: 0,
    },
    networkStatLabel: {
      fontSize: 13,
      color: theme.colors.textMuted,
      marginBottom: 2,
    },
    networkStatValue: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      color: theme.colors.text,
    },
    networkParticipationSection: {
      marginTop: theme.spacing.sm,
    },
  });
