import { useContentWidth } from '@/hooks/useContentWidth';
import { useTabBarLayout } from '@/components/navigation/TabBarInsets';
import { NFTBackground } from '@/components/common/NFTBackground';
import { GlassButton } from '@/components/common/GlassButton';
import { GlassSurface } from '@/components/common/GlassSurface';
import Animated from 'react-native-reanimated';
import { useHeaderFrost } from '@/hooks/useHeaderFrost';
import React, { useState, useEffect, useCallback } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  Alert,
  RefreshControl,
} from 'react-native';
import { Image } from 'expo-image';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { Ionicons } from '@/components/common/Ionicons';

import type { RootStackParamList } from '@/navigation/AppNavigator';
import {
  WalletConnectService,
  WalletConnectSession,
  WalletConnectMetadata,
} from '@/services/walletconnect';
import UniversalHeader from '@/components/common/UniversalHeader';
import {
  formatSessionExpiry,
  truncateAddress,
} from '@/services/walletconnect/utils';
import { useTheme } from '@/contexts/ThemeContext';
import { useEnlargedText, wordFitMultiplier } from '@/hooks/useEnlargedText';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { useWallpaperLabelStyle } from '@/hooks/useWallpaperLabelStyle';
import { Theme } from '@/constants/themes';
import { safeDappText, stripDappText } from '@/utils/signingSummary';

// Registered on the root stack and on the Settings stack: only the root's
// routes can be reached from both.
type SessionsScreenNavigationProp = NativeStackNavigationProp<
  RootStackParamList,
  'WalletConnectSessions'
>;

interface Props {
  navigation: SessionsScreenNavigationProp;
}

// The dApp's metadata, from the session or, failing that, from its peer.
function peerOf(
  session: WalletConnectSession
): Partial<WalletConnectMetadata> | undefined {
  return session.peerMetadata || session.peer?.metadata;
}

export default function SessionsScreen({ navigation }: Props) {
  const tabBar = useTabBarLayout();
  const [sessions, setSessions] = useState<WalletConnectSession[]>([]);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const { theme } = useTheme();
  const styles = useThemedStyles(createStyles);
  const labelStyle = useWallpaperLabelStyle();
  const { scrollY, onScroll } = useHeaderFrost();
  const columnWidth = useContentWidth();
  const enlarged = useEnlargedText();

  useEffect(() => {
    loadSessions();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load once on mount; loadSessions is a stable useCallback([]) read at the mount commit.
  }, []);

  const loadSessions = useCallback(async () => {
    try {
      const wcService = WalletConnectService.getInstance();
      const activeSessions = wcService.getActiveSessions();
      setSessions(activeSessions);
    } catch (error) {
      console.error('Failed to load sessions:', error);
      Alert.alert('Error', 'Failed to load WalletConnect sessions');
    }
  }, []);

  // A dApp can end its session while this screen is open.
  useEffect(() => {
    const wcService = WalletConnectService.getInstance();
    wcService.on('sessions_changed', loadSessions);
    return () => {
      wcService.off('sessions_changed', loadSessions);
    };
  }, [loadSessions]);

  const handleRefresh = useCallback(async () => {
    setIsRefreshing(true);
    await loadSessions();
    setIsRefreshing(false);
  }, [loadSessions]);

  const handleDisconnect = useCallback(
    async (session: WalletConnectSession, peerName: string) => {
      Alert.alert(
        'Disconnect Session',
        `Are you sure you want to disconnect from ${peerName}?`,
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Disconnect',
            style: 'destructive',
            onPress: async () => {
              try {
                const wcService = WalletConnectService.getInstance();
                await wcService.disconnectSession(session.topic);
                await loadSessions();
                Alert.alert('Success', 'Session disconnected successfully');
              } catch (error) {
                console.error('Failed to disconnect session:', error);
                Alert.alert(
                  'Error',
                  error instanceof Error
                    ? error.message
                    : 'Failed to disconnect session'
                );
              }
            },
          },
        ]
      );
    },
    [loadSessions]
  );

  const renderSessionItem = (session: WalletConnectSession) => {
    const accounts = session.namespaces?.algorand?.accounts || [];
    const peer = peerOf(session);
    const peerIcons = peer?.icons || [];
    const peerName = safeDappText(peer?.name) || 'Unknown dApp';
    // Not shortened: a cut URL could hide its real domain.
    const peerUrl = stripDappText(peer?.url);
    const peerDescription = stripDappText(peer?.description);

    return (
      <GlassSurface
        level={2}
        noBlur
        key={session.topic}
        style={styles.sessionItem}
      >
        <View style={styles.sessionHeader}>
          {peerIcons.length > 0 && (
            <Image
              source={{ uri: peerIcons[0] }}
              style={styles.dappIcon}
              contentFit="cover"
              cachePolicy="memory-disk"
              recyclingKey={peerIcons[0]}
              placeholder={require('../../../assets/icon.png')}
            />
          )}
          <View style={styles.sessionInfo}>
            <Text style={styles.dappName}>{peerName}</Text>
            {!!peerUrl && <Text style={styles.dappUrl}>{peerUrl}</Text>}
          </View>
          <TouchableOpacity
            style={styles.disconnectButton}
            onPress={() => handleDisconnect(session, peerName)}
            accessibilityRole="button"
            accessibilityLabel={`Disconnect ${peerName}`}
          >
            <Ionicons
              name="close-circle"
              size={24}
              color={theme.colors.error}
            />
          </TouchableOpacity>
        </View>

        <View style={styles.sessionDetails}>
          {/* A v1 session doesn't expire; one stored without its time says none. */}
          {session.connectedAt !== null && (
            <View style={styles.detailRow}>
              <Ionicons name="time" size={16} color={theme.colors.textMuted} />
              <Text style={styles.detailText}>
                {session.connectedAt === undefined
                  ? `Expires: ${formatSessionExpiry(session.expiry)}`
                  : `Connected: ${new Date(session.connectedAt).toLocaleString()}`}
              </Text>
            </View>
          )}

          <View style={styles.detailRow}>
            <Ionicons name="wallet" size={16} color={theme.colors.textMuted} />
            <Text style={styles.detailText}>Accounts: {accounts.length}</Text>
          </View>

          {accounts.length > 0 && (
            <View style={styles.accountsList}>
              {accounts.slice(0, 3).map((account) => {
                // Extract address from formatted account string
                const address = account.split(':').pop() || '';
                return (
                  <View key={account} style={styles.accountBadge}>
                    <Text style={styles.accountAddress}>
                      {truncateAddress(address)}
                    </Text>
                  </View>
                );
              })}
              {accounts.length > 3 && (
                <Text style={styles.moreAccounts}>
                  +{accounts.length - 3} more
                </Text>
              )}
            </View>
          )}
        </View>

        {!!peerDescription && (
          <Text style={styles.dappDescription}>{peerDescription}</Text>
        )}
      </GlassSurface>
    );
  };

  const renderEmptyState = () => (
    <GlassSurface level={2} style={styles.emptyState}>
      <View style={styles.emptyIcon}>
        <Ionicons name="link" size={48} color={theme.colors.primaryDark} />
      </View>
      <Text style={styles.emptyTitle}>No Connected dApps</Text>
      <Text style={styles.emptyDescription}>
        Connect to dApps by scanning QR codes or clicking connection links
      </Text>
      <GlassButton
        label="Scan QR Code"
        icon="qr-code"
        variant="primary"
        onPress={() => navigation.navigate('QRScanner')}
      />
    </GlassSurface>
  );

  return (
    <NFTBackground>
      <SafeAreaView style={styles.container} edges={tabBar.safeEdges}>
        <UniversalHeader
          scrollY={scrollY}
          title="WalletConnect Sessions"
          showBackButton
          onBackPress={() => navigation.goBack()}
        />

        <Animated.ScrollView
          contentContainerStyle={tabBar.content()}
          onScroll={onScroll}
          scrollEventThrottle={16}
          style={styles.scrollView}
          showsVerticalScrollIndicator={false}
          refreshControl={
            <RefreshControl
              refreshing={isRefreshing}
              onRefresh={handleRefresh}
            />
          }
        >
          {sessions.length > 0 ? (
            <>
              <Text
                style={[styles.sectionTitle, labelStyle]}
                maxFontSizeMultiplier={
                  enlarged
                    ? wordFitMultiplier(
                        'Active Connections',
                        20,
                        // Less the list's padding, 16 on each side.
                        columnWidth - 32
                      )
                    : undefined
                }
              >
                Active Connections ({sessions.length})
              </Text>
              {sessions.map(renderSessionItem)}
            </>
          ) : (
            renderEmptyState()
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
      padding: 16,
    },
    sectionTitle: {
      fontSize: 20,
      fontWeight: '600',
      color: theme.colors.text,
      marginBottom: 16,
    },
    sessionItem: {
      borderRadius: theme.borderRadius.xl,
      padding: 16,
      marginBottom: 12,
      ...theme.shadows.sm,
    },
    sessionHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      marginBottom: 12,
    },
    dappIcon: {
      width: 40,
      height: 40,
      borderRadius: theme.borderRadius.md,
      marginRight: 12,
    },
    sessionInfo: {
      flex: 1,
    },
    dappName: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      color: theme.colors.text,
      marginBottom: 2,
    },
    dappUrl: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.primaryDark,
    },
    disconnectButton: {
      padding: 4,
      minHeight: 44,
      minWidth: 44,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: theme.borderRadius.pill,
      backgroundColor: theme.glassLevels[1].fill,
      borderWidth: 1,
      borderColor: theme.glassLevels[2].border,
    },
    sessionDetails: {
      marginBottom: 8,
      borderTopColor: theme.colors.border,
      borderTopWidth: StyleSheet.hairlineWidth,
      paddingTop: 10,
    },
    detailRow: {
      flexDirection: 'row',
      alignItems: 'center',
      marginBottom: 6,
    },
    detailText: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
      marginLeft: 8,
      flexShrink: 1,
    },
    accountsList: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      marginTop: 4,
      marginLeft: 24,
    },
    accountBadge: {
      backgroundColor: theme.colors.primaryLight,
      paddingHorizontal: 8,
      paddingVertical: 2,
      borderRadius: theme.borderRadius.md,
      marginRight: 6,
      marginBottom: 4,
    },
    accountAddress: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.primaryDark,
    },
    moreAccounts: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
      paddingHorizontal: 8,
      paddingVertical: 2,
    },
    dappDescription: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
      lineHeight: theme.typography.body.lineHeight,
    },
    emptyState: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: 60,
      borderRadius: theme.borderRadius.xl,
      paddingHorizontal: 12,
    },
    emptyIcon: {
      padding: 16,
      borderRadius: theme.borderRadius.xl,
      backgroundColor: theme.colors.primaryLight,
    },
    emptyTitle: {
      fontSize: 20,
      fontWeight: '600',
      color: theme.colors.text,
      marginTop: 16,
      marginBottom: 8,
    },
    emptyDescription: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
      textAlign: 'center',
      lineHeight: theme.typography.body.lineHeight,
      marginBottom: 24,
      paddingHorizontal: 32,
    },
  });
