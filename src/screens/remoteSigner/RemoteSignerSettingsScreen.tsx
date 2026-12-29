import {
  TabBarForm,
  useTabBarLayout,
} from '@/components/navigation/TabBarInsets';
/**
 * Remote Signer Settings Screen
 *
 * This screen allows users to:
 * - Switch between wallet and signer modes
 * - Configure signer device settings
 * - Access export/import features
 */

import { ChromeGlass } from '@/components/common/ChromeGlass';
import { NFTBackground } from '@/components/common/NFTBackground';
import { GlassSurface } from '@/components/common/GlassSurface';
import Animated from 'react-native-reanimated';
import { useHeaderFrost } from '@/hooks/useHeaderFrost';
import { SignerHeaderFrame } from '@/components/remoteSigner/SignerHeaderFrame';
import React, { useState, useEffect, useMemo } from 'react';
import {
  Alert,
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  Platform,
  TextInput,
  ActivityIndicator,
  KeyboardAvoidingView,
} from 'react-native';
import { NativeModal } from '@/components/common/NativeModal';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useNavigation } from '@react-navigation/native';
import { Ionicons } from '@/components/common/Ionicons';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { useCoverPaused } from '@/hooks/useCoverPaused';
import { useTheme } from '@/contexts/ThemeContext';
import { Theme } from '@/constants/themes';
import {
  useRemoteSignerStore,
  useAppMode,
  useSignerConfig,
  useRemoteSignerInitialized,
  usePairedSignersArray,
} from '@/store/remoteSignerStore';
import { useAccounts, useWalletStore } from '@/store/walletStore';
import { AppMode } from '@/types/remoteSigner';
import { AccountType } from '@/types/wallet';
import { useOwnKeyAccounts } from '@/hooks/useOwnKeyAccounts';
import {
  filterTransferableAccounts,
  OwnKeyAccount,
} from '@/services/wallet/ownKeyCustody';
import * as Updates from 'expo-updates';
import AccountListModal from '@/components/account/AccountListModal';
import { TransferToAirgapFlow } from '@/components/remoteSigner/TransferToAirgapFlow';

const NO_ACCOUNTS: OwnKeyAccount[] = [];

export const SIGNER_MODE_POST_QUANTUM_NOTICE =
  'This wallet holds a post-quantum account. Signer Mode offers no post-quantum features (upgrade, key repair, self-test). Switch back to Wallet Mode to use them; your keys stay on this device.';

// Cross-platform alert helper
const showAlert = (
  title: string,
  message: string,
  buttons?: {
    text: string;
    onPress?: () => void;
    style?: 'default' | 'cancel' | 'destructive';
  }[]
) => {
  if (Platform.OS === 'web') {
    if (buttons && buttons.length > 1) {
      const confirmed = window.confirm(`${title}\n\n${message}`);
      if (confirmed) {
        const confirmButton =
          buttons.find((b) => b.style !== 'cancel') || buttons[0];
        confirmButton?.onPress?.();
      } else {
        const cancelButton = buttons.find((b) => b.style === 'cancel');
        cancelButton?.onPress?.();
      }
    } else {
      window.alert(`${title}\n\n${message}`);
      buttons?.[0]?.onPress?.();
    }
  } else {
    Alert.alert(title, message, buttons);
  }
};

export default function RemoteSignerSettingsScreen() {
  const tabBar = useTabBarLayout();
  const { theme } = useTheme();
  const styles = useThemedStyles(createStyles);
  const { scrollY, onScroll } = useHeaderFrost();
  const navigation = useNavigation<any>();
  const covered = useCoverPaused();

  const isInitialized = useRemoteSignerInitialized();
  const appMode = useAppMode();
  const signerConfig = useSignerConfig();
  const pairedSigners = usePairedSignersArray();
  const accounts = useAccounts();
  const refresh = useWalletStore((state) => state.refresh);
  const hasPostQuantumAccount = useWalletStore(
    (state) =>
      state.wallet?.accounts.some((a) => a.type === AccountType.FALCON) ?? false
  );

  // The accounts whose own key we hold and which that key controls, so they
  // can be transferred to airgap (TASK-425 U2: an undone rekey included).
  // Wallet mode only: the check contacts the networks, and a signer is offline.
  const transferableAccounts =
    useOwnKeyAccounts(
      isInitialized && appMode === 'wallet' ? accounts : NO_ACCOUNTS,
      filterTransferableAccounts
    ) ?? NO_ACCOUNTS;
  const transferableIds = useMemo(
    () => new Set(transferableAccounts.map((acc) => acc.id)),
    [transferableAccounts]
  );

  const initialize = useRemoteSignerStore((state) => state.initialize);
  const setAppMode = useRemoteSignerStore((state) => state.setAppMode);
  const initializeSignerConfig = useRemoteSignerStore(
    (state) => state.initializeSignerConfig
  );
  const updateSignerDeviceName = useRemoteSignerStore(
    (state) => state.updateSignerDeviceName
  );

  const [isModeSwitching, setIsModeSwitching] = useState(false);
  // Seed from the persisted config so a mount with signerConfig already present
  // shows the stored name (the old effect populated it post-mount); the
  // render-time mirror below keeps it in sync on later config changes.
  const [deviceName, setDeviceName] = useState(signerConfig?.deviceName ?? '');
  const [isEditingName, setIsEditingName] = useState(false);
  const [showSetupModal, setShowSetupModal] = useState(false);
  const [setupDeviceName, setSetupDeviceName] = useState('');

  // Transfer to Airgap state
  const [showAccountSelector, setShowAccountSelector] = useState(false);
  const [selectedAccountForTransfer, setSelectedAccountForTransfer] =
    useState<OwnKeyAccount | null>(null);
  const [showTransferFlow, setShowTransferFlow] = useState(false);

  useEffect(() => {
    if (!isInitialized) {
      initialize();
    }
  }, [isInitialized, initialize]);

  // Mirror the persisted device name into the editable field whenever the
  // signer config changes, by adjusting state during render off the tracked
  // previous config — the React-canonical replacement for the old
  // mirror-in-effect. Fires on the same [signerConfig] change the effect keyed
  // on (identity), without the extra post-paint render pass. The field stays
  // user-editable (onChangeText) between config changes.
  const [prevSignerConfig, setPrevSignerConfig] = useState(signerConfig);
  if (signerConfig !== prevSignerConfig) {
    setPrevSignerConfig(signerConfig);
    if (signerConfig?.deviceName) {
      setDeviceName(signerConfig.deviceName);
    }
  }

  const handleModeSwitch = async (newMode: AppMode) => {
    if (newMode === appMode) return;

    if (newMode === 'signer' && !signerConfig) {
      // First time switching to signer mode - show setup modal
      const openSetup = () => {
        setSetupDeviceName('');
        setShowSetupModal(true);
      };
      if (hasPostQuantumAccount) {
        showAlert('Post-Quantum Account', SIGNER_MODE_POST_QUANTUM_NOTICE, [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Continue', onPress: openSetup },
        ]);
      } else {
        openSetup();
      }
      return;
    }

    // Show restart confirmation dialog
    showAlert(
      'Restart Required',
      newMode === 'signer'
        ? 'Switching to Signer Mode will restart the app. Network services will be disabled for enhanced security.' +
            (hasPostQuantumAccount
              ? `\n\n${SIGNER_MODE_POST_QUANTUM_NOTICE}`
              : '')
        : 'Switching to Wallet Mode will restart the app. Network services will be enabled for full functionality.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Restart',
          onPress: async () => {
            setIsModeSwitching(true);
            try {
              await setAppMode(newMode);
              if (__DEV__) {
                showAlert(
                  'Development Mode',
                  'Please manually restart the app for changes to take effect.'
                );
                setIsModeSwitching(false);
              } else {
                await Updates.reloadAsync();
              }
            } catch {
              showAlert('Error', 'Failed to switch mode. Please try again.');
              setIsModeSwitching(false);
            }
          },
        },
      ]
    );
  };

  const handleSetupSignerMode = async () => {
    if (!setupDeviceName.trim()) {
      showAlert('Error', 'Please enter a device name');
      return;
    }

    setIsModeSwitching(true);
    try {
      await initializeSignerConfig(setupDeviceName.trim());
      await setAppMode('signer');
      setShowSetupModal(false);
      // Restart the app to disable network services
      if (__DEV__) {
        showAlert(
          'Signer Mode Activated',
          'Please manually restart the app to complete setup. Network services will be disabled for enhanced security.'
        );
        setIsModeSwitching(false);
      } else {
        await Updates.reloadAsync();
      }
    } catch {
      showAlert('Error', 'Failed to set up signer mode. Please try again.');
      setIsModeSwitching(false);
    }
  };

  const handleUpdateDeviceName = async () => {
    if (!deviceName.trim()) {
      showAlert('Error', 'Please enter a device name');
      return;
    }

    try {
      await updateSignerDeviceName(deviceName.trim());
      setIsEditingName(false);
      showAlert('Success', 'Device name updated');
    } catch {
      showAlert('Error', 'Failed to update device name');
    }
  };

  if (!isInitialized) {
    return (
      <NFTBackground>
        <SafeAreaView
          style={[styles.container, tabBar.aboveBar]}
          edges={tabBar.safeEdges}
        >
          <GlassSurface level={2} style={styles.loadingContainer}>
            <ActivityIndicator size="large" color={theme.colors.primary} />
            <Text style={styles.loadingText}>Loading...</Text>
          </GlassSurface>
        </SafeAreaView>
      </NFTBackground>
    );
  }

  return (
    <NFTBackground>
      <TabBarForm edges={tabBar.safeEdges}>
        {/* Header */}
        <SignerHeaderFrame scrollY={scrollY}>
          <TouchableOpacity
            style={styles.backButton}
            onPress={() => navigation.goBack()}
            accessibilityRole="button"
            accessibilityLabel="Go back"
          >
            <Ionicons name="arrow-back" size={24} color={theme.colors.text} />
          </TouchableOpacity>
          <Text style={styles.title}>Air-gapped Signing</Text>
          <View style={styles.placeholder} />
        </SignerHeaderFrame>

        <Animated.ScrollView
          onScroll={onScroll}
          scrollEventThrottle={16}
          style={styles.content}
          contentContainerStyle={tabBar.content(styles.scrollContent)}
        >
          {/* Info Card */}
          <GlassSurface level={2} style={styles.infoCard}>
            <Ionicons
              name="shield-checkmark-outline"
              size={24}
              color={theme.colors.primary}
              style={styles.infoIcon}
            />
            <View style={styles.infoContent}>
              <Text style={styles.infoTitle}>Air-Gapped Security</Text>
              <Text style={styles.infoDescription}>
                Use two devices for enhanced security. Keep your signing device
                offline (airplane mode) and use QR codes to sign transactions.
              </Text>
            </View>
          </GlassSurface>

          {/* Mode Selection */}
          <GlassSurface level={2} style={styles.section}>
            <Text style={styles.sectionTitle}>Current Mode</Text>

            <TouchableOpacity
              style={[
                styles.modeOption,
                { borderTopWidth: 0 },
                appMode === 'wallet' && styles.modeOptionSelected,
              ]}
              onPress={() => handleModeSwitch('wallet')}
              disabled={isModeSwitching}
            >
              <View
                style={[
                  styles.modeIconContainer,
                  appMode === 'wallet' && {
                    backgroundColor: theme.colors.surfaceElevated,
                  },
                ]}
              >
                <Ionicons
                  name="wallet-outline"
                  size={28}
                  color={
                    appMode === 'wallet'
                      ? theme.colors.primary
                      : theme.colors.textSecondary
                  }
                />
              </View>
              <View style={styles.modeContent}>
                <Text
                  style={[
                    styles.modeTitle,
                    appMode === 'wallet' && styles.modeTitleSelected,
                  ]}
                >
                  Wallet Mode
                </Text>
                <Text style={styles.modeDescription}>
                  Full wallet functionality. Use air-gapped signer accounts for
                  enhanced security.
                </Text>
              </View>
              {appMode === 'wallet' && (
                <Ionicons
                  name="checkmark-circle"
                  size={24}
                  color={theme.colors.primary}
                />
              )}
            </TouchableOpacity>

            <TouchableOpacity
              style={[
                styles.modeOption,
                appMode === 'signer' && styles.modeOptionSelected,
              ]}
              onPress={() => handleModeSwitch('signer')}
              disabled={isModeSwitching}
            >
              <View
                style={[
                  styles.modeIconContainer,
                  appMode === 'signer' && {
                    backgroundColor: theme.colors.surfaceElevated,
                  },
                ]}
              >
                <Ionicons
                  name="key-outline"
                  size={28}
                  color={
                    appMode === 'signer'
                      ? theme.colors.primary
                      : theme.colors.textSecondary
                  }
                />
              </View>
              <View style={styles.modeContent}>
                <Text
                  style={[
                    styles.modeTitle,
                    appMode === 'signer' && styles.modeTitleSelected,
                  ]}
                >
                  Signer Mode
                </Text>
                <Text style={styles.modeDescription}>
                  Air-gapped signing only. Keep this device offline and sign via
                  QR codes.
                </Text>
              </View>
              {appMode === 'signer' && (
                <Ionicons
                  name="checkmark-circle"
                  size={24}
                  color={theme.colors.primary}
                />
              )}
            </TouchableOpacity>
          </GlassSurface>

          {/* Signer Device Configuration (only in signer mode or if configured) */}
          {(appMode === 'signer' || signerConfig) && signerConfig && (
            <GlassSurface level={2} style={styles.section}>
              <Text style={styles.sectionTitle}>Signer Device</Text>

              {isEditingName ? (
                <View style={styles.editNameContainer}>
                  <TextInput
                    style={styles.nameInput}
                    value={deviceName}
                    onChangeText={setDeviceName}
                    placeholder="Enter device name"
                    placeholderTextColor={theme.colors.placeholder}
                    autoFocus
                  />
                  <View style={styles.editNameButtons}>
                    <TouchableOpacity
                      style={styles.cancelButton}
                      onPress={() => {
                        setDeviceName(signerConfig?.deviceName || '');
                        setIsEditingName(false);
                      }}
                    >
                      <Text style={styles.cancelButtonText}>Cancel</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={styles.saveButton}
                      onPress={handleUpdateDeviceName}
                    >
                      <Text style={styles.saveButtonText}>Save</Text>
                    </TouchableOpacity>
                  </View>
                </View>
              ) : (
                <View style={styles.deviceInfoCard}>
                  <View style={styles.deviceInfoRow}>
                    <Text style={styles.deviceLabel}>Device Name</Text>
                    <TouchableOpacity
                      style={styles.editButton}
                      onPress={() => setIsEditingName(true)}
                    >
                      <Text style={styles.deviceValue}>
                        {signerConfig.deviceName}
                      </Text>
                      <Ionicons
                        name="pencil-outline"
                        size={16}
                        color={theme.colors.primary}
                      />
                    </TouchableOpacity>
                  </View>
                  <View style={styles.deviceInfoRow}>
                    <Text style={styles.deviceLabel}>Device ID</Text>
                    <Text style={styles.deviceId}>{signerConfig.deviceId}</Text>
                  </View>
                </View>
              )}
            </GlassSurface>
          )}

          {/* Quick Actions */}
          <GlassSurface level={2} style={styles.section}>
            <Text style={styles.sectionTitle}>Actions</Text>

            {appMode === 'signer' && (
              <>
                <TouchableOpacity
                  style={[styles.actionItem, { borderTopWidth: 0 }]}
                  onPress={() => navigation.navigate('SignRequestScanner')}
                >
                  <View style={styles.actionIcon}>
                    <Ionicons
                      name="scan-outline"
                      size={24}
                      color={theme.colors.primary}
                    />
                  </View>
                  <View style={styles.actionContent}>
                    <Text style={styles.actionTitle}>Scan Signing Request</Text>
                    <Text style={styles.actionDescription}>
                      Scan a transaction QR code from your wallet device to sign
                    </Text>
                  </View>
                  <Ionicons
                    name="chevron-forward"
                    size={20}
                    color={theme.colors.textSecondary}
                  />
                </TouchableOpacity>

                <TouchableOpacity
                  style={styles.actionItem}
                  onPress={() => navigation.navigate('ExportAccounts')}
                >
                  <View style={styles.actionIcon}>
                    <Ionicons
                      name="qr-code-outline"
                      size={24}
                      color={theme.colors.primary}
                    />
                  </View>
                  <View style={styles.actionContent}>
                    <Text style={styles.actionTitle}>Export Accounts</Text>
                    <Text style={styles.actionDescription}>
                      Generate QR code to pair accounts with wallet device
                    </Text>
                  </View>
                  <Ionicons
                    name="chevron-forward"
                    size={20}
                    color={theme.colors.textSecondary}
                  />
                </TouchableOpacity>
              </>
            )}

            {appMode === 'wallet' && (
              <>
                <TouchableOpacity
                  style={[styles.actionItem, { borderTopWidth: 0 }]}
                  onPress={() => navigation.navigate('ImportRemoteSigner')}
                >
                  <View style={styles.actionIcon}>
                    <Ionicons
                      name="scan-outline"
                      size={24}
                      color={theme.colors.primary}
                    />
                  </View>
                  <View style={styles.actionContent}>
                    <Text style={styles.actionTitle}>Import from Signer</Text>
                    <Text style={styles.actionDescription}>
                      Scan QR code from signer device to import accounts
                    </Text>
                  </View>
                  <Ionicons
                    name="chevron-forward"
                    size={20}
                    color={theme.colors.textSecondary}
                  />
                </TouchableOpacity>

                <TouchableOpacity
                  style={[
                    styles.actionItem,
                    transferableAccounts.length === 0 && { opacity: 0.5 },
                  ]}
                  onPress={() => {
                    if (transferableAccounts.length === 0) {
                      showAlert(
                        'No Accounts Available',
                        'You need at least one account whose key is on this device to transfer to an airgap device.'
                      );
                      return;
                    }
                    if (transferableAccounts.length === 1) {
                      // Only one account, select it directly
                      setSelectedAccountForTransfer(transferableAccounts[0]);
                      setShowTransferFlow(true);
                    } else {
                      // Multiple accounts, show selector
                      setShowAccountSelector(true);
                    }
                  }}
                  disabled={transferableAccounts.length === 0}
                >
                  <View style={styles.actionIcon}>
                    <Ionicons
                      name="arrow-forward-circle-outline"
                      size={24}
                      color={theme.colors.primary}
                    />
                  </View>
                  <View style={styles.actionContent}>
                    <Text style={styles.actionTitle}>
                      Transfer to Airgap Device
                    </Text>
                    <Text style={styles.actionDescription}>
                      Move an existing account to your signer device
                    </Text>
                  </View>
                  <Ionicons
                    name="chevron-forward"
                    size={20}
                    color={theme.colors.textSecondary}
                  />
                </TouchableOpacity>

                {pairedSigners.length > 0 && (
                  <View style={styles.pairedSignersSection}>
                    <Text style={styles.subsectionTitle}>
                      Paired Signer Devices ({pairedSigners.length})
                    </Text>
                    {pairedSigners.map((signer, index) => (
                      <View
                        key={signer.deviceId}
                        style={[
                          styles.pairedSignerItem,
                          index === 0 && { borderTopWidth: 0 },
                        ]}
                      >
                        <Ionicons
                          name="phone-portrait-outline"
                          size={20}
                          color={theme.colors.textSecondary}
                        />
                        <View style={styles.pairedSignerInfo}>
                          <Text style={styles.pairedSignerName}>
                            {signer.deviceName || 'Unknown Device'}
                          </Text>
                          <Text style={styles.pairedSignerAccounts}>
                            {signer.addresses.length} account
                            {signer.addresses.length !== 1 ? 's' : ''}
                          </Text>
                        </View>
                      </View>
                    ))}
                  </View>
                )}
              </>
            )}
          </GlassSurface>
        </Animated.ScrollView>

        {/* Setup Signer Mode Modal */}
        <NativeModal
          visible={showSetupModal && !covered}
          transparent
          animationType="fade"
          onRequestClose={() => setShowSetupModal(false)}
        >
          <KeyboardAvoidingView
            behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
            style={styles.modalOverlay}
          >
            <ChromeGlass
              level={3}
              solidWithoutBlur
              style={styles.modalContainer}
            >
              <View style={styles.modalHeader}>
                <Ionicons
                  name="key-outline"
                  size={32}
                  color={theme.colors.primary}
                />
                <Text style={styles.modalTitle}>Set Up Signer Mode</Text>
                <Text style={styles.modalDescription}>
                  Enter a name for this signer device. This name will be shown
                  when pairing with other devices.
                </Text>
              </View>

              <TextInput
                style={styles.modalInput}
                value={setupDeviceName}
                onChangeText={setSetupDeviceName}
                placeholder="e.g., My Secure Phone"
                placeholderTextColor={theme.colors.placeholder}
                autoFocus
                returnKeyType="done"
                onSubmitEditing={handleSetupSignerMode}
              />

              <View style={styles.modalButtons}>
                <TouchableOpacity
                  style={styles.modalCancelButton}
                  onPress={() => setShowSetupModal(false)}
                  disabled={isModeSwitching}
                >
                  <Text style={styles.modalCancelButtonText}>Cancel</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  accessibilityRole="button"
                  accessibilityLabel="Set Up"
                  accessibilityState={{ busy: isModeSwitching }}
                  style={[
                    styles.modalConfirmButton,
                    (!setupDeviceName.trim() || isModeSwitching) &&
                      styles.modalConfirmButtonDisabled,
                  ]}
                  onPress={handleSetupSignerMode}
                  disabled={!setupDeviceName.trim() || isModeSwitching}
                >
                  {isModeSwitching ? (
                    <ActivityIndicator
                      size="small"
                      color={theme.colors.buttonText}
                    />
                  ) : (
                    <Text style={styles.modalConfirmButtonText}>Set Up</Text>
                  )}
                </TouchableOpacity>
              </View>
            </ChromeGlass>
          </KeyboardAvoidingView>
        </NativeModal>

        {/* Account Selector for Transfer */}
        <AccountListModal
          isVisible={showAccountSelector}
          onClose={() => setShowAccountSelector(false)}
          onAddAccount={() => {}}
          onAccountSelect={(accountId: string) => {
            const account = transferableAccounts.find(
              (acc) => acc.id === accountId
            );
            if (account) {
              setSelectedAccountForTransfer(account);
              setShowAccountSelector(false);
              setShowTransferFlow(true);
            }
          }}
          onlyAccountIds={transferableIds}
        />

        {/* Transfer to Airgap Flow */}
        {showTransferFlow && selectedAccountForTransfer && (
          <TransferToAirgapFlow
            account={selectedAccountForTransfer}
            onSuccess={() => {
              setShowTransferFlow(false);
              setSelectedAccountForTransfer(null);
              // Refresh wallet to reflect the change
              refresh();
              showAlert(
                'Transfer Complete',
                'The account has been transferred to your airgap device and will now sign transactions via QR codes.'
              );
            }}
            onCancel={() => {
              setShowTransferFlow(false);
              setSelectedAccountForTransfer(null);
            }}
          />
        )}
      </TabBarForm>
    </NFTBackground>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: {
      flex: 1,
    },
    loadingContainer: {
      justifyContent: 'center',
      alignItems: 'center',
      borderRadius: theme.borderRadius.xl,
      marginVertical: 'auto',
      marginHorizontal: 16,
      padding: 24,
    },
    loadingText: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
      marginTop: theme.spacing.md,
    },
    backButton: {
      minHeight: 44,
      minWidth: 44,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: theme.borderRadius.pill,
      backgroundColor: theme.glassLevels[1].fill,
      borderWidth: 1,
      borderColor: theme.glassLevels[2].border,
    },
    title: {
      fontSize: 18,
      fontWeight: '600',
      color: theme.colors.text,
      flexShrink: 1,
      textAlign: 'center',
    },
    placeholder: {
      width: 44,
    },
    content: {
      flex: 1,
    },
    scrollContent: {
      padding: 16,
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
    section: {
      marginBottom: 16,
      borderRadius: theme.borderRadius.xl,
    },
    sectionTitle: {
      fontSize: 18,
      fontWeight: '600',
      color: theme.colors.text,
      padding: 16,
    },
    modeOption: {
      flexDirection: 'row',
      alignItems: 'center',
      borderTopColor: theme.colors.border,
      borderTopWidth: StyleSheet.hairlineWidth,
      paddingHorizontal: 16,
      paddingVertical: theme.spacing.md,
    },
    modeOptionSelected: {
      backgroundColor: theme.colors.primaryLight,
    },
    modeIconContainer: {
      width: 48,
      height: 48,
      borderRadius: theme.borderRadius.md,
      backgroundColor: theme.colors.primaryLight,
      justifyContent: 'center',
      alignItems: 'center',
      marginRight: theme.spacing.md,
    },
    modeContent: {
      flex: 1,
    },
    modeTitle: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      color: theme.colors.text,
      marginBottom: 2,
    },
    modeTitleSelected: {
      color: theme.colors.primaryDark,
    },
    modeDescription: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
      lineHeight: theme.typography.body.lineHeight,
    },
    deviceInfoCard: {
      padding: theme.spacing.md,
      paddingTop: 10,
    },
    deviceInfoRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      paddingVertical: theme.spacing.sm,
      flexWrap: 'wrap',
      columnGap: 12,
    },
    deviceLabel: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
    },
    deviceValue: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.text,
      fontWeight: '500',
      marginRight: theme.spacing.xs,
      flexShrink: 1,
    },
    deviceId: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
      fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
      flexShrink: 1,
    },
    editButton: {
      flexDirection: 'row',
      alignItems: 'center',
      flexShrink: 1,
      minWidth: 44,
      minHeight: 44,
      justifyContent: 'center',
    },
    editNameContainer: {
      padding: theme.spacing.md,
      paddingTop: 10,
    },
    nameInput: {
      backgroundColor: theme.colors.inputBackground,
      borderWidth: 1,
      borderColor: theme.colors.inputBorder,
      borderRadius: theme.borderRadius.md,
      paddingHorizontal: theme.spacing.md,
      paddingVertical: theme.spacing.sm,
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.text,
      marginBottom: theme.spacing.md,
      minHeight: 48,
    },
    editNameButtons: {
      flexDirection: 'row',
      justifyContent: 'flex-end',
      gap: theme.spacing.sm,
    },
    cancelButton: {
      paddingHorizontal: theme.spacing.md,
      paddingVertical: theme.spacing.sm,
      minWidth: 44,
      minHeight: 44,
      justifyContent: 'center',
    },
    cancelButtonText: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
    },
    saveButton: {
      backgroundColor: theme.colors.primary,
      paddingHorizontal: theme.spacing.md,
      paddingVertical: theme.spacing.sm,
      borderRadius: theme.borderRadius.md,
      minWidth: 44,
      minHeight: 44,
      justifyContent: 'center',
    },
    saveButtonText: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      color: theme.colors.buttonText,
    },
    actionItem: {
      flexDirection: 'row',
      alignItems: 'center',
      borderTopColor: theme.colors.border,
      borderTopWidth: StyleSheet.hairlineWidth,
      paddingHorizontal: 16,
      paddingVertical: theme.spacing.md,
    },
    actionIcon: {
      width: 44,
      height: 44,
      borderRadius: theme.borderRadius.md,
      backgroundColor: theme.colors.primaryLight,
      justifyContent: 'center',
      alignItems: 'center',
      marginRight: theme.spacing.md,
    },
    actionContent: {
      flex: 1,
    },
    actionTitle: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      color: theme.colors.text,
      marginBottom: 2,
    },
    actionDescription: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
      lineHeight: theme.typography.body.lineHeight,
    },
    pairedSignersSection: {
      marginTop: theme.spacing.md,
    },
    subsectionTitle: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '500',
      color: theme.colors.textSecondary,
      marginBottom: theme.spacing.sm,
      paddingHorizontal: 16,
    },
    pairedSignerItem: {
      flexDirection: 'row',
      alignItems: 'center',
      borderTopColor: theme.colors.border,
      borderTopWidth: StyleSheet.hairlineWidth,
      paddingHorizontal: 16,
      paddingVertical: theme.spacing.md,
    },
    pairedSignerInfo: {
      flex: 1,
      marginLeft: theme.spacing.sm,
    },
    pairedSignerName: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.text,
    },
    pairedSignerAccounts: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
    },
    // Modal styles
    modalOverlay: {
      flex: 1,
      backgroundColor: theme.colors.overlay,
      justifyContent: 'center',
      alignItems: 'center',
      padding: theme.spacing.lg,
    },
    modalContainer: {
      backgroundColor: theme.colors.modalBackground,
      borderRadius: theme.borderRadius.xl,
      padding: 24,
      width: '100%',
      maxWidth: 400,
      borderWidth: 1,
      borderColor: theme.glassLevels[3].border,
      overflow: 'hidden',
    },
    modalHeader: {
      alignItems: 'center',
      marginBottom: theme.spacing.lg,
    },
    modalTitle: {
      fontSize: 20,
      fontWeight: '600',
      color: theme.colors.text,
      marginTop: theme.spacing.md,
      marginBottom: theme.spacing.sm,
    },
    modalDescription: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
      textAlign: 'center',
      lineHeight: theme.typography.body.lineHeight,
    },
    modalInput: {
      backgroundColor: theme.colors.inputBackground,
      borderWidth: 1,
      borderColor: theme.colors.inputBorder,
      borderRadius: theme.borderRadius.md,
      paddingHorizontal: theme.spacing.md,
      paddingVertical: theme.spacing.md,
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.text,
      marginBottom: theme.spacing.lg,
    },
    modalButtons: {
      flexDirection: 'row',
      gap: theme.spacing.sm,
    },
    modalCancelButton: {
      flex: 1,
      paddingVertical: theme.spacing.md,
      borderRadius: theme.borderRadius.lg,
      alignItems: 'center',
      backgroundColor: theme.colors.surface,
      borderWidth: 1,
      borderColor: theme.colors.border,
    },
    modalCancelButtonText: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '500',
      color: theme.colors.text,
    },
    modalConfirmButton: {
      flex: 1,
      paddingVertical: theme.spacing.md,
      borderRadius: theme.borderRadius.lg,
      alignItems: 'center',
      backgroundColor: theme.colors.primary,
      minHeight: 48,
      borderWidth: 1,
      borderColor: theme.colors.glassBorder,
    },
    modalConfirmButtonDisabled: {
      opacity: 0.5,
    },
    modalConfirmButtonText: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      color: theme.colors.buttonText,
    },
  });
