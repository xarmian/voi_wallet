/**
 * AirgapHomeScreen - Dedicated home screen for airgap/signer mode
 *
 * A minimal, offline-first home screen for devices operating in signer mode.
 * No network requests, no balance display - focused purely on transaction signing.
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  useWindowDimensions,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@/components/common/Ionicons';
import {
  useNavigation,
  CompositeNavigationProp,
} from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { BottomTabNavigationProp } from '@react-navigation/bottom-tabs';
import type {
  AirgapStackParamList,
  MainTabParamList,
} from '@/navigation/AppNavigator';
import Animated, {
  FadeIn,
  FadeInDown,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
} from 'react-native-reanimated';
import { useThemedStyles, useThemeColors } from '@/hooks/useThemedStyles';
import { useButtonRowStyles } from '@/hooks/useButtonRowStyles';
import {
  WRAPPED_ROW_ITEM,
  useEnlargedText,
  wordFitMultiplier,
} from '@/hooks/useEnlargedText';
import { useTheme } from '@/contexts/ThemeContext';
import { Theme } from '@/constants/themes';
import { GlassCard } from '@/components/common/GlassCard';
import { GlassButton } from '@/components/common/GlassButton';
import { NFTBackground } from '@/components/common/NFTBackground';
import AccountListModal from '@/components/account/AccountListModal';
import AddAccountModal from '@/components/account/AddAccountModal';
import AccountAvatar from '@/components/account/AccountAvatar';
import {
  useAccounts,
  useActiveAccount,
  useWalletStore,
} from '@/store/walletStore';
import { AccountMetadata, AccountType } from '@/types/wallet';
import { useReducedMotion } from '@/hooks/useReducedMotion';
import { useOwnKeyAccounts } from '@/hooks/useOwnKeyAccounts';
import { filterAirgapSignableAccounts } from '@/services/wallet/ownKeyCustody';

// AirgapHomeScreen is the AirgapHome route of the Airgap stack, and can also
// navigate up to the parent tab navigator (e.g. the Settings tab).
type NavigationProp = CompositeNavigationProp<
  NativeStackNavigationProp<AirgapStackParamList>,
  BottomTabNavigationProp<MainTabParamList>
>;

const NO_ACCOUNTS: AccountMetadata[] = [];

const HERO_SUBTITLE =
  'Offline transaction signing device.\n' +
  'Keep this device disconnected from the internet.';

export default function AirgapHomeScreen() {
  const navigation = useNavigation<NavigationProp>();
  const styles = useThemedStyles(createStyles);
  const buttonRow = useButtonRowStyles();
  const colors = useThemeColors();
  const { theme } = useTheme();
  const { width: windowWidth } = useWindowDimensions();
  const enlarged = useEnlargedText();

  // State
  const [isAccountListVisible, setIsAccountListVisible] = useState(false);
  const [isAddAccountVisible, setIsAddAccountVisible] = useState(false);

  // Accounts this signer can sign for: its own keys (TASK-425 U2: a REKEYED
  // account that kept its key included) and Ledger accounts.
  const accounts = useAccounts();
  const signableAccounts =
    useOwnKeyAccounts(accounts, filterAirgapSignableAccounts) ?? NO_ACCOUNTS;
  const signableIds = useMemo(
    () => new Set(signableAccounts.map((acc) => acc.id)),
    [signableAccounts]
  );
  const activeAccount = useActiveAccount();
  const initialize = useWalletStore((state) => state.initialize);
  const isWalletInitialized = useWalletStore((state) => state.isInitialized);

  // Initialize wallet store on mount (loads accounts from storage)
  useEffect(() => {
    if (!isWalletInitialized) {
      initialize();
    }
  }, [isWalletInitialized, initialize]);

  // Animation for the shield icon
  const iconPulse = useSharedValue(1);
  const reducedMotion = useReducedMotion();

  useEffect(() => {
    // DR-13: this is a resting screen with a permanent pulse — under Reduce
    // Motion it must not run at all.
    if (reducedMotion) {
      iconPulse.value = 1;
      return;
    }
    iconPulse.value = withRepeat(
      withSequence(
        withTiming(1.08, { duration: 1500 }),
        withTiming(1, { duration: 1500 })
      ),
      -1,
      true
    );
  }, [iconPulse, reducedMotion]);

  const iconAnimatedStyle = useAnimatedStyle(() => ({
    transform: [{ scale: iconPulse.value }],
  }));

  // Handlers
  const handleScanSigningRequest = useCallback(() => {
    navigation.navigate('SignRequestScanner');
  }, [navigation]);

  const handleExportAccounts = useCallback(() => {
    navigation.navigate('ExportAccounts');
  }, [navigation]);

  const handleOpenSettings = useCallback(() => {
    // Navigate to settings tab
    navigation.navigate('Settings', { screen: 'SettingsMain' });
  }, [navigation]);

  const handleImportFromWallet = useCallback(() => {
    navigation.navigate('ImportFromOnlineWallet');
  }, [navigation]);

  const handleEditAccount = useCallback((accountId: string) => {
    // For now, just close the modal - edit functionality can be accessed via Settings
    setIsAccountListVisible(false);
  }, []);

  const handleAddAccountOption = useCallback(
    (type: 'create' | 'import' | 'ledger' | 'qr') => {
      setIsAddAccountVisible(false);
      // Navigate to appropriate screen based on type
      switch (type) {
        case 'create':
          navigation.navigate('CreateAccount');
          break;
        case 'import':
          navigation.navigate('MnemonicImport');
          break;
        case 'ledger':
          navigation.navigate('LedgerAccountImport');
          break;
        case 'qr':
          navigation.navigate('QRAccountImport');
          break;
      }
    },
    [navigation]
  );

  // Format address for display
  const formatAddress = (address: string) => {
    return `${address.slice(0, 6)}...${address.slice(-4)}`;
  };

  // Get account type label
  const getAccountTypeLabel = (type: AccountType) => {
    switch (type) {
      case AccountType.LEDGER:
        return 'Ledger';
      default:
        return null;
    }
  };

  // Render account list item (non-selectable, just for display)
  const renderAccountItem = useCallback(
    ({ item, index }: { item: AccountMetadata; index: number }) => {
      const typeLabel = getAccountTypeLabel(item.type);

      return (
        <Animated.View
          key={item.id}
          entering={FadeInDown.delay(100 + index * 50).springify()}
        >
          <View style={styles.accountItem}>
            <AccountAvatar address={item.address} size={40} account={item} />
            <View style={styles.accountInfo}>
              <View style={styles.accountNameRow}>
                <Text style={styles.accountName} numberOfLines={1}>
                  {item.label || 'Account'}
                </Text>
                {typeLabel && (
                  <Text style={styles.accountTypeLabel}>{typeLabel}</Text>
                )}
              </View>
              <Text style={styles.accountAddress}>
                {formatAddress(item.address)}
              </Text>
            </View>
          </View>
        </Animated.View>
      );
    },
    [styles]
  );

  return (
    <NFTBackground>
      <SafeAreaView style={styles.container} edges={['top']}>
        <ScrollView
          style={styles.scrollView}
          contentContainerStyle={styles.scrollContent}
          showsVerticalScrollIndicator={false}
        >
          {/* Header with account selector */}
          <Animated.View entering={FadeIn.duration(300)} style={styles.header}>
            <View style={styles.headerContent}>
              <Text style={styles.headerTitle}>Voi Signer</Text>
              <Text style={styles.headerSubtitle}>
                Air-gapped Signing Device
              </Text>
            </View>
            <TouchableOpacity
              style={styles.accountButton}
              onPress={() => setIsAccountListVisible(true)}
              accessibilityRole="button"
              accessibilityLabel="Choose account"
            >
              {activeAccount ? (
                <AccountAvatar
                  address={activeAccount.address}
                  size={36}
                  account={activeAccount}
                />
              ) : (
                <View style={styles.accountButtonPlaceholder}>
                  <Ionicons
                    name="person-outline"
                    size={20}
                    color={colors.textMuted}
                  />
                </View>
              )}
            </TouchableOpacity>
          </Animated.View>

          {/* Hero section - Mode indicator */}
          <Animated.View entering={FadeInDown.delay(100).springify()}>
            <GlassCard
              variant="medium"
              borderGlow
              glowColor={colors.warning}
              padding="lg"
            >
              <View style={styles.heroContent}>
                <Animated.View
                  style={[styles.heroIconContainer, iconAnimatedStyle]}
                >
                  <Ionicons
                    name="shield-checkmark"
                    size={48}
                    color={colors.warning}
                  />
                </Animated.View>
                <Text style={styles.heroTitle}>Air-gapped Signer</Text>
                <Text
                  style={styles.heroSubtitle}
                  // So 'disconnected' stays whole. The line height scales
                  // with the same multiplier.
                  maxFontSizeMultiplier={
                    enlarged
                      ? wordFitMultiplier(
                          HERO_SUBTITLE,
                          15,
                          // Less the screen's padding and the card's, each
                          // spacing.lg on both sides.
                          windowWidth - 4 * theme.spacing.lg
                        )
                      : undefined
                  }
                >
                  {HERO_SUBTITLE}
                </Text>
              </View>
            </GlassCard>
          </Animated.View>

          {/* Primary action - Scan Signing Request */}
          <Animated.View entering={FadeInDown.delay(200).springify()}>
            <GlassButton
              variant="primary"
              size="lg"
              icon="scan-outline"
              label="Scan Signing Request"
              onPress={handleScanSigningRequest}
              fullWidth
              glow
              style={styles.primaryButton}
            />
          </Animated.View>

          {/* Secondary actions */}
          <Animated.View
            entering={FadeInDown.delay(300).springify()}
            style={[styles.secondaryActions, buttonRow.row]}
          >
            <View style={[styles.secondaryButtonWrapper, buttonRow.button]}>
              <GlassButton
                variant="secondary"
                size="md"
                icon="download-outline"
                label="Import from Wallet"
                onPress={handleImportFromWallet}
                fullWidth
              />
            </View>
            <View style={[styles.secondaryButtonWrapper, buttonRow.button]}>
              <GlassButton
                variant="secondary"
                size="md"
                icon="share-outline"
                label="Export Accounts"
                onPress={handleExportAccounts}
                fullWidth
              />
            </View>
          </Animated.View>

          {/* Settings action */}
          <Animated.View entering={FadeInDown.delay(350).springify()}>
            <GlassButton
              variant="secondary"
              size="md"
              icon="settings-outline"
              label="Settings"
              onPress={handleOpenSettings}
              fullWidth
            />
          </Animated.View>

          {/* Signable accounts section */}
          <Animated.View entering={FadeInDown.delay(400).springify()}>
            <GlassCard variant="light" padding="md">
              <View
                style={[
                  styles.accountsHeader,
                  enlarged && styles.accountsHeaderWrapped,
                ]}
              >
                <Text
                  style={[styles.accountsTitle, enlarged && WRAPPED_ROW_ITEM]}
                >
                  Signing Accounts ({signableAccounts.length})
                </Text>
                <TouchableOpacity
                  style={[
                    styles.addAccountButton,
                    enlarged && styles.addAccountButtonWrapped,
                  ]}
                  onPress={() => setIsAddAccountVisible(true)}
                >
                  <Ionicons name="add" size={18} color={colors.buttonText} />
                  <Text style={styles.addAccountText}>Add</Text>
                </TouchableOpacity>
              </View>

              {signableAccounts.length === 0 ? (
                <View style={styles.emptyState}>
                  <Ionicons
                    name="wallet-outline"
                    size={48}
                    color={colors.textMuted}
                    style={styles.emptyIcon}
                  />
                  <Text style={styles.emptyTitle}>No Signable Accounts</Text>
                  <Text style={styles.emptySubtitle}>
                    Create or import an account to use this device for signing.
                  </Text>
                </View>
              ) : (
                <View style={styles.accountsList}>
                  {signableAccounts.map((account, index) =>
                    renderAccountItem({ item: account, index })
                  )}
                </View>
              )}
            </GlassCard>
          </Animated.View>

          {/* Info card */}
          <Animated.View entering={FadeInDown.delay(500).springify()}>
            <View style={styles.infoCard}>
              <Ionicons
                name="information-circle-outline"
                size={20}
                color={colors.textMuted}
              />
              <Text style={styles.infoText}>
                This device operates offline. Scan QR codes from your online
                wallet to sign transactions securely.
              </Text>
            </View>
          </Animated.View>
        </ScrollView>

        {/* Account List Modal */}
        <AccountListModal
          isVisible={isAccountListVisible}
          onClose={() => setIsAccountListVisible(false)}
          onAddAccount={() => {
            setIsAccountListVisible(false);
            setIsAddAccountVisible(true);
          }}
          onEditAccount={handleEditAccount}
          onAccountSelect={() => setIsAccountListVisible(false)}
          onlyAccountIds={signableIds}
          hideBalances
        />

        {/* Add Account Modal */}
        <AddAccountModal
          isVisible={isAddAccountVisible}
          onClose={() => setIsAddAccountVisible(false)}
          onCreateAccount={() => handleAddAccountOption('create')}
          onImportAccount={() => handleAddAccountOption('import')}
          onImportQRAccount={() => handleAddAccountOption('qr')}
          onAddWatchAccount={() => {}}
          onImportLedgerAccount={() => handleAddAccountOption('ledger')}
          airgapMode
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
    scrollContent: {
      padding: theme.spacing.lg,
      gap: theme.spacing.lg,
    },
    header: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
    },
    headerContent: {
      flex: 1,
    },
    headerTitle: {
      fontSize: 28,
      fontWeight: '700',
      color: theme.colors.text,
    },
    headerSubtitle: {
      fontSize: 14,
      color: theme.colors.textSecondary,
      marginTop: 2,
    },
    accountButton: {
      padding: 4,
    },
    accountButtonPlaceholder: {
      width: 36,
      height: 36,
      borderRadius: 18,
      backgroundColor: theme.glass.light.backgroundColor,
      borderWidth: 1,
      borderColor: theme.colors.glassBorder,
      justifyContent: 'center',
      alignItems: 'center',
    },
    heroContent: {
      alignItems: 'center',
      paddingVertical: theme.spacing.md,
    },
    heroIconContainer: {
      width: 88,
      height: 88,
      borderRadius: 44,
      backgroundColor: theme.colors.warning + '20',
      justifyContent: 'center',
      alignItems: 'center',
      marginBottom: theme.spacing.md,
    },
    heroTitle: {
      fontSize: 24,
      fontWeight: '700',
      color: theme.colors.text,
      marginBottom: theme.spacing.sm,
    },
    heroSubtitle: {
      fontSize: 15,
      color: theme.colors.textSecondary,
      textAlign: 'center',
      lineHeight: 22,
    },
    primaryButton: {
      marginTop: theme.spacing.sm,
    },
    secondaryActions: {
      flexDirection: 'row',
      gap: theme.spacing.md,
    },
    secondaryButtonWrapper: {
      // Equal columns at the default text size, with the row styles' flex: 1;
      // above it their flexBasis replaces this one.
      flexBasis: 0,
      borderRadius: theme.borderRadius.lg,
      backgroundColor:
        theme.mode === 'dark'
          ? 'rgba(40, 40, 50, 0.9)'
          : 'rgba(255, 255, 255, 0.85)',
      overflow: 'hidden',
    },
    accountsHeader: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      marginBottom: theme.spacing.md,
    },
    // Above the default text size the Add button moves below a title it
    // doesn't fit beside, right-aligned.
    accountsHeaderWrapped: {
      flexWrap: 'wrap',
      gap: theme.spacing.sm,
    },
    addAccountButtonWrapped: {
      marginLeft: 'auto',
    },
    accountsTitle: {
      fontSize: 17,
      fontWeight: '600',
      color: theme.colors.text,
    },
    addAccountButton: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: theme.colors.primary,
      borderRadius: theme.borderRadius.pill,
      paddingVertical: theme.spacing.xs + 2,
      paddingHorizontal: theme.spacing.sm + 2,
      gap: theme.spacing.xs,
    },
    addAccountText: {
      color: theme.colors.buttonText,
      fontSize: 13,
      fontWeight: '600',
    },
    accountsList: {
      gap: theme.spacing.sm,
    },
    accountItem: {
      flexDirection: 'row',
      alignItems: 'center',
      padding: theme.spacing.sm + 2,
      borderRadius: theme.borderRadius.lg,
      backgroundColor:
        theme.mode === 'dark'
          ? 'rgba(50, 50, 60, 0.95)'
          : 'rgba(255, 255, 255, 0.8)',
      borderWidth: 1,
      borderColor:
        theme.mode === 'dark'
          ? 'rgba(255, 255, 255, 0.15)'
          : theme.colors.glassBorder,
    },
    accountInfo: {
      flex: 1,
      marginLeft: theme.spacing.sm + 2,
      marginRight: theme.spacing.sm,
    },
    accountNameRow: {
      flexDirection: 'row',
      alignItems: 'center',
      marginBottom: 2,
    },
    accountName: {
      fontSize: 15,
      fontWeight: '500',
      color: theme.colors.text,
    },
    accountTypeLabel: {
      fontSize: 11,
      fontWeight: '500',
      color: theme.colors.textMuted,
      backgroundColor: theme.colors.surface,
      paddingHorizontal: 6,
      paddingVertical: 2,
      borderRadius: theme.borderRadius.sm,
      marginLeft: theme.spacing.sm,
    },
    accountAddress: {
      fontSize: 12,
      fontFamily: 'monospace',
      color: theme.colors.textMuted,
    },
    emptyState: {
      alignItems: 'center',
      paddingVertical: theme.spacing.xl,
    },
    emptyIcon: {
      marginBottom: theme.spacing.md,
      opacity: 0.5,
    },
    emptyTitle: {
      fontSize: 17,
      fontWeight: '600',
      color: theme.colors.text,
      marginBottom: theme.spacing.xs,
    },
    emptySubtitle: {
      fontSize: 14,
      color: theme.colors.textSecondary,
      textAlign: 'center',
      lineHeight: 20,
    },
    infoCard: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      padding: theme.spacing.md,
      backgroundColor: theme.glass.light.backgroundColor,
      borderRadius: theme.borderRadius.lg,
      borderWidth: 1,
      borderColor: theme.colors.glassBorder,
      gap: theme.spacing.sm,
    },
    infoText: {
      flex: 1,
      fontSize: 13,
      color: theme.colors.textSecondary,
      lineHeight: 18,
    },
  });
