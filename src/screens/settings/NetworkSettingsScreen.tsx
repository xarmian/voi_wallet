import { useTabBarLayout } from '@/components/navigation/TabBarInsets';
/**
 * Network Screen
 *
 * Pushed Settings screen for switching networks (TASK-435: was a slide-up
 * modal), over the same list as the network pill's sheet. A confirmed switch
 * puts every tab back at its root, Settings included. Leaving is blocked while
 * a switch is in flight. Below the list: "Show test networks" and "Show total
 * across networks", both off by default, then the custom networks the person
 * added, each opening its edit form, and "Add network".
 */

import React, {
  useState,
  useEffect,
  useMemo,
  useSyncExternalStore,
} from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  Alert,
  ActivityIndicator,
} from 'react-native';
import { ThemedSwitch } from '@/components/common/ThemedSwitch';
import { GlassSurface } from '@/components/common/GlassSurface';
import Animated from 'react-native-reanimated';
import { useHeaderFrost } from '@/hooks/useHeaderFrost';
import { useWallpaperLabelStyle } from '@/hooks/useWallpaperLabelStyle';
import { Ionicons } from '@/components/common/Ionicons';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import type { SettingsStackParamList } from '@/navigation/AppNavigator';
import { NetworkId } from '@/types/network';
import {
  getNetworkConfig,
  getNetworkDisplayName,
  MAX_CUSTOM_NETWORKS,
} from '@/services/network/config';
import {
  customNetworkRefusal,
  getCustomNetworkLoadState,
  isCustomNetworkStorageLocked,
  subscribeCustomNetworkLoadState,
} from '@/services/network/customNetworks';
import { switchNetworkByPerson } from '@/services/network/switchByPerson';
import { setTestNetworksShown } from '@/services/network/testNetworks';
import { useShowTestNetworks } from '@/store/experimentalStore';
import { useCrossNetworkTotalStore } from '@/store/crossNetworkTotalStore';
import {
  useNetworkStore,
  useCurrentNetwork,
  useIsNetworkSwitching,
  useSelectableNetworks,
} from '@/store/networkStore';
import { Theme } from '@/constants/themes';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useTheme } from '@/contexts/ThemeContext';
import { NFTBackground } from '@/components/common/NFTBackground';
import UniversalHeader from '@/components/common/UniversalHeader';
import NetworkList from '@/components/network/NetworkList';
import { customNetworkTagColor } from '@/components/network/NetworkBadge';

export default function NetworkSettingsScreen() {
  const tabBar = useTabBarLayout();
  const navigation =
    useNavigation<NativeStackNavigationProp<SettingsStackParamList>>();
  const { theme } = useTheme();
  const currentNetwork = useCurrentNetwork();
  const selectableNetworks = useSelectableNetworks();
  const customNetworks = useMemo(
    () =>
      selectableNetworks
        .map((id) => getNetworkConfig(id))
        .filter((cfg) => cfg.kind === 'custom'),
    [selectableNetworks]
  );
  // A list that couldn't be loaded, or a wipe, refuses adding until a
  // restart; a list saved by a newer version refuses it too.
  const refusal = customNetworkRefusal(
    useSyncExternalStore(
      subscribeCustomNetworkLoadState,
      getCustomNetworkLoadState
    ),
    useSyncExternalStore(
      subscribeCustomNetworkLoadState,
      isCustomNetworkStorageLocked
    )
  );
  const addDisabled =
    refusal !== null || customNetworks.length >= MAX_CUSTOM_NETWORKS;
  const isNetworkSwitching = useIsNetworkSwitching();
  const refreshNetworkStatus = useNetworkStore(
    (state) => state.refreshNetworkStatus
  );
  const showTestNetworks = useShowTestNetworks();
  const crossNetworkTotalEnabled = useCrossNetworkTotalStore(
    (state) => state.enabled
  );
  const setCrossNetworkTotalEnabled = useCrossNetworkTotalStore(
    (state) => state.setEnabled
  );
  const { scrollY, onScroll } = useHeaderFrost();
  const labelStyle = useWallpaperLabelStyle();
  const styles = useMemo(() => createStyles(theme), [theme]);

  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    // Refresh network statuses when the screen opens
    handleRefresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- refresh once on mount; handleRefresh is read at that commit.
  }, []);

  // Block leaving mid-switch. beforeRemove covers the back button and Android
  // Back; native-stack can't cancel a native swipe that way, so the gesture is
  // switched off for the same window. The listener reads the store directly so
  // it never acts on a stale render's flag.
  useEffect(() => {
    navigation.setOptions({ gestureEnabled: !isNetworkSwitching });
  }, [navigation, isNetworkSwitching]);

  useEffect(
    () =>
      navigation.addListener('beforeRemove', (event) => {
        if (useNetworkStore.getState().isSwitching) {
          event.preventDefault();
        }
      }),
    [navigation]
  );

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      // Refresh status for all networks
      await Promise.all(
        selectableNetworks.map((networkId) => refreshNetworkStatus(networkId))
      );
    } catch (error) {
      console.error('Failed to refresh network status:', error);
    } finally {
      setRefreshing(false);
    }
  };

  const handleNetworkSelect = async (networkId: NetworkId) => {
    if (networkId === currentNetwork || isNetworkSwitching) {
      return;
    }

    try {
      Alert.alert(
        'Switch Network',
        `Switch to ${getNetworkDisplayName(networkId)}?`,
        [
          {
            text: 'Cancel',
            style: 'cancel',
          },
          {
            text: 'Switch',
            onPress: async () => {
              try {
                // Resets navigation to the tab roots once it has switched,
                // and refreshes balances in the background.
                await switchNetworkByPerson(networkId);
              } catch (error) {
                Alert.alert(
                  'Network Switch Failed',
                  error instanceof Error
                    ? error.message
                    : 'Failed to switch network',
                  [{ text: 'OK' }]
                );
              }
            },
          },
        ]
      );
    } catch (error) {
      console.error('Network switch error:', error);
    }
  };

  // Turning test networks off while one is active switches to the default
  // network first (navigation goes back to the tab roots).
  const handleShowTestNetworks = async (shown: boolean) => {
    try {
      await setTestNetworksShown(shown);
    } catch (error) {
      Alert.alert(
        'Network Switch Failed',
        error instanceof Error ? error.message : 'Failed to switch network',
        [{ text: 'OK' }]
      );
    }
  };

  return (
    <NFTBackground>
      <SafeAreaView style={styles.container} edges={tabBar.safeEdges}>
        <UniversalHeader
          scrollY={scrollY}
          title="Networks"
          showBackButton
          onBackPress={() => navigation.goBack()}
          showAccountSelector={false}
          rightAction={
            <TouchableOpacity
              style={styles.refreshButton}
              onPress={handleRefresh}
              disabled={refreshing}
              accessibilityRole="button"
              accessibilityLabel="Refresh network status"
            >
              {refreshing ? (
                <ActivityIndicator
                  size="small"
                  color={theme.colors.primaryDark}
                />
              ) : (
                <Ionicons
                  name="refresh"
                  size={24}
                  color={theme.colors.primaryDark}
                />
              )}
            </TouchableOpacity>
          }
        />

        {/* Network List */}
        <Animated.ScrollView
          onScroll={onScroll}
          scrollEventThrottle={16}
          contentContainerStyle={tabBar.content(styles.listContainer)}
        >
          <NetworkList
            onSelect={(networkId) => void handleNetworkSelect(networkId)}
            disabled={isNetworkSwitching}
          />

          <GlassSurface level={2} style={styles.group}>
            <View style={styles.settingRow}>
              <View style={styles.settingText}>
                <Text style={styles.settingTitle}>Show test networks</Text>
                <Text style={styles.settingDescription}>
                  List test networks, marked TESTNET. Their tokens have no
                  value.
                </Text>
              </View>
              <ThemedSwitch
                hitSlop={{ top: 7, bottom: 7, left: 4, right: 4 }}
                value={showTestNetworks}
                onValueChange={(shown) => void handleShowTestNetworks(shown)}
                disabled={isNetworkSwitching}
                accessibilityLabel="Show test networks"
              />
            </View>

            <View style={styles.settingRow}>
              <View style={styles.settingText}>
                <Text style={styles.settingTitle}>
                  Show total across networks
                </Text>
                <Text style={styles.settingDescription}>
                  Home also shows the account&apos;s value on every mainnet.
                </Text>
              </View>
              <ThemedSwitch
                hitSlop={{ top: 7, bottom: 7, left: 4, right: 4 }}
                value={crossNetworkTotalEnabled}
                onValueChange={setCrossNetworkTotalEnabled}
                accessibilityLabel="Show total across networks"
              />
            </View>
          </GlassSurface>
          <Text style={[styles.sectionTitle, labelStyle]}>Custom networks</Text>
          <GlassSurface level={2} style={styles.group}>
            {customNetworks.map((cfg) => (
              <TouchableOpacity
                key={cfg.id}
                style={styles.settingRow}
                onPress={() =>
                  navigation.navigate('CustomNetworkForm', {
                    networkId: cfg.id,
                  })
                }
                accessibilityRole="button"
                accessibilityLabel={`Edit ${cfg.name}`}
              >
                <View style={styles.settingText}>
                  <View style={styles.customNameRow}>
                    <Text style={styles.customName} numberOfLines={1}>
                      {cfg.shortName}
                    </Text>
                    <Text style={styles.unverifiedTag}>UNVERIFIED</Text>
                  </View>
                  <Text style={styles.settingDescription} numberOfLines={1}>
                    {new URL(cfg.algod.url).host}
                  </Text>
                </View>
                <Ionicons
                  name="chevron-forward"
                  size={20}
                  color={theme.colors.textMuted}
                />
              </TouchableOpacity>
            ))}
            <TouchableOpacity
              style={[
                styles.addButton,
                addDisabled && styles.addButtonDisabled,
              ]}
              onPress={() => navigation.navigate('CustomNetworkForm', {})}
              disabled={addDisabled}
              accessibilityState={{ disabled: addDisabled }}
              accessibilityRole="button"
              accessibilityLabel="Add network"
            >
              <Ionicons name="add" size={20} color={theme.colors.primaryDark} />
              <Text style={styles.addButtonText}>Add network</Text>
            </TouchableOpacity>
            {refusal !== null ? (
              <Text style={styles.settingDescription}>{refusal}</Text>
            ) : (
              customNetworks.length >= MAX_CUSTOM_NETWORKS && (
                <Text style={styles.settingDescription}>
                  {`Up to ${MAX_CUSTOM_NETWORKS} custom networks`}
                </Text>
              )
            )}
          </GlassSurface>
        </Animated.ScrollView>

        {/* Switching Indicator */}
        {isNetworkSwitching && (
          <View style={[styles.switchingOverlay, tabBar.aboveBar]}>
            <GlassSurface level={3} style={styles.switchingCard}>
              <ActivityIndicator
                size="large"
                color={theme.colors.primaryDark}
              />
              <Text style={styles.switchingText}>Switching Network...</Text>
            </GlassSurface>
          </View>
        )}
      </SafeAreaView>
    </NFTBackground>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: {
      flex: 1,
    },
    refreshButton: {
      minHeight: 44,
      minWidth: 44,
      justifyContent: 'center',
      alignItems: 'center',
      borderRadius: theme.borderRadius.pill,
      backgroundColor: theme.glassLevels[1].fill,
    },
    listContainer: {
      paddingTop: 16,
      paddingHorizontal: 16,
      paddingBottom: 16,
    },
    group: { borderRadius: theme.borderRadius.xl, marginTop: theme.spacing.md },
    settingRow: {
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.colors.border,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      padding: theme.spacing.md,
    },
    settingText: {
      flex: 1,
    },
    settingTitle: {
      fontSize: 16,
      fontWeight: '600',
      color: theme.colors.text,
    },
    settingDescription: {
      ...theme.typography.bodySmall,
      color: theme.colors.textSecondary,
      marginTop: 2,
    },
    sectionTitle: {
      ...theme.typography.heading3,
      color: theme.colors.text,
      marginTop: theme.spacing.lg,
      marginLeft: theme.spacing.sm,
    },
    customNameRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
    },
    customName: {
      fontSize: 16,
      fontWeight: '600',
      color: theme.colors.text,
      flexShrink: 1,
    },
    // A lighter slate on a dark theme; the text stays theme text on a light one.
    unverifiedTag: {
      fontSize: 10,
      fontWeight: '700',
      color:
        theme.mode === 'dark'
          ? customNetworkTagColor(theme)
          : theme.colors.text,
      borderWidth: 1,
      borderColor: customNetworkTagColor(theme),
      paddingHorizontal: 6,
      paddingVertical: 2,
      borderRadius: 4,
      overflow: 'hidden',
    },
    addButton: {
      minHeight: 44,
      minWidth: 44,
      justifyContent: 'center',
      alignItems: 'center',
      flexDirection: 'row',
      gap: 6,
      borderRadius: theme.borderRadius.lg,
      backgroundColor: theme.colors.primaryLight,
      margin: theme.spacing.sm,
    },
    addButtonDisabled: {
      opacity: 0.5,
    },
    addButtonText: {
      fontSize: 16,
      fontWeight: '600',
      color: theme.colors.primaryDark,
    },
    switchingOverlay: {
      position: 'absolute',
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      backgroundColor: theme.colors.overlay,
      justifyContent: 'center',
      alignItems: 'center',
    },
    switchingCard: {
      borderRadius: theme.borderRadius.xl,
      padding: theme.spacing.lg,
      alignItems: 'center',
      minWidth: 160,
    },
    switchingText: {
      fontSize: 16,
      fontWeight: '500',
      color: theme.colors.text,
      marginTop: 12,
    },
  });
