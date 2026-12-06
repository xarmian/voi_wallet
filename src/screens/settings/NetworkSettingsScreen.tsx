/**
 * Network Screen
 *
 * Pushed Settings screen for switching networks (TASK-435: was a slide-up
 * modal), over the same list as the network pill's sheet. A confirmed switch
 * puts every tab back at its root, Settings included. Leaving is blocked while
 * a switch is in flight. Below the list: "Show test networks" and "Show total
 * across networks", both off by default.
 */

import React, { useState, useEffect, useMemo } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  ScrollView,
  Alert,
  ActivityIndicator,
  Switch,
} from 'react-native';
import { Ionicons } from '@/components/common/Ionicons';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import type { SettingsStackParamList } from '@/navigation/AppNavigator';
import { NetworkId } from '@/types/network';
import { getNetworkDisplayName } from '@/services/network/config';
import { switchNetworkByPerson } from '@/services/network/switchByPerson';
import { setTestNetworksShown } from '@/services/network/testNetworks';
import { useShowTestNetworks } from '@/store/experimentalStore';
import { useCrossNetworkTotalStore } from '@/store/crossNetworkTotalStore';
import {
  useNetworkStore,
  useCurrentNetwork,
  useIsNetworkSwitching,
  useAvailableNetworks,
} from '@/store/networkStore';
import { Theme } from '@/constants/themes';
import {
  EdgeInsets,
  SafeAreaView,
  useSafeAreaInsets,
} from 'react-native-safe-area-context';
import { useTheme } from '@/contexts/ThemeContext';
import { NFTBackground } from '@/components/common/NFTBackground';
import UniversalHeader from '@/components/common/UniversalHeader';
import NetworkList from '@/components/network/NetworkList';

export default function NetworkSettingsScreen() {
  const navigation =
    useNavigation<NativeStackNavigationProp<SettingsStackParamList>>();
  const { theme } = useTheme();
  const currentNetwork = useCurrentNetwork();
  const availableNetworks = useAvailableNetworks();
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
  const insets = useSafeAreaInsets();
  const styles = useMemo(() => createStyles(theme, insets), [theme, insets]);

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
        availableNetworks.map((networkId) => refreshNetworkStatus(networkId))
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
      <SafeAreaView style={styles.container} edges={['top']}>
        <UniversalHeader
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
                <ActivityIndicator size="small" color={theme.colors.primary} />
              ) : (
                <Ionicons
                  name="refresh"
                  size={24}
                  color={theme.colors.primary}
                />
              )}
            </TouchableOpacity>
          }
        />

        {/* Network List */}
        <ScrollView contentContainerStyle={styles.listContainer}>
          <NetworkList
            onSelect={(networkId) => void handleNetworkSelect(networkId)}
            disabled={isNetworkSwitching}
          />

          <View style={styles.settingRow}>
            <View style={styles.settingText}>
              <Text style={styles.settingTitle}>Show test networks</Text>
              <Text style={styles.settingDescription}>
                List test networks, marked TESTNET. Their tokens have no value.
              </Text>
            </View>
            <Switch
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
            <Switch
              value={crossNetworkTotalEnabled}
              onValueChange={setCrossNetworkTotalEnabled}
              accessibilityLabel="Show total across networks"
            />
          </View>
        </ScrollView>

        {/* Switching Indicator */}
        {isNetworkSwitching && (
          <View style={styles.switchingOverlay}>
            <View style={styles.switchingCard}>
              <ActivityIndicator size="large" color={theme.colors.primary} />
              <Text style={styles.switchingText}>Switching Network...</Text>
            </View>
          </View>
        )}
      </SafeAreaView>
    </NFTBackground>
  );
}

const createStyles = (theme: Theme, insets: EdgeInsets) =>
  StyleSheet.create({
    container: {
      flex: 1,
    },
    refreshButton: {
      padding: 4,
    },
    listContainer: {
      paddingTop: 16,
      paddingHorizontal: 16,
      paddingBottom: 16 + insets.bottom,
    },
    settingRow: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: theme.colors.surface,
      borderRadius: 12,
      padding: 16,
      marginTop: 16,
      borderWidth: 1,
      borderColor: theme.colors.border,
      gap: 12,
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
      fontSize: 13,
      color: theme.colors.textMuted,
      marginTop: 2,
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
      backgroundColor: theme.colors.surface,
      borderRadius: 12,
      padding: 24,
      alignItems: 'center',
      minWidth: 160,
      ...theme.shadows.sm,
    },
    switchingText: {
      fontSize: 16,
      fontWeight: '500',
      color: theme.colors.text,
      marginTop: 12,
    },
  });
