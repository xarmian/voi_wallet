import { useTabBarLayout } from '@/components/navigation/TabBarInsets';
/**
 * Export Accounts Screen (Signer Mode)
 *
 * This screen allows users in signer mode to export their accounts
 * via QR code so they can be imported as REMOTE_SIGNER accounts
 * in the wallet app on another device.
 */

import { NFTBackground } from '@/components/common/NFTBackground';
import { GlassSurface } from '@/components/common/GlassSurface';
import Animated from 'react-native-reanimated';
import { useHeaderFrost } from '@/hooks/useHeaderFrost';
import UniversalHeader from '@/components/common/UniversalHeader';
import React, { useState, useMemo } from 'react';
import {
  Alert,
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  Platform,
  ActivityIndicator,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useNavigation } from '@react-navigation/native';
import { Ionicons } from '@/components/common/Ionicons';
import QRCode from 'react-native-qrcode-svg';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { useSecureScreen } from '@/hooks/useSecureScreen';
import { useOwnKeyAccounts } from '@/hooks/useOwnKeyAccounts';
import { OwnKeyAccount } from '@/services/wallet/ownKeyCustody';
import { useTheme } from '@/contexts/ThemeContext';
import { Theme } from '@/constants/themes';
import { useWalletStore } from '@/store/walletStore';
import { useSignerConfig } from '@/store/remoteSignerStore';
import {
  RemoteSignerService,
  shouldUseAnimatedQR,
} from '@/services/remoteSigner';
import { AnimatedQRCode } from '@/components/remoteSigner';
import SignerAuthModal from '@/components/remoteSigner/SignerAuthModal';
import { AccountMetadata, AuthenticationRequiredError } from '@/types/wallet';
import { formatAddress } from '@/utils/address';

// QR scan colors stay fixed in both themes.
const QR_COLORS = { background: 'white', foreground: '#000000' } as const;

/**
 * A frozen, signed pairing session ready to render as a QR.
 *
 * `key` binds the exact (device, selected address SET) the payload was signed
 * for. Any change to the account selection produces a different `key`, which
 * invalidates this session: each per-account signature binds the whole set + the
 * single frozen `ts`, so a changed selection can NEVER reuse these signatures —
 * the session must be regenerated and re-signed as a whole (DR-9, whole-session
 * cache — NOT per-address).
 */
interface PairingSession {
  /** `${deviceId}::${sortedSelectedAddrs.join(',')}` — the cache/invalidation key. */
  key: string;
  /** Encoded (raw-JSON) pairing payload for the QR. */
  encoded: string;
  /** Whether the payload exceeds one static frame and needs BC-UR animation. */
  useAnimated: boolean;
}

export default function ExportAccountsScreen() {
  const tabBar = useTabBarLayout();
  const { theme } = useTheme();
  const styles = useThemedStyles(createStyles);
  const accounts = useWalletStore((state) => state.wallet?.accounts ?? []);
  // TASK-425 U2: the accounts whose own secret this device holds, a REKEYED
  // one included, not the STANDARD type alone.
  const signableAccounts = useOwnKeyAccounts(accounts);

  if (signableAccounts === null) {
    return (
      <NFTBackground>
        <SafeAreaView
          style={[styles.container, tabBar.aboveBar]}
          edges={tabBar.safeEdges}
        >
          <ActivityIndicator
            style={{ flex: 1 }}
            size="large"
            color={theme.colors.primary}
          />
        </SafeAreaView>
      </NFTBackground>
    );
  }
  return <ExportAccountsContent signableAccounts={signableAccounts} />;
}

function ExportAccountsContent({
  signableAccounts,
}: {
  signableAccounts: OwnKeyAccount[];
}) {
  const tabBar = useTabBarLayout();
  const { theme } = useTheme();
  const styles = useThemedStyles(createStyles);
  const navigation = useNavigation();
  const { scrollY, onScroll } = useHeaderFrost();

  // Block OS screenshots / screen recordings while an account-pairing QR is on
  // screen (no-op on web/extension).
  useSecureScreen();

  const signerConfig = useSignerConfig();

  // Track selected accounts
  const [selectedAccountIds, setSelectedAccountIds] = useState<Set<string>>(
    () => new Set(signableAccounts.map((a: AccountMetadata) => a.id))
  );

  // The frozen, signed pairing session (whole-session cache — see PairingSession).
  const [session, setSession] = useState<PairingSession | null>(null);
  const [isGenerating, setIsGenerating] = useState(false);
  const [showAuthModal, setShowAuthModal] = useState(false);

  const selectedAccounts = useMemo(
    () =>
      signableAccounts.filter((acc: AccountMetadata) =>
        selectedAccountIds.has(acc.id)
      ),
    [signableAccounts, selectedAccountIds]
  );

  // Canonical cache key for the current selection: device id + the sorted
  // address SET. Recomputes on any selection change; when it diverges from the
  // frozen session's key the displayed QR is stale and must be regenerated
  // (re-signed as a whole — each signature binds the full set + ts).
  const selectedKey = useMemo(() => {
    if (!signerConfig || selectedAccounts.length === 0) return null;
    const sortedAddrs = selectedAccounts
      .map((acc: AccountMetadata) => acc.address)
      .sort();
    return `${signerConfig.deviceId}::${sortedAddrs.join(',')}`;
  }, [signerConfig, selectedAccounts]);

  // The displayed QR is only valid while the frozen session matches the current
  // selection. A selection change invalidates it (cache miss) → user regenerates.
  const isSessionValid = session !== null && session.key === selectedKey;

  const toggleAccount = (accountId: string) => {
    setSelectedAccountIds((prev) => {
      const next = new Set(prev);
      if (next.has(accountId)) {
        next.delete(accountId);
      } else {
        next.add(accountId);
      }
      return next;
    });
  };

  const selectAll = () => {
    setSelectedAccountIds(
      new Set(signableAccounts.map((a: AccountMetadata) => a.id))
    );
  };

  const selectNone = () => {
    setSelectedAccountIds(new Set());
  };

  // Freeze + sign the current selection into a session (all accounts signed
  // after a SINGLE unlock; the 60s key cache means one PIN entry covers them).
  const generateSession = async (pin?: string) => {
    if (
      !signerConfig ||
      selectedAccounts.length === 0 ||
      selectedKey === null
    ) {
      return;
    }

    setIsGenerating(true);
    try {
      const accountsForPairing = selectedAccounts.map(
        (acc: AccountMetadata) => ({
          address: acc.address,
          publicKey: acc.publicKey,
          label: acc.label,
        })
      );

      const pairing = await RemoteSignerService.createSignedPairingPayload(
        signerConfig.deviceId,
        signerConfig.deviceName,
        accountsForPairing,
        pin
      );
      const encoded = RemoteSignerService.encodePayload(pairing);

      setSession({
        key: selectedKey,
        encoded,
        useAnimated: shouldUseAnimatedQR(encoded),
      });
    } catch (error) {
      const messageText =
        error instanceof AuthenticationRequiredError
          ? 'Authentication failed. Please try again.'
          : error instanceof Error
            ? error.message
            : 'Failed to generate the pairing QR code.';
      showAlert('Could Not Generate QR', messageText);
    } finally {
      setIsGenerating(false);
    }
  };

  // Explicit "Generate pairing QR" action — gate behind unlock/PIN.
  const handleGeneratePress = () => {
    if (selectedAccounts.length === 0 || isGenerating) return;
    setShowAuthModal(true);
  };

  const handleAuthSuccess = (pin?: string) => {
    setShowAuthModal(false);
    void generateSession(pin);
  };

  const handleAuthCancel = () => {
    setShowAuthModal(false);
  };

  // Cross-platform alert helper
  const showAlert = (title: string, message: string) => {
    if (Platform.OS === 'web') {
      window.alert(`${title}\n\n${message}`);
    } else {
      Alert.alert(title, message);
    }
  };

  if (!signerConfig) {
    return (
      <NFTBackground>
        <SafeAreaView
          style={[styles.container, tabBar.aboveBar]}
          edges={tabBar.safeEdges}
        >
          <UniversalHeader
            scrollY={scrollY}
            title="Export Accounts"
            showBackButton
            backAccessibilityLabel="Go back"
            onBackPress={() => navigation.goBack()}
            showAccountSelector={false}
          />
          <GlassSurface level={2} style={styles.emptyState}>
            <Ionicons
              name="warning-outline"
              style={[
                styles.stateIcon,
                { backgroundColor: theme.colors.warningLight },
              ]}
              size={48}
              color={theme.colors.warning}
            />
            <Text style={styles.emptyText}>
              Signer mode not configured. Please set up signer mode first.
            </Text>
          </GlassSurface>
        </SafeAreaView>
      </NFTBackground>
    );
  }

  if (signableAccounts.length === 0) {
    return (
      <NFTBackground>
        <SafeAreaView
          style={[styles.container, tabBar.aboveBar]}
          edges={tabBar.safeEdges}
        >
          <UniversalHeader
            scrollY={scrollY}
            title="Export Accounts"
            showBackButton
            backAccessibilityLabel="Go back"
            onBackPress={() => navigation.goBack()}
            showAccountSelector={false}
          />
          <GlassSurface level={2} style={styles.emptyState}>
            <Ionicons
              name="wallet-outline"
              style={[
                styles.stateIcon,
                { backgroundColor: theme.colors.primaryLight },
              ]}
              size={48}
              color={theme.colors.textSecondary}
            />
            <Text style={styles.emptyText}>
              No signable accounts found. Create or import an account first.
            </Text>
          </GlassSurface>
        </SafeAreaView>
      </NFTBackground>
    );
  }

  return (
    <NFTBackground>
      <SafeAreaView style={styles.container} edges={tabBar.safeEdges}>
        {/* Header */}
        <UniversalHeader
          scrollY={scrollY}
          title="Export Accounts"
          showBackButton
          backAccessibilityLabel="Go back"
          onBackPress={() => navigation.goBack()}
          showAccountSelector={false}
        />

        <Animated.ScrollView
          onScroll={onScroll}
          scrollEventThrottle={16}
          style={styles.content}
          contentContainerStyle={tabBar.content(styles.scrollContent)}
        >
          {/* Info Card */}
          <GlassSurface level={2} style={styles.infoCard}>
            <Ionicons
              name="qr-code-outline"
              size={24}
              color={theme.colors.primary}
              style={styles.infoIcon}
            />
            <View style={styles.infoContent}>
              <Text style={styles.infoTitle}>Export to Wallet</Text>
              <Text style={styles.infoDescription}>
                Scan this QR code with your online wallet device to import these
                accounts as air-gapped signer accounts. You&apos;ll be able to
                approve transactions from this device.
              </Text>
            </View>
          </GlassSurface>

          {/* Device Info */}
          <GlassSurface level={2} style={styles.deviceInfo}>
            <Text style={styles.deviceLabel}>Signer Device</Text>
            <Text style={styles.deviceName}>{signerConfig.deviceName}</Text>
            <Text style={styles.deviceId}>ID: {signerConfig.deviceId}</Text>
          </GlassSurface>

          {/* Account Selection */}
          <GlassSurface level={2} style={styles.accountSection}>
            <View style={styles.accountHeader}>
              <Text style={styles.sectionTitle}>
                Select Accounts ({selectedAccountIds.size}/
                {signableAccounts.length})
              </Text>
              <View style={styles.selectButtons}>
                <TouchableOpacity
                  onPress={selectAll}
                  style={styles.selectButton}
                  accessibilityRole="button"
                  accessibilityLabel="Select all accounts"
                >
                  <Text style={styles.selectButtonText}>All</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={selectNone}
                  style={styles.selectButton}
                  accessibilityRole="button"
                  accessibilityLabel="Deselect all accounts"
                >
                  <Text style={styles.selectButtonText}>None</Text>
                </TouchableOpacity>
              </View>
            </View>

            {signableAccounts.map((account: AccountMetadata) => (
              <TouchableOpacity
                key={account.id}
                style={[
                  styles.accountItem,
                  selectedAccountIds.has(account.id) &&
                    styles.accountItemSelected,
                ]}
                onPress={() => toggleAccount(account.id)}
                accessible
                accessibilityRole="checkbox"
                // The row renders the label above the address, but falls back to
                // the address for both when unlabeled — announce it once.
                accessibilityLabel={
                  account.label
                    ? `${account.label}, ${formatAddress(account.address)}`
                    : formatAddress(account.address)
                }
                accessibilityState={{
                  checked: selectedAccountIds.has(account.id),
                }}
              >
                <View style={styles.accountCheckbox}>
                  {selectedAccountIds.has(account.id) ? (
                    <Ionicons
                      name="checkbox"
                      size={24}
                      color={theme.colors.primary}
                    />
                  ) : (
                    <Ionicons
                      name="square-outline"
                      size={24}
                      color={theme.colors.textSecondary}
                    />
                  )}
                </View>
                <View style={styles.accountInfo}>
                  <Text style={styles.accountName}>
                    {account.label || formatAddress(account.address)}
                  </Text>
                  <Text style={styles.accountAddress}>
                    {formatAddress(account.address)}
                  </Text>
                </View>
              </TouchableOpacity>
            ))}
          </GlassSurface>

          {/* Generate action — explicit, PIN-gated, async. Shown until a valid
            (matching-selection) signed session exists. */}
          {selectedAccountIds.size > 0 && !isSessionValid && (
            <TouchableOpacity
              style={[
                styles.generateButton,
                isGenerating && styles.generateButtonDisabled,
              ]}
              onPress={handleGeneratePress}
              disabled={isGenerating}
              accessibilityRole="button"
              accessibilityLabel={
                isGenerating ? 'Generating pairing QR' : 'Generate pairing QR'
              }
              accessibilityState={{
                disabled: isGenerating,
                busy: isGenerating,
              }}
            >
              {isGenerating ? (
                <ActivityIndicator
                  size="small"
                  color={theme.colors.buttonText}
                />
              ) : (
                <Ionicons
                  name="qr-code-outline"
                  size={20}
                  color={theme.colors.buttonText}
                />
              )}
              <Text style={styles.generateButtonText}>
                {isGenerating ? 'Generating…' : 'Generate Pairing QR'}
              </Text>
            </TouchableOpacity>
          )}

          {selectedAccountIds.size > 0 && !isSessionValid && !isGenerating && (
            <View style={styles.generateHintContainer}>
              <Text style={styles.generateHint}>
                You&apos;ll be asked to authenticate. Each account is
                cryptographically signed so the wallet can verify this device
                controls it.
              </Text>
            </View>
          )}

          {/* QR Code Display — only while the frozen session matches the current
            selection. Static payloads render RAW JSON via the plain QRCode; only
            multi-frame payloads use the BC-UR animated transport. */}
          {isSessionValid && session && (
            <GlassSurface level={2} style={styles.qrSection}>
              <Text style={styles.sectionTitle}>Scan with Wallet Device</Text>
              <View style={styles.qrContainer}>
                {session.useAnimated ? (
                  <AnimatedQRCode
                    data={session.encoded}
                    size={220}
                    showControls
                    showFrameCounter
                  />
                ) : (
                  <QRCode
                    value={session.encoded}
                    size={220}
                    backgroundColor={QR_COLORS.background}
                    color={QR_COLORS.foreground}
                  />
                )}
              </View>
              <Text style={styles.qrHint}>
                Open the Voi Wallet app on your online device and scan this QR
                code to import these accounts.
              </Text>
            </GlassSurface>
          )}

          {selectedAccountIds.size === 0 && (
            <GlassSurface level={2} style={styles.noSelectionHint}>
              <Ionicons
                name="information-circle-outline"
                size={20}
                color={theme.colors.textSecondary}
              />
              <Text style={styles.noSelectionText}>
                Select at least one account to generate the QR code
              </Text>
            </GlassSurface>
          )}
        </Animated.ScrollView>

        <SignerAuthModal
          visible={showAuthModal}
          onSuccess={handleAuthSuccess}
          onCancel={handleAuthCancel}
          transactionCount={selectedAccounts.length}
          message={
            selectedAccounts.length === 1
              ? 'Sign pairing for 1 account'
              : `Sign pairing for ${selectedAccounts.length} accounts`
          }
          biometricPromptMessage="Authenticate to sign this pairing"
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
    content: {
      flex: 1,
    },
    scrollContent: {
      padding: 16,
    },
    stateIcon: {
      padding: 12,
      borderRadius: theme.borderRadius.lg,
      overflow: 'hidden',
    },
    emptyState: {
      justifyContent: 'center',
      alignItems: 'center',
      padding: 24,
      borderRadius: theme.borderRadius.xl,
      marginVertical: 'auto',
      marginHorizontal: 16,
    },
    emptyText: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
      textAlign: 'center',
      marginTop: theme.spacing.md,
    },
    infoCard: {
      flexDirection: 'row',
      borderRadius: theme.borderRadius.xl,
      padding: theme.spacing.md,
      marginBottom: theme.spacing.lg,
    },
    infoIcon: {
      marginRight: theme.spacing.md,
      marginTop: 2,
    },
    infoContent: {
      flex: 1,
    },
    infoTitle: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      color: theme.colors.primaryDark,
      marginBottom: 4,
    },
    infoDescription: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
      lineHeight: theme.typography.body.lineHeight,
    },
    deviceInfo: {
      borderRadius: theme.borderRadius.xl,
      padding: theme.spacing.md,
      marginBottom: theme.spacing.lg,
    },
    deviceLabel: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
      marginBottom: 4,
    },
    deviceName: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      color: theme.colors.text,
    },
    deviceId: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
      marginTop: 4,
      fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
    },
    accountSection: {
      marginBottom: 16,
      borderRadius: theme.borderRadius.xl,
    },
    accountHeader: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      marginBottom: 10,
      paddingHorizontal: 16,
      paddingTop: 12,
      flexWrap: 'wrap',
    },
    sectionTitle: {
      fontSize: theme.typography.heading3.fontSize,
      fontWeight: '600',
      color: theme.colors.text,
      flexShrink: 1,
    },
    selectButtons: {
      flexDirection: 'row',
      gap: theme.spacing.sm,
    },
    selectButton: {
      paddingHorizontal: theme.spacing.sm,
      paddingVertical: theme.spacing.xs,
      backgroundColor: theme.glassLevels[1].fill,
      borderRadius: theme.borderRadius.pill,
      borderWidth: 1,
      borderColor: theme.glassLevels[2].border,
      minHeight: 44,
      minWidth: 44,
      alignItems: 'center',
      justifyContent: 'center',
    },
    selectButtonText: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.primaryDark,
    },
    accountItem: {
      flexDirection: 'row',
      alignItems: 'center',
      borderTopColor: theme.colors.border,
      borderTopWidth: StyleSheet.hairlineWidth,
      paddingTop: 10,
      paddingHorizontal: 16,
      paddingVertical: 14,
    },
    accountItemSelected: {
      backgroundColor: theme.colors.primaryLight,
    },
    accountCheckbox: {
      marginRight: theme.spacing.md,
    },
    accountInfo: {
      flex: 1,
    },
    accountName: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '500',
      color: theme.colors.text,
    },
    accountAddress: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
      fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
      marginTop: 2,
    },
    generateButton: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: theme.spacing.sm,
      backgroundColor: theme.colors.primary,
      paddingVertical: theme.spacing.md,
      borderRadius: theme.borderRadius.lg,
      marginTop: theme.spacing.sm,
      minHeight: 48,
      borderWidth: 1,
      borderColor: theme.colors.glassBorder,
    },
    generateButtonDisabled: {
      opacity: 0.6,
    },
    generateButtonText: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      color: theme.colors.buttonText,
      flexShrink: 1,
    },
    generateHintContainer: {
      marginTop: theme.spacing.sm,
      paddingHorizontal: theme.spacing.md,
      backgroundColor: theme.glassLevels[2].fill,
      borderRadius: theme.borderRadius.lg,
      paddingVertical: 12,
      overflow: 'hidden',
    },
    generateHint: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
      textAlign: 'center',
      lineHeight: theme.typography.body.lineHeight,
    },
    qrSection: {
      alignItems: 'center',
      marginTop: theme.spacing.md,
      borderRadius: theme.borderRadius.xl,
      paddingVertical: 16,
    },
    qrContainer: {
      backgroundColor: QR_COLORS.background,
      borderRadius: theme.borderRadius.xl,
      padding: theme.spacing.lg,
      marginTop: theme.spacing.md,
      marginBottom: theme.spacing.md,
    },
    qrHint: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
      textAlign: 'center',
      paddingHorizontal: theme.spacing.lg,
      lineHeight: theme.typography.body.lineHeight,
    },
    noSelectionHint: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      padding: theme.spacing.lg,
      gap: theme.spacing.sm,
      borderRadius: theme.borderRadius.xl,
    },
    noSelectionText: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
      flexShrink: 1,
    },
  });
