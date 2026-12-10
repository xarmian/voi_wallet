import React, { useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Alert,
  Share,
  ActivityIndicator,
  ScrollView,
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
import QRCode from 'react-native-qrcode-svg';
import { Ionicons } from '@/components/common/Ionicons';
import { useThemedStyles, useThemeColors } from '@/hooks/useThemedStyles';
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
import { GlassCard } from '@/components/common/GlassCard';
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
  const styles = useThemedStyles(createStyles);
  const buttonRow = useButtonRowStyles();
  const enlarged = useEnlargedText();
  const themeColors = useThemeColors();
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

  if (isLoading) {
    return (
      <SafeAreaView style={styles.container} edges={['top']}>
        <View style={styles.loadingContainer}>
          <ActivityIndicator size="large" color={themeColors.primary} />
          <Text style={styles.loadingText}>Loading wallet...</Text>
        </View>
      </SafeAreaView>
    );
  }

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

        <ScrollView
          style={styles.scrollView}
          contentContainerStyle={styles.content}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
        >
          {accountBalance && (
            <GlassCard variant="light" style={styles.balanceContainer}>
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
            </GlassCard>
          )}

          {activeAccount && !addressShown && (
            <GlassCard variant="light" style={styles.checkCard}>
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
            </GlassCard>
          )}

          {activeAccount && addressShown && (
            <>
              <GlassCard variant="medium" style={styles.qrContainer} borderGlow>
                <QRCode
                  value={activeAccount.address}
                  size={180}
                  backgroundColor="white"
                  // QR modules must stay pure black on white to scan
                  color="#000000"
                />
              </GlassCard>

              <View style={styles.addressContainer}>
                <Text
                  style={[styles.addressLabel, { color: theme.colors.text }]}
                >
                  Your Address
                </Text>
                <GlassCard
                  variant="light"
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
                      color={theme.colors.primary}
                    />
                    <Text
                      style={[
                        styles.tapToCopy,
                        { color: theme.colors.primary },
                      ]}
                    >
                      Tap to copy
                    </Text>
                  </View>
                </GlassCard>
              </View>

              <View style={[styles.buttonContainer, buttonRow.row]}>
                <GlassButton
                  variant="primary"
                  label="Copy Address"
                  icon="copy-outline"
                  onPress={copyAddress}
                  style={buttonRow.button}
                />
                <GlassButton
                  variant="secondary"
                  label="Share Address"
                  icon="share-outline"
                  onPress={shareAddress}
                  style={buttonRow.button}
                />
              </View>
            </>
          )}
        </ScrollView>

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
      paddingHorizontal: theme.spacing.lg,
      paddingVertical: theme.spacing.xl,
      alignItems: 'center',
      minHeight: '100%',
    },
    loadingContainer: {
      flex: 1,
      justifyContent: 'center',
      alignItems: 'center',
    },
    loadingText: {
      fontSize: 16,
      color: theme.colors.textSecondary,
      marginTop: theme.spacing.sm,
    },
    balanceContainer: {
      marginBottom: theme.spacing.lg,
      alignItems: 'center',
      width: '100%',
      borderRadius: theme.borderRadius.xl,
    },
    balanceLabel: {
      fontSize: theme.typography.caption.fontSize,
      marginBottom: theme.spacing.xs,
      // Text shadow for readability over NFT backgrounds
      textShadowColor:
        theme.mode === 'dark'
          ? 'rgba(0, 0, 0, 0.8)'
          : 'rgba(255, 255, 255, 0.9)',
      textShadowOffset: { width: 0, height: 0 },
      textShadowRadius: 10,
    },
    balanceAmount: {
      fontSize: theme.typography.heading2.fontSize,
      fontWeight: '700',
    },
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
      borderRadius: theme.borderRadius.xxl,
      padding: theme.spacing.xl,
      marginBottom: theme.spacing.xl,
      alignItems: 'center',
    },
    addressContainer: {
      width: '100%',
      marginBottom: theme.spacing.xl,
    },
    addressLabel: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      marginBottom: theme.spacing.sm,
      textAlign: 'center',
      // Text shadow for readability over NFT backgrounds
      textShadowColor:
        theme.mode === 'dark'
          ? 'rgba(0, 0, 0, 0.8)'
          : 'rgba(255, 255, 255, 0.9)',
      textShadowOffset: { width: 0, height: 0 },
      textShadowRadius: 10,
    },
    addressBox: {
      borderRadius: theme.borderRadius.xl,
    },
    address: {
      fontSize: 13,
      textAlign: 'center',
      fontFamily: 'monospace',
      lineHeight: 20,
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
