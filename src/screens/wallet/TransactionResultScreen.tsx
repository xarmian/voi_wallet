import { useTabBarLayout } from '@/components/navigation/TabBarInsets';
import React, { useEffect } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  Linking,
  Alert,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRoute, useNavigation, RouteProp } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { Ionicons } from '@/components/common/Ionicons';
import { formatAddress } from '@/utils/address';
import { formatVoiBalance } from '@/utils/bigint';
import UniversalHeader from '@/components/common/UniversalHeader';
import { WalletStackParamList } from '@/navigation/AppNavigator';
import { copyToClipboard } from '@/utils/clipboard';
import { getTransactionUrl } from '@/utils/blockExplorer';
import { DEFAULT_NETWORK_ID, hasExplorer } from '@/services/network/config';
import { hapticNotify } from '@/utils/haptics';
import { NetworkId } from '@/types/network';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { Theme } from '@/constants/themes';
import { useTheme } from '@/contexts/ThemeContext';
import { NFTBackground } from '@/components/common/NFTBackground';
import { GlassSurface } from '@/components/common/GlassSurface';
import { SailScene } from '@/components/wallet/SailScene';
import { useHeaderFrost } from '@/hooks/useHeaderFrost';
import Animated from 'react-native-reanimated';
import { GlassButton } from '@/components/common/GlassButton';

type TransactionResultScreenRouteProp = RouteProp<
  WalletStackParamList,
  'TransactionResult'
>;
type TransactionResultScreenNavigationProp = NativeStackNavigationProp<
  WalletStackParamList,
  'TransactionResult'
>;

interface TransactionResultParams {
  transactionId?: string;
  recipient: string;
  recipientName?: string;
  amount: string;
  assetSymbol: string;
  assetId?: number;
  fee?: number;
  isSuccess: boolean;
  // Whether the tx was confirmed within the round window. Only meaningful when
  // isSuccess is true: `false` => submitted but still pending (distinct UI);
  // `undefined`/true => treat as confirmed success (backward-compatible default).
  confirmed?: boolean;
  // Pending copy for an outcome the caller knows more about (e.g. "may have
  // been sent" with no txid, TASK-447). Defaults to the generic pending copy.
  pendingTitle?: string;
  pendingMessage?: string;
  errorMessage?: string;
  homeRoute?: string; // Route to navigate back to (e.g., 'HomeMain' or 'NFTMain')
  networkId?: string;
}

export default function TransactionResultScreen() {
  const tabBar = useTabBarLayout();
  const route = useRoute<TransactionResultScreenRouteProp>();
  const navigation = useNavigation<TransactionResultScreenNavigationProp>();
  const params = route.params as TransactionResultParams;
  const styles = useThemedStyles(createStyles);
  const { scrollY, onScroll } = useHeaderFrost();
  const { theme } = useTheme();

  // One-time outcome haptic on mount, matching the screen's success/failure UI
  // (params.isSuccess drives the icon/title/color below). Fire-and-forget.
  useEffect(() => {
    hapticNotify(params.isSuccess ? 'success' : 'error');
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fire once on mount; result params are fixed for a given screen instance, so params.isSuccess never changes under this instance.
  }, []);

  const handleViewInExplorer = async () => {
    if (!params.transactionId) return;

    const url = getTransactionUrl(
      params.transactionId,
      params.networkId as NetworkId | undefined
    );
    try {
      await Linking.openURL(url);
    } catch (error) {
      console.error('Failed to open explorer:', error);
      Alert.alert('Error', 'Unable to open explorer link.');
    }
  };

  const handleCopyTransactionId = () => {
    if (params.transactionId) {
      copyToClipboard(
        params.transactionId,
        'Transaction ID copied to clipboard'
      );
    }
  };

  const handleBackToHome = () => {
    const homeRoute = params.homeRoute || 'HomeMain';
    // Reset navigation stack to prevent back navigation to completed transaction
    navigation.reset({
      index: 0,
      routes: [{ name: homeRoute as keyof WalletStackParamList }],
    });
  };

  // Pending = submitted successfully but not yet confirmed within the round
  // window. Only `confirmed === false` triggers this; undefined/true keep the
  // existing "Transaction Sent!" success UI (backward-compatible default).
  const isPending = params.isSuccess === true && params.confirmed === false;

  const getStatusIcon = () => {
    if (isPending) return 'time';
    return params.isSuccess ? 'checkmark' : 'close-circle';
  };

  const getStatusTitle = () => {
    if (isPending) return params.pendingTitle || 'Transaction Pending';
    return params.isSuccess ? 'Transaction Sent!' : 'Transaction Failed';
  };

  const getStatusMessage = () => {
    if (isPending) {
      if (params.pendingMessage) return params.pendingMessage;
      return 'Submitted — waiting for confirmation. It may still confirm; check your history.';
    }
    if (params.isSuccess) {
      return 'Your transaction has been submitted to the network and will be confirmed shortly.';
    }
    return (
      params.errorMessage ||
      'An error occurred while processing your transaction.'
    );
  };

  const statusColor = isPending
    ? theme.colors.warning
    : params.isSuccess
      ? theme.colors.success
      : theme.colors.error;

  return (
    <NFTBackground>
      <SafeAreaView
        style={[styles.container, tabBar.aboveBar]}
        edges={tabBar.safeEdges}
      >
        <UniversalHeader
          scrollY={scrollY}
          title={getStatusTitle()}
          showAccountSelector={false}
          onAccountSelectorPress={() => {}}
        />

        <Animated.ScrollView
          onScroll={onScroll}
          scrollEventThrottle={16}
          style={styles.content}
          contentContainerStyle={styles.contentContainer}
          showsVerticalScrollIndicator={false}
        >
          {/* Status Icon and Message */}
          <GlassSurface level={1} style={styles.statusContainer}>
            <View style={styles.ring}>
              <View
                style={[
                  styles.statusIconContainer,
                  { backgroundColor: statusColor },
                ]}
              >
                <Ionicons
                  name={getStatusIcon()}
                  size={46}
                  color={
                    isPending
                      ? theme.colors.onWarning
                      : params.isSuccess
                        ? theme.colors.onSuccess
                        : theme.colors.onError
                  }
                />
              </View>
            </View>
            <Text style={[styles.statusTitle, { color: theme.colors.text }]}>
              {getStatusTitle()}
            </Text>
            <Text
              style={[
                styles.statusMessage,
                { color: theme.colors.textSecondary },
              ]}
            >
              {getStatusMessage()}
            </Text>
          </GlassSurface>
          {params.isSuccess && !isPending && (
            <View
              style={styles.scene}
              pointerEvents="none"
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
            >
              <SailScene />
            </View>
          )}

          {/* Transaction Details */}
          <GlassSurface level={2} style={styles.detailsContainer}>
            <Text style={[styles.detailsTitle, { color: theme.colors.text }]}>
              Transaction Details
            </Text>

            <View style={styles.detailRow}>
              <Text
                style={[styles.detailLabel, { color: theme.colors.textMuted }]}
              >
                Amount
              </Text>
              <Text style={[styles.detailValue, { color: theme.colors.text }]}>
                {params.amount} {params.assetSymbol}
              </Text>
            </View>

            <View style={styles.detailRow}>
              <Text
                style={[styles.detailLabel, { color: theme.colors.textMuted }]}
              >
                To
              </Text>
              <Text style={[styles.detailValue, { color: theme.colors.text }]}>
                {params.recipientName || formatAddress(params.recipient)}
              </Text>
            </View>

            {params.fee && (
              <View style={styles.detailRow}>
                <Text
                  style={[
                    styles.detailLabel,
                    { color: theme.colors.textMuted },
                  ]}
                >
                  Fee
                </Text>
                <Text
                  style={[styles.detailValue, { color: theme.colors.text }]}
                >
                  {formatVoiBalance(params.fee)} VOI
                </Text>
              </View>
            )}

            {params.transactionId && (
              <View style={styles.detailRow}>
                <Text
                  style={[
                    styles.detailLabel,
                    { color: theme.colors.textMuted },
                  ]}
                >
                  Transaction ID
                </Text>
                <TouchableOpacity
                  style={styles.transactionIdContainer}
                  onPress={handleCopyTransactionId}
                >
                  <Text
                    style={[
                      styles.transactionIdText,
                      { color: theme.colors.secondary },
                    ]}
                  >
                    {params.transactionId.slice(0, 8)}...
                    {params.transactionId.slice(-8)}
                  </Text>
                  <Ionicons
                    name="copy-outline"
                    size={14}
                    color={theme.colors.secondary}
                  />
                </TouchableOpacity>
              </View>
            )}

            {params.isSuccess &&
              params.transactionId &&
              hasExplorer(
                (params.networkId as NetworkId | undefined) ??
                  DEFAULT_NETWORK_ID
              ) && (
                <GlassButton
                  variant="ghost"
                  style={styles.explorer}
                  label="View in Block Explorer"
                  icon="open-outline"
                  onPress={handleViewInExplorer}
                  fullWidth
                />
              )}
          </GlassSurface>
        </Animated.ScrollView>

        {/* Bottom Action */}
        <View style={styles.buttonContainer}>
          <GlassButton
            variant="primary"
            label="Back to Home"
            icon="home"
            onPress={handleBackToHome}
            fullWidth
            glow
            size="lg"
          />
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
    content: { flex: 1, paddingHorizontal: theme.spacing.md },
    contentContainer: { flexGrow: 1, paddingTop: theme.spacing.xs },
    statusContainer: {
      alignItems: 'center',
      borderTopLeftRadius: theme.borderRadius.xl,
      borderTopRightRadius: theme.borderRadius.xl,
      paddingHorizontal: theme.spacing.md,
      paddingVertical: theme.spacing.sm,
      gap: theme.spacing.xs,
    },
    ring: {
      padding: 6,
      backgroundColor: theme.glassLevels[1].fill,
      borderWidth: 1,
      borderColor: theme.glassLevels[1].border,
      borderRadius: theme.borderRadius.pill,
    },
    statusIconContainer: {
      width: 56,
      height: 56,
      borderRadius: theme.borderRadius.pill,
      alignItems: 'center',
      justifyContent: 'center',
    },
    statusTitle: {
      fontSize: 26,
      fontWeight: '800',
      letterSpacing: -1,
      textAlign: 'center',
    },
    statusMessage: { ...theme.typography.bodySmall, textAlign: 'center' },
    scene: {
      flexGrow: 1,
      minHeight: 52,
      maxHeight: 176,
      margin: -1,
      overflow: 'hidden',
    },
    detailsContainer: {
      borderBottomLeftRadius: theme.borderRadius.xl,
      borderBottomRightRadius: theme.borderRadius.xl,
      paddingHorizontal: theme.spacing.md,
      paddingTop: theme.spacing.sm,
    },
    detailsTitle: {
      ...theme.typography.heading3,
      marginBottom: theme.spacing.xs,
    },
    detailRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      minHeight: 32,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.colors.border,
    },
    detailLabel: { fontSize: 14, flexShrink: 1 },
    detailValue: {
      fontSize: 15,
      fontWeight: '600',
      textAlign: 'right',
      flex: 1,
      marginLeft: theme.spacing.md,
    },
    transactionIdContainer: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.spacing.xs,
      minHeight: 44,
      minWidth: 44,
      flexShrink: 1,
      justifyContent: 'flex-end',
    },
    transactionIdText: {
      fontSize: 13,
      fontWeight: '600',
      fontFamily: 'monospace',
      flexShrink: 1,
    },
    explorer: { borderWidth: 0 },
    buttonContainer: {
      paddingHorizontal: theme.spacing.md,
      paddingVertical: theme.spacing.sm,
    },
  });
