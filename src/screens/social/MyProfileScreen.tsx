import { useTabBarLayout } from '@/components/navigation/TabBarInsets';
import Animated from 'react-native-reanimated';
import { useHeaderFrost } from '@/hooks/useHeaderFrost';
import { getBlockExplorerUrl } from '@/utils/blockExplorer';
import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  Linking,
  RefreshControl,
  Share,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@/components/common/Ionicons';
import { useNavigation } from '@react-navigation/native';
import * as Clipboard from 'expo-clipboard';

import { useThemedStyles } from '@/hooks/useThemedStyles';
import { useButtonRowStyles } from '@/hooks/useButtonRowStyles';
import { Theme } from '@/constants/themes';
import EnvoiProfileCard from '@/components/envoi/EnvoiProfileCard';
import { useActiveAccount, useAccountEnvoiName } from '@/store/walletStore';
import { useCurrentNetworkConfig } from '@/store/networkStore';
import { NFTBackground } from '@/components/common/NFTBackground';
import { GlassSurface } from '@/components/common/GlassSurface';
import UniversalHeader from '@/components/common/UniversalHeader';
import { useTheme } from '@/contexts/ThemeContext';
import { GlassButton } from '@/components/common/GlassButton';
import {
  FALCON_COPY_BLOCKED_TITLE,
  FALCON_SHARE_BLOCKED_TITLE,
  falconAddressCopyRefusal,
} from '@/services/wallet/falconAddressCopy';

const ENVOI_WEBSITE = 'https://envoi.sh/';

export default function MyProfileScreen() {
  const tabBar = useTabBarLayout();
  const styles = useThemedStyles(createStyles);
  const buttonRow = useButtonRowStyles();
  const { theme } = useTheme();
  const { scrollY, onScroll } = useHeaderFrost();
  const navigation = useNavigation();
  const activeAccount = useActiveAccount();
  const networkConfig = useCurrentNetworkConfig();

  const {
    nameInfo,
    isLoading: isNameLoading,
    failed: nameLookupFailed,
    checked: nameChecked,
    reload: reloadEnvoiName,
  } = useAccountEnvoiName(activeAccount?.id || '');

  // Home looks the name up only after the balance, which can take a while.
  const accountId = activeAccount?.id;
  useEffect(() => {
    if (accountId && !nameChecked && !nameLookupFailed && !isNameLoading)
      void reloadEnvoiName();
  }, [
    accountId,
    nameChecked,
    nameLookupFailed,
    isNameLoading,
    reloadEnvoiName,
  ]);

  const [isRefreshing, setIsRefreshing] = useState(false);

  const handleRefresh = useCallback(async () => {
    if (!activeAccount) {
      return;
    }

    setIsRefreshing(true);
    try {
      await reloadEnvoiName();
    } catch (error) {
      console.error('Failed to refresh envoi profile:', error);
    } finally {
      setIsRefreshing(false);
    }
  }, [activeAccount, reloadEnvoiName]);

  const handleCopyAddress = useCallback(async () => {
    if (!activeAccount?.address) {
      return;
    }

    try {
      // A post-quantum address is copied only once its key check passes.
      const refusal = await falconAddressCopyRefusal(activeAccount);
      if (refusal) {
        Alert.alert(FALCON_COPY_BLOCKED_TITLE, refusal);
        return;
      }
      await Clipboard.setStringAsync(activeAccount.address);
      Alert.alert('Copied', 'Address copied to clipboard');
    } catch (error) {
      console.error('Failed to copy address:', error);
      Alert.alert('Error', 'Failed to copy address');
    }
  }, [activeAccount]);

  const explorerUrl = networkConfig
    ? getBlockExplorerUrl(networkConfig.id)
    : undefined;
  const handleOpenExplorer = useCallback(() => {
    if (!activeAccount?.address) {
      return;
    }

    if (!explorerUrl) {
      Alert.alert('Unavailable', 'No explorer configured for this network.');
      return;
    }

    const url = `${explorerUrl.replace(/\/$/, '')}/account/${activeAccount.address}`;
    Linking.openURL(url).catch((error) => {
      console.error('Failed to open explorer:', error);
      Alert.alert('Error', 'Unable to open explorer link.');
    });
  }, [activeAccount?.address, explorerUrl]);

  const handleShareProfile = useCallback(async () => {
    if (!activeAccount) {
      return;
    }

    const message = nameInfo?.name
      ? `${nameInfo.name} on Voi\n${activeAccount.address}`
      : `${activeAccount.label || 'My Voi address'}\n${activeAccount.address}`;

    try {
      // A post-quantum address is shared only once its key check passes.
      const refusal = await falconAddressCopyRefusal(activeAccount);
      if (refusal) {
        Alert.alert(FALCON_SHARE_BLOCKED_TITLE, refusal);
        return;
      }
      await Share.share({
        message,
        title: 'Share Profile',
      });
    } catch (error) {
      console.error('Failed to share profile:', error);
    }
  }, [activeAccount, nameInfo?.name]);

  const handleOpenEnvoi = useCallback(() => {
    Linking.openURL(ENVOI_WEBSITE).catch((error) => {
      console.error('Failed to open envoi website:', error);
    });
  }, []);

  if (!activeAccount) {
    return (
      <NFTBackground>
        <SafeAreaView
          style={[styles.container, tabBar.aboveBar]}
          edges={['top']}
        >
          <UniversalHeader
            title="My Profile"
            showBackButton
            onBackPress={() => navigation.goBack()}
            showAccountSelector={false}
            onAccountSelectorPress={() => {}}
          />

          <GlassSurface level={2} style={styles.emptyState}>
            <View style={styles.iconTile}>
              <Ionicons
                name="wallet-outline"
                size={48}
                color={theme.colors.textMuted}
              />
            </View>
            <Text style={styles.emptyTitle}>No active account</Text>
            <Text style={styles.emptySubtitle}>
              Add or select an account to view your profile.
            </Text>
          </GlassSurface>
        </SafeAreaView>
      </NFTBackground>
    );
  }

  const hasEnvoiName = Boolean(nameInfo?.name);

  return (
    <NFTBackground>
      <SafeAreaView style={styles.container} edges={['top']}>
        <UniversalHeader
          scrollY={scrollY}
          title="My Profile"
          showBackButton
          onBackPress={() => navigation.goBack()}
          showAccountSelector={false}
          onAccountSelectorPress={() => {}}
        />

        <Animated.ScrollView
          onScroll={onScroll}
          scrollEventThrottle={16}
          style={styles.scrollView}
          contentContainerStyle={tabBar.content(styles.content)}
          refreshControl={
            <RefreshControl
              refreshing={isRefreshing}
              onRefresh={handleRefresh}
              tintColor={theme.colors.primary}
            />
          }
        >
          <EnvoiProfileCard
            address={activeAccount.address}
            envoiProfile={hasEnvoiName ? nameInfo : null}
            name={
              hasEnvoiName
                ? undefined
                : activeAccount.label || activeAccount.address
            }
            isLoading={false}
            title="My Profile"
            showVerifiedBadge={false}
          />

          {/* Quick Actions */}
          <GlassSurface style={styles.card} level={2}>
            <Text style={styles.cardTitle}>Quick Actions</Text>
            <View style={[styles.actionRow, buttonRow.row]}>
              <GlassButton
                variant="secondary"
                size="action"
                label="Explorer"
                icon="open-outline"
                onPress={handleOpenExplorer}
                style={buttonRow.button}
              />
              <GlassButton
                variant="secondary"
                size="action"
                label="Copy"
                icon="copy"
                onPress={handleCopyAddress}
                style={buttonRow.button}
              />
              <GlassButton
                variant="secondary"
                size="action"
                label="Share"
                icon="share-social"
                onPress={handleShareProfile}
                style={buttonRow.button}
              />
            </View>
          </GlassSurface>

          {/* Envoi Identity */}
          <GlassSurface style={styles.card} level={2}>
            <Text style={styles.cardTitle}>Envoi Identity</Text>
            {!networkConfig.capabilities.envoi ? (
              // Any name found here is from another name service.
              <Text style={styles.helperText}>
                Envoi names are on Voi. Switch to Voi to see yours.
              </Text>
            ) : hasEnvoiName ? (
              <>
                <Text style={styles.identityLabel}>Envoi Name</Text>
                <Text style={styles.identityValue}>{nameInfo?.name}</Text>
                <Text style={styles.helperText}>
                  Your Envoi profile is how friends find you on Voi.
                </Text>
              </>
            ) : nameLookupFailed ? (
              <>
                <Text style={styles.helperText}>
                  {"Couldn't check your Envoi name."}
                </Text>
                <GlassButton
                  variant="secondary"
                  size="md"
                  label="Retry"
                  icon="refresh"
                  onPress={() => void reloadEnvoiName()}
                  style={{ marginTop: theme.spacing.sm }}
                />
              </>
            ) : isNameLoading || !nameChecked ? (
              <Text style={styles.helperText}>Checking your Envoi name...</Text>
            ) : (
              <>
                <Text style={styles.helperText}>
                  You have not linked an Envoi name to this account yet.
                </Text>
                <GlassButton
                  variant="primary"
                  size="md"
                  label="Register at envoi.sh"
                  onPress={handleOpenEnvoi}
                  style={{ marginTop: theme.spacing.sm }}
                />
              </>
            )}
          </GlassSurface>

          {/* Wallet Address */}
          <GlassSurface style={styles.card} level={2}>
            <Text style={styles.cardTitle}>Wallet Address</Text>
            <TouchableOpacity
              style={styles.addressContainer}
              onPress={handleCopyAddress}
            >
              <Text style={styles.address}>{activeAccount.address}</Text>
              <Ionicons name="copy" size={20} color={theme.colors.primary} />
            </TouchableOpacity>
          </GlassSurface>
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
    card: {
      padding: theme.spacing.md,
      marginBottom: theme.spacing.md,
      borderRadius: theme.borderRadius.xl,
    },
    cardTitle: {
      ...theme.typography.heading3,
      color: theme.colors.text,
      marginBottom: theme.spacing.md,
    },
    actionRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      gap: theme.spacing.sm,
    },
    identityLabel: {
      fontSize: 14,
      color: theme.colors.textSecondary,
      marginBottom: theme.spacing.xs,
    },
    identityValue: {
      fontSize: 16,
      fontWeight: '600',
      color: theme.colors.text,
      marginBottom: theme.spacing.sm,
    },
    helperText: {
      ...theme.typography.bodySmall,
      color: theme.colors.textSecondary,
    },
    addressContainer: {
      minHeight: 48,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      padding: theme.spacing.sm,
      backgroundColor: theme.colors.surfacePressed,
      borderRadius: theme.borderRadius.md,
    },
    address: {
      flex: 1,
      marginRight: theme.spacing.sm,
      fontFamily: 'monospace',
      color: theme.colors.text,
      fontSize: 13,
    },
    iconTile: {
      backgroundColor: theme.colors.primaryLight,
      padding: theme.spacing.md,
      borderRadius: theme.borderRadius.lg,
    },
    emptyState: {
      margin: theme.spacing.md,
      borderRadius: theme.borderRadius.xl,
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      padding: theme.spacing.lg,
    },
    emptyTitle: {
      fontSize: 18,
      fontWeight: '600',
      color: theme.colors.text,
      marginTop: theme.spacing.sm,
    },
    emptySubtitle: {
      fontSize: 14,
      color: theme.colors.textSecondary,
      textAlign: 'center',
      marginTop: theme.spacing.sm,
    },
  });
