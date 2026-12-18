import { useTabBarLayout } from '@/components/navigation/TabBarInsets';
import React, { useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Alert,
  Share,
  ActivityIndicator,
  Pressable,
} from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  useRoute,
  useNavigation,
  CommonActions,
  CompositeNavigationProp,
} from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import type { BottomTabNavigationProp } from '@react-navigation/bottom-tabs';
import type {
  WalletStackParamList,
  MainTabParamList,
  RootStackParamList,
} from '@/navigation/AppNavigator';
import { PublicAddressQR } from '@/components/common/PublicAddressQR';
import { Ionicons } from '@/components/common/Ionicons';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { useButtonRowStyles } from '@/hooks/useButtonRowStyles';
import { FIT_ONE_LINE, useEnlargedText } from '@/hooks/useEnlargedText';
import { Theme } from '@/constants/themes';
import { useTheme } from '@/contexts/ThemeContext';
import { useActiveAccount, useActiveAccountBalance } from '@/store/walletStore';
import { useCurrentNetworkConfig } from '@/store/networkStore';
import { formatVoiBalance } from '@/utils/bigint';
import AccountListModal from '@/components/account/AccountListModal';
import AddAccountModal from '@/components/account/AddAccountModal';
import UniversalHeader from '@/components/common/UniversalHeader';
import NetworkBadge from '@/components/network/NetworkBadge';
import { NFTBackground } from '@/components/common/NFTBackground';
import { GlassSurface } from '@/components/common/GlassSurface';
import { useHeaderFrost } from '@/hooks/useHeaderFrost';
import Animated from 'react-native-reanimated';
import { GlassButton } from '@/components/common/GlassButton';
import { useFalconRecordCheck } from '@/hooks/useFalconRecordCheck';
import { FALCON_RECORD_CHECK_COPY } from '@/services/secure/falcon/postQuantum';

interface ReceiveScreenRouteParams {
  assetName?: string;
  assetId?: number;
  accountId?: string;
}

// ReceiveScreen lives in the wallet stack but can also navigate up to the
// Settings tab (account management) and to root-level import screens.
type ReceiveScreenNavigationProp = CompositeNavigationProp<
  NativeStackNavigationProp<WalletStackParamList>,
  CompositeNavigationProp<
    BottomTabNavigationProp<MainTabParamList>,
    NativeStackNavigationProp<RootStackParamList>
  >
>;

export default function ReceiveScreen() {
  const tabBar = useTabBarLayout();
  const styles = useThemedStyles(createStyles);
  const { scrollY, onScroll } = useHeaderFrost();
  const buttonRow = useButtonRowStyles();
  const enlarged = useEnlargedText();
  const navigation = useNavigation<ReceiveScreenNavigationProp>();
  const [isAccountModalVisible, setIsAccountModalVisible] = useState(false);
  const [isAddAccountModalVisible, setIsAddAccountModalVisible] =
    useState(false);

  const route = useRoute();
  const routeParams = route.params as ReceiveScreenRouteParams | undefined;
  const contextAssetName = routeParams?.assetName;
  // The active network's native token names a bare Receive and its balance.
  const nativeToken = useCurrentNetworkConfig().nativeToken;

  const activeAccount = useActiveAccount();
  const activeAccountBalance = useActiveAccountBalance();
  // A post-quantum address is shown, copied or shared only once this device's
  // key for the record is checked to derive it; anything else blocks Receive.
  const receiveGate = useFalconRecordCheck(activeAccount);
  const addressShown =
    receiveGate === 'not-post-quantum' || receiveGate === 'ok';
  const blockedCopy =
    receiveGate === 'not-post-quantum' ||
    receiveGate === 'ok' ||
    receiveGate === 'checking'
      ? null
      : FALCON_RECORD_CHECK_COPY[receiveGate];

  // Extract values without destructuring to avoid infinite loops
  const accountBalance = activeAccountBalance.balance;
  const isLoading = activeAccountBalance.isLoading;

  // Removed problematic useEffect that was causing infinite balance reloading

  const copyAddress = async () => {
    if (activeAccount && addressShown) {
      try {
        await Clipboard.setStringAsync(activeAccount.address);
        Alert.alert('Copied!', 'Address copied to clipboard');
      } catch (error) {
        console.error('Failed to copy address:', error);
        Alert.alert('Error', 'Failed to copy address');
      }
    }
  };

  const shareAddress = async () => {
    if (activeAccount && addressShown) {
      try {
        await Share.share({
          message: `My Voi wallet address: ${activeAccount.address}`,
          title: 'Voi Wallet Address',
        });
      } catch (error) {
        console.error('Failed to share address:', error);
        Alert.alert('Error', 'Failed to share address');
      }
    }
  };

  const formatBalance = (amount: number | bigint) => {
    return formatVoiBalance(amount);
  };

  const { theme } = useTheme();

  const handleAccountSelectorPress = () => {
    setIsAccountModalVisible(true);
  };

  const handleAccountModalClose = () => {
    setIsAccountModalVisible(false);
  };

  const handleAddAccount = () => {
    setIsAccountModalVisible(false);
    setIsAddAccountModalVisible(true);
  };

  return (
    <NFTBackground>
      <SafeAreaView style={styles.container} edges={['top']}>
        <UniversalHeader
          scrollY={scrollY}
          title={
            contextAssetName
              ? `Receive ${contextAssetName}`
              : `Receive ${nativeToken}`
          }
          onAccountSelectorPress={handleAccountSelectorPress}
          showBackButton={true}
          onBackPress={() => navigation.goBack()}
          rightAction={<NetworkBadge compact />}
        />

        <Animated.ScrollView
          onScroll={onScroll}
          scrollEventThrottle={16}
          style={styles.scrollView}
          contentContainerStyle={tabBar.content(styles.content)}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
        >
          {activeAccount && !addressShown && (
            <GlassSurface level={2} style={styles.checkCard}>
              {receiveGate === 'checking' ? (
                <>
                  <ActivityIndicator color={theme.colors.primary} />
                  <Text
                    style={[
                      styles.checkText,
                      { color: theme.colors.textSecondary },
                    ]}
                  >
                    Checking this account&apos;s key…
                  </Text>
                </>
              ) : (
                <>
                  <Ionicons
                    name="warning"
                    size={28}
                    color={
                      receiveGate === 'mismatch'
                        ? theme.colors.error
                        : theme.colors.warning
                    }
                  />
                  <Text
                    style={[styles.checkText, { color: theme.colors.text }]}
                  >
                    {blockedCopy}
                  </Text>
                </>
              )}
            </GlassSurface>
          )}

          {activeAccount && addressShown && (
            <GlassSurface level={2} style={styles.qrContainer}>
              <View style={styles.qrTile}>
                <PublicAddressQR address={activeAccount.address} />
              </View>

              <View style={styles.addressContainer}>
                <Text
                  style={[styles.addressLabel, { color: theme.colors.text }]}
                >
                  Your Address
                </Text>
                <Pressable
                  accessibilityRole="button"
                  style={styles.addressBox}
                  onPress={copyAddress}
                  accessibilityLabel={`Your address, ${activeAccount.address}`}
                  accessibilityHint="Copies the address to the clipboard"
                >
                  <Text style={[styles.address, { color: theme.colors.text }]}>
                    {activeAccount.address}
                  </Text>
                  <View style={styles.tapToCopyContainer}>
                    <Ionicons
                      name="copy-outline"
                      size={14}
                      color={theme.colors.secondary}
                    />
                    <Text
                      style={[
                        styles.tapToCopy,
                        { color: theme.colors.secondary },
                      ]}
                    >
                      Tap to copy
                    </Text>
                  </View>
                </Pressable>
              </View>
            </GlassSurface>
          )}

          {isLoading && (
            <GlassSurface level={2} style={styles.balanceContainer}>
              <View style={styles.loadingBalance}>
                <ActivityIndicator size="small" color={theme.colors.primary} />
                <Text style={styles.loadingText}>Loading balance...</Text>
              </View>
            </GlassSurface>
          )}

          {accountBalance && (
            <GlassSurface level={2} style={styles.balanceContainer}>
              <Text
                style={[
                  styles.balanceLabel,
                  { color: theme.colors.textSecondary },
                ]}
              >
                Current Balance
              </Text>
              <Text
                style={[styles.balanceAmount, { color: theme.colors.text }]}
                {...(enlarged && FIT_ONE_LINE)}
              >
                {formatBalance(accountBalance.amount)} {nativeToken}
              </Text>
            </GlassSurface>
          )}

          {activeAccount && addressShown && (
            <View style={[styles.buttonContainer, buttonRow.row]}>
              <GlassButton
                variant="primary"
                label="Copy Address"
                icon="copy-outline"
                onPress={copyAddress}
                style={buttonRow.button}
              />
              <GlassButton
                variant="ghost"
                label="Share Address"
                icon="share-outline"
                onPress={shareAddress}
                style={buttonRow.button}
              />
            </View>
          )}
        </Animated.ScrollView>

        {/* Account List Modal */}
        <AccountListModal
          isVisible={isAccountModalVisible}
          onClose={handleAccountModalClose}
          onAddAccount={handleAddAccount}
        />
        {/* Add Account Modal */}
        <AddAccountModal
          isVisible={isAddAccountModalVisible}
          onClose={() => setIsAddAccountModalVisible(false)}
          onCreateAccount={() => {
            setIsAddAccountModalVisible(false);
            navigation.dispatch(
              CommonActions.navigate({
                name: 'Settings',
                params: {
                  screen: 'CreateAccount',
                },
              })
            );
          }}
          onImportAccount={() => {
            setIsAddAccountModalVisible(false);
            navigation.dispatch(
              CommonActions.navigate({
                name: 'Settings',
                params: {
                  screen: 'MnemonicImport',
                },
              })
            );
          }}
          onImportLedgerAccount={() => {
            setIsAddAccountModalVisible(false);
            navigation.navigate('LedgerAccountImport');
          }}
          onImportQRAccount={() => {
            setIsAddAccountModalVisible(false);
            navigation.navigate('QRAccountImport');
          }}
          onAddWatchAccount={() => {
            setIsAddAccountModalVisible(false);
            navigation.navigate('Settings', { screen: 'AddWatchAccount' });
          }}
        />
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
      paddingHorizontal: theme.spacing.md,
      paddingTop: theme.spacing.sm,
      paddingBottom: theme.spacing.xl,
      gap: 12,
      alignItems: 'center',
      minHeight: '100%',
    },
    loadingBalance: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.spacing.sm,
    },
    loadingText: {
      flexShrink: 1,
      fontSize: 16,
      color: theme.colors.textSecondary,
    },
    balanceContainer: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      justifyContent: 'space-between',
      alignItems: 'center',
      width: '100%',
      padding: theme.spacing.md,
      borderRadius: theme.borderRadius.lg,
      gap: theme.spacing.sm,
    },
    balanceLabel: { ...theme.typography.bodySmall },
    balanceAmount: { fontSize: 16, fontWeight: '700', maxWidth: '100%' },
    checkCard: {
      width: '100%',
      borderRadius: theme.borderRadius.xl,
      padding: theme.spacing.xl,
      alignItems: 'center',
      gap: theme.spacing.md,
      marginBottom: theme.spacing.xl,
    },
    checkText: {
      fontSize: theme.typography.body.fontSize,
      textAlign: 'center',
      lineHeight: 22,
    },
    qrContainer: {
      width: '100%',
      borderRadius: theme.borderRadius.xl,
      padding: theme.spacing.lg,
      gap: theme.spacing.md,
      alignItems: 'center',
    },
    qrTile: {
      backgroundColor: theme.colors.buttonText,
      borderRadius: theme.borderRadius.lg,
      padding: theme.spacing.sm,
      ...theme.shadows.sm,
    },
    addressContainer: { width: '100%', maxWidth: 300 },
    addressLabel: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      textAlign: 'center',
    },
    addressBox: { minHeight: 44, paddingTop: theme.spacing.sm },
    address: {
      ...theme.typography.mono,
      textAlign: 'center',
      fontFamily: 'monospace',
      marginBottom: theme.spacing.sm,
    },
    tapToCopyContainer: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 4,
    },
    tapToCopy: {
      fontSize: 12,
      textAlign: 'center',
      fontWeight: '500',
    },
    buttonContainer: {
      width: '100%',
      flexDirection: 'row',
      justifyContent: 'space-between',
      gap: theme.spacing.md,
    },
  });
