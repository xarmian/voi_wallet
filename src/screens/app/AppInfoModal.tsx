import React, { useState, useEffect } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ActivityIndicator,
} from 'react-native';
import { GlassSurface } from '@/components/common/GlassSurface';
import Animated from 'react-native-reanimated';
import { useHeaderFrost } from '@/hooks/useHeaderFrost';
import { NFTBackground } from '@/components/common/NFTBackground';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRoute, RouteProp } from '@react-navigation/native';
import type { indexerModels } from 'algosdk';
import { Ionicons } from '@/components/common/Ionicons';
import { useThemedStyles, useThemeColors } from '@/hooks/useThemedStyles';
import { Theme } from '@/constants/themes';
import { GlassCard } from '@/components/common/GlassCard';
import UniversalHeader from '@/components/common/UniversalHeader';
import { formatAddress } from '@/utils/address';
import type { NetworkId } from '@/types/network';
import { getNetworkConfig } from '@/services/network/config';
import { useCurrentNetwork } from '@/store/networkStore';
import { RouteNetworkGate } from '@/components/network/NetworkSwitchPrompt';
import { NetworkService } from '@/services/network';
import { boundedNodeRead } from '@/services/network/nodeRead';
import { sameBytes } from '@/services/transactions/groupAssembly';
import { decodeBase64Url } from '@/utils/arc0090Uri';
import { RootStackParamList } from '@/navigation/AppNavigator';
import { useLeaveRoute } from '@/navigation/leaveRoute';

type AppInfoModalRouteProp = RouteProp<RootStackParamList, 'AppInfoModal'>;

interface AppInfoParams {
  appId: number;
  networkId?: NetworkId;
  queryParams?: {
    box?: string;
    global?: string;
    local?: string;
    algorandaddress?: string;
    tealcode?: boolean;
  };
}

interface AppInfo {
  id: number;
  creator: string;
  approvalProgram?: string;
  clearStateProgram?: string;
  globalState?: Record<string, any>;
  localState?: Record<string, any>;
  globalStateSchema?: {
    numUint: number;
    numByteSlice: number;
  };
  localStateSchema?: {
    numUint: number;
    numByteSlice: number;
  };
}

/** The value under `key`, matched on bytes: binary keys can decode alike. */
function findStateValue(
  state: indexerModels.TealKeyValue[] | undefined,
  key: Uint8Array
): string | bigint | undefined {
  const value = state?.find((entry) => sameBytes(entry.key, key))?.value;
  if (!value) return undefined;
  return value.type === 1 ? new TextDecoder().decode(value.bytes) : value.uint;
}

/** JSON.stringify throws on a bigint. */
const showStateValue = (value: string | bigint): string =>
  typeof value === 'bigint' ? value.toString() : JSON.stringify(value);

/**
 * Opened for a network that isn't active, the screen offers switch-or-cancel
 * in place of its content, which renders only on the active network.
 */
export default function AppInfoModal() {
  const route = useRoute<AppInfoModalRouteProp>();
  return (
    <RouteNetworkGate
      padBottom
      networkId={route.params?.networkId}
      title="Application Info"
      cancelLabel="Cancel"
    >
      <AppInfoContent />
    </RouteNetworkGate>
  );
}

function AppInfoContent() {
  const leave = useLeaveRoute();
  const route = useRoute<AppInfoModalRouteProp>();
  const params = route.params as AppInfoParams;
  const { scrollY, onScroll } = useHeaderFrost();
  const styles = useThemedStyles(createStyles);
  const colors = useThemeColors();

  const [appInfo, setAppInfo] = useState<AppInfo | null>(null);
  const [boxValue, setBoxValue] = useState<string | null>(null);
  const [globalValue, setGlobalValue] = useState<string | bigint | null>(null);
  const [localValue, setLocalValue] = useState<string | bigint | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // The active network: a route network that isn't active never gets here.
  const networkId = useCurrentNetwork();
  const networkConfig = getNetworkConfig(networkId);

  useEffect(() => {
    loadAppInfo();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load the modal's subject, keyed on params.appId/networkId; loadAppInfo is read at that commit.
  }, [params.appId, networkId]);

  const loadAppInfo = async () => {
    setIsLoading(true);
    setError(null);

    try {
      const networkService = NetworkService.getInstance(networkId);
      const indexer = networkService.getIndexerClient();

      // Fetch app info
      const appResponse = await boundedNodeRead(
        indexer.lookupApplications(params.appId).do()
      );
      const app = appResponse.application;

      if (!app) {
        throw new Error(`Application ${params.appId} not found`);
      }

      const info: AppInfo = {
        id: Number(app.id),
        creator: String(app.params.creator),
        globalStateSchema: app.params.globalStateSchema,
        localStateSchema: app.params.localStateSchema,
      };

      // Parse global state
      if (app.params.globalState) {
        info.globalState = {};
        for (const item of app.params.globalState) {
          // item.key is Uint8Array from indexer, convert to string
          const key = new TextDecoder().decode(item.key as Uint8Array);
          if (item.value.type === 1) {
            // bytes - item.value.bytes is Uint8Array
            info.globalState[key] = new TextDecoder().decode(
              item.value.bytes as Uint8Array
            );
          } else {
            // uint
            info.globalState[key] = item.value.uint;
          }
        }
      }

      setAppInfo(info);

      // Handle query params
      if (params.queryParams?.global) {
        loadGlobalValue(params.queryParams.global, app.params.globalState);
      }

      // Read together, so a silent node costs one limit here, not two. Each
      // reports its own failure in its own card.
      await Promise.all([
        params.queryParams?.box && loadBoxValue(params.queryParams.box),
        params.queryParams?.local &&
          params.queryParams?.algorandaddress &&
          loadLocalValue(
            params.queryParams.local,
            params.queryParams.algorandaddress
          ),
      ]);
    } catch (err) {
      console.error('Failed to load app info:', err);
      setError(
        err instanceof Error ? err.message : 'Failed to load application info'
      );
    } finally {
      setIsLoading(false);
    }
  };

  const loadBoxValue = async (boxKey: string) => {
    try {
      const networkService = NetworkService.getInstance(networkId);
      const algod = networkService.getAlgodClient();

      // Decode the box key from base64url
      const keyBytes = decodeBase64Url(boxKey);

      // Fetch box value
      const boxResponse = await boundedNodeRead(
        algod.getApplicationBoxByName(params.appId, keyBytes).do()
      );

      // Decode the box value
      const valueStr = Buffer.from(boxResponse.value).toString('utf-8');
      setBoxValue(valueStr);
    } catch (err) {
      console.error('Failed to load box value:', err);
      setBoxValue(`Error: ${err instanceof Error ? err.message : 'Unknown'}`);
    }
  };

  // Takes the state just fetched: appInfo is still the previous render's here.
  const loadGlobalValue = (
    globalKey: string,
    globalState: indexerModels.TealKeyValue[] | undefined
  ) => {
    try {
      setGlobalValue(
        findStateValue(globalState, decodeBase64Url(globalKey)) ?? 'Not found'
      );
    } catch (err) {
      console.error('Failed to load global value:', err);
      setGlobalValue(
        `Error: ${err instanceof Error ? err.message : 'Unknown'}`
      );
    }
  };

  const loadLocalValue = async (localKey: string, address: string) => {
    try {
      const networkService = NetworkService.getInstance(networkId);
      const indexer = networkService.getIndexerClient();

      // Fetch account's local state for this app
      const accountResponse = await boundedNodeRead(
        indexer.lookupAccountByID(address).do()
      );
      const appsLocalState = accountResponse.account.appsLocalState || [];

      const appLocalState = appsLocalState.find(
        (als) => BigInt(als.id) === BigInt(params.appId)
      );

      if (!appLocalState) {
        setLocalValue('Account has not opted into this app');
        return;
      }

      setLocalValue(
        findStateValue(appLocalState.keyValue, decodeBase64Url(localKey)) ??
          'Key not found in local state'
      );
    } catch (err) {
      console.error('Failed to load local value:', err);
      setLocalValue(`Error: ${err instanceof Error ? err.message : 'Unknown'}`);
    }
  };

  const handleClose = leave;

  if (isLoading) {
    return (
      <NFTBackground>
        <SafeAreaView style={styles.container} edges={['top']}>
          <UniversalHeader
            title="Application Info"
            showBackButton
            onBackPress={handleClose}
            onAccountSelectorPress={() => {}}
            showAccountSelector={false}
          />
          <GlassSurface level={2} style={styles.loadingContainer}>
            <ActivityIndicator size="large" color={colors.primaryDark} />
            <Text style={styles.loadingText}>Loading application info...</Text>
          </GlassSurface>
        </SafeAreaView>
      </NFTBackground>
    );
  }

  if (error) {
    return (
      <NFTBackground>
        <SafeAreaView style={styles.container} edges={['top']}>
          <UniversalHeader
            title="Application Info"
            showBackButton
            onBackPress={handleClose}
            onAccountSelectorPress={() => {}}
            showAccountSelector={false}
          />
          <GlassSurface level={2} style={styles.errorContainer}>
            <View style={styles.errorTile}>
              <Ionicons name="alert-circle" size={36} color={colors.error} />
            </View>
            <Text style={styles.errorTitle}>Failed to Load</Text>
            <Text style={styles.errorMessage}>{error}</Text>
            <TouchableOpacity style={styles.retryButton} onPress={loadAppInfo}>
              <Text style={styles.retryButtonText}>Retry</Text>
            </TouchableOpacity>
          </GlassSurface>
        </SafeAreaView>
      </NFTBackground>
    );
  }

  return (
    <NFTBackground>
      <SafeAreaView style={styles.container} edges={['top']}>
        <UniversalHeader
          scrollY={scrollY}
          title="Application Info"
          showBackButton
          onBackPress={handleClose}
          onAccountSelectorPress={() => {}}
          showAccountSelector={false}
        />

        <Animated.ScrollView
          onScroll={onScroll}
          scrollEventThrottle={16}
          style={styles.scrollView}
          contentContainerStyle={styles.scrollContent}
        >
          {/* App Overview */}
          <GlassCard style={styles.card}>
            <View style={styles.appHeader}>
              <View style={styles.appIconContainer}>
                <Ionicons name="cube" size={32} color={colors.primaryDark} />
              </View>
              <View style={styles.appHeaderText}>
                <Text style={styles.appId}>App #{params.appId}</Text>
                <Text style={styles.networkName}>{networkConfig.name}</Text>
              </View>
            </View>
          </GlassCard>

          {/* Creator */}
          {appInfo?.creator && (
            <GlassCard style={styles.card}>
              <Text style={styles.cardTitle}>Creator</Text>
              <Text style={styles.addressText}>
                {formatAddress(appInfo.creator)}
              </Text>
              <Text style={styles.fullAddress} selectable>
                {appInfo.creator}
              </Text>
            </GlassCard>
          )}

          {/* State Schema */}
          {(appInfo?.globalStateSchema || appInfo?.localStateSchema) && (
            <GlassCard style={styles.card}>
              <Text style={styles.cardTitle}>State Schema</Text>

              {appInfo.globalStateSchema && (
                <View style={styles.schemaSection}>
                  <Text style={styles.schemaLabel}>Global State</Text>
                  <Text style={styles.schemaValue}>
                    {appInfo.globalStateSchema.numUint} uint,{' '}
                    {appInfo.globalStateSchema.numByteSlice} bytes
                  </Text>
                </View>
              )}

              {appInfo.localStateSchema && (
                <View style={styles.schemaSection}>
                  <Text style={styles.schemaLabel}>Local State</Text>
                  <Text style={styles.schemaValue}>
                    {appInfo.localStateSchema.numUint} uint,{' '}
                    {appInfo.localStateSchema.numByteSlice} bytes
                  </Text>
                </View>
              )}
            </GlassCard>
          )}

          {/* Box Value (if queried) */}
          {params.queryParams?.box && (
            <GlassCard style={styles.card}>
              <Text style={styles.cardTitle}>Box Value</Text>
              <View style={styles.queryResult}>
                <Text style={styles.queryLabel}>Key:</Text>
                <Text style={styles.queryKey} numberOfLines={1}>
                  {params.queryParams.box}
                </Text>
              </View>
              <View style={styles.queryResult}>
                <Text style={styles.queryLabel}>Value:</Text>
                <Text style={styles.queryValue} selectable>
                  {boxValue ?? 'Loading...'}
                </Text>
              </View>
            </GlassCard>
          )}

          {/* Global Value (if queried) */}
          {params.queryParams?.global && (
            <GlassCard style={styles.card}>
              <Text style={styles.cardTitle}>Global State Value</Text>
              <View style={styles.queryResult}>
                <Text style={styles.queryLabel}>Key:</Text>
                <Text style={styles.queryKey} numberOfLines={1}>
                  {params.queryParams.global}
                </Text>
              </View>
              <View style={styles.queryResult}>
                <Text style={styles.queryLabel}>Value:</Text>
                <Text style={styles.queryValue} selectable>
                  {globalValue !== null
                    ? showStateValue(globalValue)
                    : 'Loading...'}
                </Text>
              </View>
            </GlassCard>
          )}

          {/* Local Value (if queried) */}
          {params.queryParams?.local && params.queryParams?.algorandaddress && (
            <GlassCard style={styles.card}>
              <Text style={styles.cardTitle}>Local State Value</Text>
              <View style={styles.queryResult}>
                <Text style={styles.queryLabel}>Account:</Text>
                <Text style={styles.queryKey} numberOfLines={1}>
                  {formatAddress(params.queryParams.algorandaddress)}
                </Text>
              </View>
              <View style={styles.queryResult}>
                <Text style={styles.queryLabel}>Key:</Text>
                <Text style={styles.queryKey} numberOfLines={1}>
                  {params.queryParams.local}
                </Text>
              </View>
              <View style={styles.queryResult}>
                <Text style={styles.queryLabel}>Value:</Text>
                <Text style={styles.queryValue} selectable>
                  {localValue !== null
                    ? showStateValue(localValue)
                    : 'Loading...'}
                </Text>
              </View>
            </GlassCard>
          )}

          {/* Global State Preview */}
          {appInfo?.globalState &&
            Object.keys(appInfo.globalState).length > 0 && (
              <GlassCard style={styles.card}>
                <Text style={styles.cardTitle}>Global State</Text>
                {Object.entries(appInfo.globalState)
                  .slice(0, 10)
                  .map(([key, value]) => (
                    <View key={key} style={styles.stateRow}>
                      <Text style={styles.stateKey} numberOfLines={1}>
                        {key}
                      </Text>
                      <Text style={styles.stateValue} numberOfLines={1}>
                        {typeof value === 'object'
                          ? JSON.stringify(value)
                          : String(value)}
                      </Text>
                    </View>
                  ))}
                {Object.keys(appInfo.globalState).length > 10 && (
                  <Text style={styles.moreText}>
                    +{Object.keys(appInfo.globalState).length - 10} more entries
                  </Text>
                )}
              </GlassCard>
            )}
        </Animated.ScrollView>

        {/* Close Button */}
        <View style={styles.buttonContainer}>
          <TouchableOpacity style={styles.closeButton} onPress={handleClose}>
            <Text style={styles.closeButtonText}>Close</Text>
          </TouchableOpacity>
        </View>
      </SafeAreaView>
    </NFTBackground>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: {
      flex: 1,
    },
    loadingContainer: {
      marginHorizontal: theme.spacing.md,
      marginVertical: 'auto',
      borderRadius: theme.borderRadius.xl,
      flexShrink: 1,
      paddingVertical: theme.spacing.xl,
      justifyContent: 'center',
      alignItems: 'center',
      gap: 16,
    },
    loadingText: {
      fontSize: 16,
      color: theme.colors.textSecondary,
    },
    errorContainer: {
      marginHorizontal: theme.spacing.md,
      marginVertical: 'auto',
      borderRadius: theme.borderRadius.xl,
      flexShrink: 1,
      justifyContent: 'center',
      alignItems: 'center',
      padding: 32,
      gap: 16,
    },
    errorTile: {
      backgroundColor: theme.colors.errorLight,
      borderRadius: theme.borderRadius.lg,
      padding: theme.spacing.md,
    },
    errorTitle: { ...theme.typography.heading2, color: theme.colors.text },
    errorMessage: {
      fontSize: 14,
      color: theme.colors.textSecondary,
      textAlign: 'center',
    },
    retryButton: {
      ...theme.glowShadows.md,
      backgroundColor: theme.colors.primary,
      borderWidth: 1,
      borderColor: theme.colors.glassBorder,
      borderRadius: theme.borderRadius.lg,
      minHeight: 48,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: theme.spacing.lg,
    },
    retryButtonText: {
      color: theme.colors.buttonText,
      fontWeight: '600',
    },
    scrollView: {
      flex: 1,
    },
    scrollContent: {
      padding: 16,
      paddingBottom: 100,
    },
    card: { marginBottom: theme.spacing.md },
    cardTitle: {
      ...theme.typography.heading3,
      color: theme.colors.text,
      marginBottom: theme.spacing.sm,
    },
    appHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 16,
    },
    appIconContainer: {
      width: 56,
      height: 56,
      borderRadius: 12,
      backgroundColor: theme.colors.primaryLight,
      justifyContent: 'center',
      alignItems: 'center',
    },
    appHeaderText: {
      flex: 1,
    },
    appId: { ...theme.typography.heading2, color: theme.colors.text },
    networkName: {
      fontSize: 14,
      color: theme.colors.textSecondary,
      marginTop: 2,
    },
    addressText: {
      fontSize: 16,
      fontWeight: '500',
      color: theme.colors.text,
      marginBottom: 4,
    },
    fullAddress: {
      fontSize: 12,
      color: theme.colors.textSecondary,
      fontFamily: 'monospace',
    },
    schemaSection: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      paddingVertical: 8,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.colors.border,
    },
    schemaLabel: {
      fontSize: 14,
      color: theme.colors.textSecondary,
    },
    schemaValue: {
      fontSize: 14,
      color: theme.colors.text,
      fontWeight: '500',
    },
    queryResult: {
      marginBottom: 12,
    },
    queryLabel: {
      fontSize: 12,
      color: theme.colors.textSecondary,
      marginBottom: 4,
    },
    queryKey: {
      fontSize: 13,
      color: theme.colors.text,
      fontFamily: 'monospace',
      backgroundColor: theme.colors.surfacePressed,
      padding: 8,
      borderRadius: 4,
    },
    queryValue: {
      fontSize: 14,
      color: theme.colors.text,
      fontWeight: '500',
      backgroundColor: theme.colors.surfacePressed,
      padding: 12,
      borderRadius: 8,
      fontFamily: 'monospace',
    },
    stateRow: {
      flexDirection: 'row',
      paddingVertical: 8,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.colors.border,
      gap: 12,
    },
    stateKey: {
      fontSize: 13,
      color: theme.colors.textSecondary,
      flex: 1,
      fontFamily: 'monospace',
    },
    stateValue: {
      fontSize: 13,
      color: theme.colors.text,
      flex: 2,
      textAlign: 'right',
      fontFamily: 'monospace',
    },
    moreText: {
      fontSize: 13,
      color: theme.colors.textSecondary,
      textAlign: 'center',
      marginTop: 12,
    },
    buttonContainer: {
      padding: 16,
      paddingBottom: 32,
      backgroundColor: theme.glassLevels[3].fill,
      borderTopWidth: 1,
      borderTopColor: theme.colors.border,
    },
    closeButton: {
      ...theme.glowShadows.md,
      backgroundColor: theme.colors.primary,
      borderWidth: 1,
      borderColor: theme.colors.glassBorder,
      borderRadius: theme.borderRadius.lg,
      minHeight: 48,
      alignItems: 'center',
      justifyContent: 'center',
    },
    closeButtonText: {
      fontSize: 16,
      fontWeight: '600',
      color: theme.colors.buttonText,
    },
  });
