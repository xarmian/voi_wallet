import React, { useState, useEffect, useCallback } from 'react';
import {
  View,
  Text,
  StyleSheet,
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
import { Theme } from '@/constants/themes';
import {
  useActiveAccount,
  useAccountEnvoiName,
  useMultiNetworkBalance,
  useWalletStore,
} from '@/store/walletStore';
import { formatCurrency } from '@/utils/formatting';
import { isAccountNotFoundError } from '@/utils/errorMapping';
import EnvoiProfileCard from '@/components/envoi/EnvoiProfileCard';
import { NetworkService } from '@/services/network';
import { MimirApiService } from '@/services/mimir';
import { NetworkId } from '@/types/network';
import { accountKeyTypeLabel } from '@/utils/accountKeyType';
import { MappedAsset } from '@/services/token-mapping/types';
import EnvoiService from '@/services/envoi';
import { NFTBackground } from '@/components/common/NFTBackground';
import { BlurredContainer } from '@/components/common/BlurredContainer';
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
  networkBadge?: string; // Optional network indicator for unmapped assets
  percentage: number; // Percentage of total portfolio
  assetSymbol: string; // Symbol for display in detailed list
  imageUrl?: string; // Asset image URL for detailed list
}

interface NetworkStats {
  networkId: NetworkId;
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

export default function AccountInfoScreen() {
  const [refreshing, setRefreshing] = useState(false);
  const [voiAccountInfo, setVoiAccountInfo] = useState<any>(null);
  const [algoAccountInfo, setAlgoAccountInfo] = useState<any>(null);
  const [accountAge, setAccountAge] = useState<string>('Loading...');
  // Display only: from Voi's Mimir, which reports the indexer's key type.
  const [keyTypeLabel, setKeyTypeLabel] = useState<string | null>(null);
  const route = useRoute<AccountInfoScreenRouteProp>();
  const navigation =
    useNavigation<NativeStackNavigationProp<WalletStackParamList>>();
  const styles = useThemedStyles(createStyles);
  const { theme } = useTheme();

  const activeAccount = useActiveAccount();

  // Use route param address if provided, otherwise use active account
  const routeParams = route.params as { address?: string } | undefined;
  const displayAddress = routeParams?.address || activeAccount?.address;
  const isOwnAccount =
    !routeParams?.address || routeParams.address === activeAccount?.address;
  const {
    balance: multiNetworkBalance,
    isLoading: isMultiNetworkBalanceLoading,
  } = useMultiNetworkBalance(activeAccount?.id || '');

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
      const loadOtherAccountEnvoi = async () => {
        setIsLoadingOtherAccountEnvoi(true);
        try {
          const envoiService = EnvoiService.getInstance();
          // Temporarily enable Envoi service for profile lookups (Envoi is Voi-specific)
          const wasEnabled = envoiService.isServiceEnabled();
          envoiService.setEnabled(true);

          const info = await envoiService.getName(displayAddress);
          console.log('Loaded Envoi info for other account:', info);
          setOtherAccountEnvoiInfo(info);

          // Restore previous state
          envoiService.setEnabled(wasEnabled);
        } catch (error) {
          console.error('Failed to load Envoi info for other account:', error);
        } finally {
          setIsLoadingOtherAccountEnvoi(false);
        }
      };
      loadOtherAccountEnvoi();
    } else {
      setOtherAccountEnvoiInfo(null);
    }
  }, [isOwnAccount, displayAddress]);

  const displayEnvoiInfo = isOwnAccount ? envoiNameInfo : otherAccountEnvoiInfo;
  const displayEnvoiLoading = isOwnAccount
    ? isEnvoiLoading
    : isLoadingOtherAccountEnvoi;

  const loadMultiNetworkBalance = useWalletStore(
    (state) => state.loadMultiNetworkBalance
  );

  const calculateAndSetAccountAge = useCallback(async (address: string) => {
    try {
      // Get account creation round from MimirAPI
      const mimirService = MimirApiService.getInstance();
      setKeyTypeLabel(null);
      const accountData = await mimirService.getAccountInfo(address);
      // Mimir serves Voi only.
      setKeyTypeLabel(accountKeyTypeLabel(accountData, NetworkId.VOI_MAINNET));

      if (!accountData?.account?.created_round) {
        setAccountAge('Unable to determine');
        return;
      }

      const createdRound = accountData.account.created_round;

      // Convert round to approximate date (2.8 seconds per round)
      const SECONDS_PER_ROUND = 2.8;
      const VOI_GENESIS_DATE = new Date('2024-03-01'); // Approximate Voi network start

      const secondsSinceGenesis = createdRound * SECONDS_PER_ROUND;
      const createdDate = new Date(
        VOI_GENESIS_DATE.getTime() + secondsSinceGenesis * 1000
      );
      const now = new Date();
      const diffMs = now.getTime() - createdDate.getTime();
      const daysSinceCreation = Math.floor(diffMs / (1000 * 60 * 60 * 24));

      if (daysSinceCreation < 30) {
        setAccountAge(`${daysSinceCreation} days`);
      } else if (daysSinceCreation < 365) {
        const months = Math.floor(daysSinceCreation / 30);
        const remainingDays = daysSinceCreation % 30;
        setAccountAge(
          remainingDays > 0
            ? `${months} months ${remainingDays} days`
            : `${months} months`
        );
      } else {
        const years = Math.floor(daysSinceCreation / 365);
        const remainingDays = daysSinceCreation % 365;
        if (remainingDays < 30) {
          setAccountAge(
            remainingDays > 0
              ? `${years} year${years > 1 ? 's' : ''} ${remainingDays} days`
              : `${years} year${years > 1 ? 's' : ''}`
          );
        } else {
          const months = Math.floor(remainingDays / 30);
          const days = remainingDays % 30;
          setAccountAge(
            days > 0
              ? `${years} year${years > 1 ? 's' : ''} ${months} month${months > 1 ? 's' : ''} ${days} days`
              : `${years} year${years > 1 ? 's' : ''} ${months} month${months > 1 ? 's' : ''}`
          );
        }
      }
    } catch (error) {
      console.error('Failed to calculate account age:', error);
      setAccountAge('Unable to determine');
    }
  }, []);

  const loadAccountInfo = useCallback(async () => {
    if (!displayAddress) return;

    // Load account info from both networks
    const loadVoi = async () => {
      try {
        const voiService = NetworkService.getInstance(NetworkId.VOI_MAINNET);
        const info = await voiService.getAccountInfo(displayAddress);
        setVoiAccountInfo(info);
      } catch (error) {
        console.error('Failed to load Voi account info:', error);
        // TASK-41: this used to be `error.message.includes('account does not
        // exist')` — control flow bound to one exact algod string. Any
        // rewording (or a typed AccountNotFoundError) silently fell through
        // and left the card blank forever. Classify instead of string-match.
        if (isAccountNotFoundError(error)) {
          setVoiAccountInfo({
            address: displayAddress,
            amount: 0,
            status: 'Offline',
            round: null,
          });
        }
      }
    };

    const loadAlgo = async () => {
      try {
        const algoService = NetworkService.getInstance(
          NetworkId.ALGORAND_MAINNET
        );
        const info = await algoService.getAccountInfo(displayAddress);
        setAlgoAccountInfo(info);
      } catch (error) {
        console.error('Failed to load Algorand account info:', error);
        // TASK-41: see loadVoi — classified, not string-matched.
        if (isAccountNotFoundError(error)) {
          setAlgoAccountInfo({
            address: displayAddress,
            amount: 0,
            status: 'Offline',
            round: null,
          });
        }
      }
    };

    await Promise.allSettled([loadVoi(), loadAlgo()]);
  }, [displayAddress]);

  // Calculate total USD value for a mapped asset
  const calculateAssetValue = useCallback((asset: MappedAsset): number => {
    let totalValue = 0;

    for (const source of asset.sourceBalances) {
      const sourceAsset = source.balance;
      if (sourceAsset.usdValue && sourceAsset.amount) {
        const unitPrice = parseFloat(sourceAsset.usdValue);
        const amount =
          typeof sourceAsset.amount === 'bigint'
            ? Number(sourceAsset.amount)
            : sourceAsset.amount;
        const normalizedBalance = amount / 10 ** sourceAsset.decimals;
        totalValue += normalizedBalance * unitPrice;
      }
    }

    return totalValue;
  }, []);

  const generateAssetDistribution = useCallback((): AssetDistribution[] => {
    if (!multiNetworkBalance) return [];

    const data: AssetDistribution[] = [];
    const colors = ASSET_DISTRIBUTION_COLORS;
    let colorIndex = 0;

    // Calculate total portfolio value first
    let totalValue = 0;
    if (multiNetworkBalance.assets) {
      multiNetworkBalance.assets.forEach((asset) => {
        const assetValue = calculateAssetValue(asset);
        if (assetValue >= 0.01) {
          // Filter dust
          totalValue += assetValue;
        }
      });
    }

    // Add assets from multi-network balance with percentages
    if (multiNetworkBalance.assets) {
      multiNetworkBalance.assets.forEach((asset) => {
        const assetValue = calculateAssetValue(asset);

        if (assetValue >= 0.01) {
          // Filter dust
          const networkBadge =
            !asset.isMapped && asset.sourceBalances.length === 1
              ? asset.sourceBalances[0].networkId === NetworkId.VOI_MAINNET
                ? 'VOI'
                : 'ALGO'
              : undefined;

          const percentage =
            totalValue > 0 ? (assetValue / totalValue) * 100 : 0;
          const assetSymbol =
            asset.symbol || asset.name || `Asset ${asset.assetId}`;
          const displayName = `${assetSymbol} (${percentage.toFixed(1)}%)`;

          data.push({
            name: displayName,
            population: Math.round(assetValue * 100) / 100,
            color: colors[colorIndex % colors.length],
            networkBadge,
            percentage,
            assetSymbol,
            imageUrl: asset.sourceBalances[0]?.balance?.imageUrl,
          });
          colorIndex++;
        }
      });
    }

    // Sort by value descending
    return data.sort((a, b) => b.population - a.population);
  }, [multiNetworkBalance, calculateAssetValue]);

  const getTotalUsdValue = useCallback((): string => {
    if (!multiNetworkBalance) return formatCurrency(0);

    let totalUsdValue = 0;

    // Add all asset values (includes native tokens)
    if (multiNetworkBalance.assets) {
      multiNetworkBalance.assets.forEach((asset) => {
        totalUsdValue += calculateAssetValue(asset);
      });
    }

    return formatCurrency(totalUsdValue);
  }, [multiNetworkBalance, calculateAssetValue]);

  const getNetworkBreakdown = useCallback((): NetworkStats[] => {
    if (!multiNetworkBalance) return [];

    const stats: NetworkStats[] = [];

    // Voi Network
    const voiAmount =
      multiNetworkBalance.perNetworkAmounts[NetworkId.VOI_MAINNET];
    if (voiAmount !== undefined) {
      // Calculate value ONLY from balances on this specific network
      let voiValue = 0;
      let voiAssetCount = 0;

      multiNetworkBalance.assets.forEach((asset) => {
        const voiSource = asset.sourceBalances.find(
          (s) => s.networkId === NetworkId.VOI_MAINNET
        );
        if (voiSource) {
          voiAssetCount++;
          const sourceAsset = voiSource.balance;
          if (sourceAsset.usdValue && sourceAsset.amount) {
            const unitPrice = parseFloat(sourceAsset.usdValue);
            const amount =
              typeof sourceAsset.amount === 'bigint'
                ? Number(sourceAsset.amount)
                : sourceAsset.amount;
            const normalizedBalance = amount / 10 ** sourceAsset.decimals;
            voiValue += normalizedBalance * unitPrice;
          }
        }
      });

      stats.push({
        networkId: NetworkId.VOI_MAINNET,
        nativeBalance: voiAmount,
        assetCount: voiAssetCount,
        usdValue: voiValue,
        nativeSymbol: 'VOI',
      });
    }

    // Algorand Network
    const algoAmount =
      multiNetworkBalance.perNetworkAmounts[NetworkId.ALGORAND_MAINNET];
    if (algoAmount !== undefined) {
      // Calculate value ONLY from balances on this specific network
      let algoValue = 0;
      let algoAssetCount = 0;

      multiNetworkBalance.assets.forEach((asset) => {
        const algoSource = asset.sourceBalances.find(
          (s) => s.networkId === NetworkId.ALGORAND_MAINNET
        );
        if (algoSource) {
          algoAssetCount++;
          const sourceAsset = algoSource.balance;
          if (sourceAsset.usdValue && sourceAsset.amount) {
            const unitPrice = parseFloat(sourceAsset.usdValue);
            const amount =
              typeof sourceAsset.amount === 'bigint'
                ? Number(sourceAsset.amount)
                : sourceAsset.amount;
            const normalizedBalance = amount / 10 ** sourceAsset.decimals;
            algoValue += normalizedBalance * unitPrice;
          }
        }
      });

      stats.push({
        networkId: NetworkId.ALGORAND_MAINNET,
        nativeBalance: algoAmount,
        assetCount: algoAssetCount,
        usdValue: algoValue,
        nativeSymbol: 'ALGO',
      });
    }

    return stats;
  }, [multiNetworkBalance]);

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
        loadMultiNetworkBalance(activeAccount.id, true),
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
      calculateAndSetAccountAge(displayAddress);
      if (isOwnAccount && activeAccount) {
        reloadEnvoiName();
        loadMultiNetworkBalance(activeAccount.id);
      }
    }
  }, [
    displayAddress,
    isOwnAccount,
    activeAccount,
    loadAccountInfo,
    calculateAndSetAccountAge,
    reloadEnvoiName,
    loadMultiNetworkBalance,
  ]);

  const assetDistribution = generateAssetDistribution();
  const totalValue = getTotalUsdValue();
  const networkStats = getNetworkBreakdown();
  const assetCount = multiNetworkBalance?.assets
    ? multiNetworkBalance.assets.length
    : 0;
  const networksActive = multiNetworkBalance?.sourceNetworks.length || 0;

  if (!displayAddress) {
    return (
      <NFTBackground>
        <SafeAreaView style={styles.container} edges={['top']}>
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
                  color={theme.colors.primary}
                />
              </TouchableOpacity>
            ) : undefined
          }
        />

        <ScrollView
          style={styles.scrollView}
          contentContainerStyle={styles.content}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={onRefresh}
              tintColor={theme.colors.primary}
            />
          }
        >
          {/* Account Profile */}
          <EnvoiProfileCard
            address={displayAddress}
            name={displayEnvoiInfo?.name}
            envoiProfile={displayEnvoiInfo}
            isLoading={displayEnvoiLoading}
            title={isOwnAccount ? 'Account Information' : 'User Profile'}
            showVerifiedBadge={false}
          />

          {keyTypeLabel && (
            <BlurredContainer
              style={styles.card}
              borderRadius={theme.borderRadius.lg}
            >
              <Text style={styles.statLabel}>Voi Network</Text>
              <Text style={styles.statValue}>{keyTypeLabel}</Text>
            </BlurredContainer>
          )}

          {/* Account Stats */}
          <View style={styles.statsContainer}>
            <BlurredContainer
              style={styles.statCard}
              borderRadius={theme.borderRadius.lg}
            >
              <Text style={styles.statLabel}>Total Portfolio</Text>
              {isMultiNetworkBalanceLoading ? (
                <ActivityIndicator size="small" color={theme.colors.primary} />
              ) : (
                <Text style={styles.statValue}>{totalValue}</Text>
              )}
            </BlurredContainer>

            <BlurredContainer
              style={styles.statCard}
              borderRadius={theme.borderRadius.lg}
            >
              <Text style={styles.statLabel}>Total Assets</Text>
              <Text style={styles.statValue}>{assetCount}</Text>
            </BlurredContainer>

            <BlurredContainer
              style={styles.statCard}
              borderRadius={theme.borderRadius.lg}
            >
              <Text style={styles.statLabel}>Networks Active</Text>
              <Text style={styles.statValue}>{networksActive}</Text>
            </BlurredContainer>

            <BlurredContainer
              style={styles.statCard}
              borderRadius={theme.borderRadius.lg}
            >
              <Text style={styles.statLabel}>Account Age</Text>
              <Text style={styles.statValue}>{accountAge}</Text>
            </BlurredContainer>
          </View>

          {/* Network Breakdown */}
          {networkStats.length > 0 && (
            <BlurredContainer
              style={styles.card}
              borderRadius={theme.borderRadius.lg}
            >
              <Text style={styles.cardTitle}>Network Breakdown</Text>
              {networkStats.map((network) => (
                <View key={network.networkId} style={styles.networkRow}>
                  <View style={styles.networkHeader}>
                    <View style={styles.networkBadge}>
                      <Text style={styles.networkBadgeText}>
                        {network.nativeSymbol}
                      </Text>
                    </View>
                    <Text style={styles.networkName}>
                      {network.networkId === NetworkId.VOI_MAINNET
                        ? 'Voi Network'
                        : 'Algorand Network'}
                    </Text>
                  </View>
                  <View style={styles.networkStats}>
                    <View style={styles.networkStatItem}>
                      <Text style={styles.networkStatLabel}>Balance</Text>
                      <Text style={styles.networkStatValue}>
                        {(Number(network.nativeBalance) / 1_000_000).toFixed(2)}{' '}
                        {network.nativeSymbol}
                      </Text>
                    </View>
                    <View style={styles.networkStatItem}>
                      <Text style={styles.networkStatLabel}>Assets</Text>
                      <Text style={styles.networkStatValue}>
                        {network.assetCount}
                      </Text>
                    </View>
                    <View style={styles.networkStatItem}>
                      <Text style={styles.networkStatLabel}>Value</Text>
                      <Text style={styles.networkStatValue}>
                        {formatCurrency(network.usdValue)}
                      </Text>
                    </View>
                  </View>
                </View>
              ))}
            </BlurredContainer>
          )}

          {/* Consensus Participation Status - Network Specific */}
          {(voiAccountInfo || algoAccountInfo) && (
            <BlurredContainer
              style={styles.card}
              borderRadius={theme.borderRadius.lg}
            >
              <Text style={styles.cardTitle}>Consensus Participation</Text>

              {/* Voi Network Participation */}
              {voiAccountInfo && (
                <View style={styles.networkParticipationSection}>
                  <View style={styles.networkHeader}>
                    <View style={styles.networkBadge}>
                      <Text style={styles.networkBadgeText}>VOI</Text>
                    </View>
                    <Text style={styles.networkName}>Voi Network</Text>
                  </View>
                  <Text style={styles.consensusStatus}>
                    Status: {getConsensusStatus(voiAccountInfo)}
                  </Text>
                  {(() => {
                    const keyExpiration = getKeyExpirationInfo(voiAccountInfo);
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
              )}

              {/* Algorand Network Participation */}
              {algoAccountInfo && (
                <View style={styles.networkParticipationSection}>
                  <View style={styles.networkHeader}>
                    <View style={styles.networkBadge}>
                      <Text style={styles.networkBadgeText}>ALGO</Text>
                    </View>
                    <Text style={styles.networkName}>Algorand Network</Text>
                  </View>
                  <Text style={styles.consensusStatus}>
                    Status: {getConsensusStatus(algoAccountInfo)}
                  </Text>
                  {(() => {
                    const keyExpiration = getKeyExpirationInfo(algoAccountInfo);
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
              )}
            </BlurredContainer>
          )}

          {/* Asset Distribution Chart */}
          {assetDistribution.length > 0 && (
            <BlurredContainer
              style={styles.card}
              borderRadius={theme.borderRadius.lg}
            >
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
            </BlurredContainer>
          )}
        </ScrollView>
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
      padding: theme.spacing.sm,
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
    statsContainer: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      justifyContent: 'space-between',
      marginBottom: theme.spacing.sm,
    },
    statCard: {
      padding: theme.spacing.sm,
      width: '48%',
      marginBottom: theme.spacing.sm,
      alignItems: 'center',
    },
    statLabel: {
      fontSize: 12,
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
    card: {
      padding: theme.spacing.lg,
      marginBottom: theme.spacing.sm,
    },
    cardTitle: {
      fontSize: 18,
      fontWeight: '600',
      color: theme.colors.text,
      marginBottom: theme.spacing.sm,
    },
    consensusStatus: {
      fontSize: 16,
      fontWeight: '500',
      color: theme.colors.text,
      marginBottom: theme.spacing.sm,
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
      padding: theme.spacing.xs,
      borderRadius: theme.borderRadius.sm,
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
      marginBottom: theme.spacing.sm,
      paddingBottom: theme.spacing.sm,
      borderBottomWidth: 1,
      borderBottomColor: theme.colors.glassBackground,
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
    },
    networkStatLabel: {
      fontSize: 12,
      color: theme.colors.textMuted,
      marginBottom: 2,
    },
    networkStatValue: {
      fontSize: 14,
      fontWeight: '500',
      color: theme.colors.text,
    },
    networkParticipationSection: {
      marginBottom: theme.spacing.sm,
      paddingBottom: theme.spacing.sm,
      borderBottomWidth: 1,
      borderBottomColor: theme.colors.glassBackground,
    },
  });
