import { useTabBarLayout } from '@/components/navigation/TabBarInsets';
/**
 * ImportFromOnlineWalletScreen
 *
 * Screen for the airgap device to import an account from an online wallet.
 * This is the receiving end of the "Transfer to Airgap" flow.
 *
 * Flow:
 * 1. Show disclaimer about keeping device offline
 * 2. Scan ARC-300 QR code containing private key
 * 3. Import account as STANDARD, unless a record here already holds its key
 * 4. Read the key back from storage and sign a verification transaction with it
 * 5. Display signed response QR for online wallet to scan
 */

import { NFTBackground } from '@/components/common/NFTBackground';
import { NoticeSurface } from '@/components/common/NoticeSurface';
import { GlassSurface } from '@/components/common/GlassSurface';
import Animated from 'react-native-reanimated';
import { useHeaderFrost } from '@/hooks/useHeaderFrost';
import { SignerHeaderFrame } from '@/components/remoteSigner/SignerHeaderFrame';
import React, { useState, useCallback, useEffect } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ActivityIndicator,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useNavigation } from '@react-navigation/native';
import { Ionicons } from '@/components/common/Ionicons';
import algosdk from 'algosdk';
import { Buffer } from 'buffer';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { useSecureScreen } from '@/hooks/useSecureScreen';
import { useTheme } from '@/contexts/ThemeContext';
import { Theme } from '@/constants/themes';
import { AnimatedQRScanner } from '@/components/remoteSigner/AnimatedQRScanner';
import { AnimatedQRCode } from '@/components/remoteSigner/AnimatedQRCode';
import {
  parseArc0300AccountImportUri,
  normalizeBase64ToHex,
} from '@/utils/arc0300';
import { MultiAccountWalletService } from '@/services/wallet';
import { AccountSecureStorage } from '@/services/secure';
import { ORPHAN_PIN_UNVERIFIABLE_MESSAGE } from '@/services/secure/orphanPin';
import { RemoteSignerService } from '@/services/remoteSigner';
import { getNetworkConfig } from '@/services/network/config';
import { useCurrentNetwork } from '@/store/networkStore';
import { useWalletStore } from '@/store/walletStore';
import { keyBelongsToAddress } from '@/utils/keyIdentity';
import {
  AccountDeletionPreconditionError,
  AccountMetadata,
  AccountType,
} from '@/types/wallet';

// QR scan colors stay fixed in both themes.
const QR_COLORS = { background: 'white' } as const;

// TASK-522: this screen stores a private key, so it needs a PIN first. It
// cannot set one itself: carrying the key through PIN setup would lose the
// verification QR step.
const SET_PIN_FIRST_MESSAGE =
  'Set a PIN first. Add or import an account on this device to set one.';

// Each refusal says where the key still is: the online wallet keeps its copy
// until it has scanned a confirmation from this screen.
const KEY_INCOMPLETE_MESSAGE =
  "The key in this code isn't complete, so nothing was changed. The key is still on your online wallet.";
const COULD_NOT_CHECK_MESSAGE =
  "This device couldn't check its accounts, so nothing was changed. The key is still on your online wallet. Please try again.";
const CANT_TAKE_KEY_MESSAGE =
  "This device already has this account in a way that can't take the key, so nothing was changed. The key is still on your online wallet.";
const NOT_HERE_YET_MESSAGE =
  "This account isn't on this device yet. The key is still on your online wallet. Please scan the code again.";
const NOT_READ_BACK_MESSAGE =
  "This device couldn't read the key back, so the transfer isn't confirmed. The key is still on your online wallet. Please scan the code again.";

type ImportState =
  | 'disclaimer'
  | 'scanning'
  | 'importing'
  | 'signing'
  | 'displaying_confirmation'
  | 'complete'
  | 'error';

/**
 * Non-secret projection of the imported account, used purely for display.
 * Deliberately excludes the 25-word `mnemonic` (and any other secret material)
 * carried by StandardAccountMetadata so no secret is ever held in React state,
 * dev tools, or a memory snapshot.
 */
type ImportedAccountSummary = {
  label?: string;
  address: string;
};

/** Whether the key stored under `id`, read now and uncached, is `address`'s. */
async function slotHoldsKey(id: string, address: string): Promise<boolean> {
  const slot = await AccountSecureStorage.inspectSecretSlot(
    id,
    address,
    'ed25519'
  );
  return slot.state === 'key-matches';
}

/**
 * What the records at `address` allow: `holder` already has the key, or every
 * one is in `replaceable`, a keyless record this import may replace. Neither
 * means the import must refuse. A failed read throws; it is never "no record".
 */
async function inspectRecordsAt(address: string): Promise<{
  holder?: AccountMetadata;
  replaceable?: AccountMetadata[];
}> {
  const wallet = await MultiAccountWalletService.readWalletStrict();
  const records = (wallet?.accounts ?? []).filter(
    (acc) => acc.address.toLowerCase() === address.toLowerCase()
  );
  for (const record of records) {
    if (
      (record.type === AccountType.STANDARD ||
        record.type === AccountType.REKEYED) &&
      (await slotHoldsKey(record.id, address))
    ) {
      return { holder: record };
    }
  }
  for (const record of records) {
    if (
      (record.type !== AccountType.WATCH &&
        record.type !== AccountType.REMOTE_SIGNER) ||
      (await AccountSecureStorage.probeSecretPresenceStrict(record.id))
    ) {
      return {};
    }
  }
  return { replaceable: records };
}

/**
 * Makes sure a record on this device holds the scanned key, and returns it.
 * The caller has checked that the key belongs to `address`. Everything that
 * can refuse runs before a record is deleted.
 */
async function storeScannedKey(
  privateKeyHex: string,
  address: string,
  name: string | undefined
): Promise<ImportedAccountSummary & { id: string; isNew: boolean }> {
  let found: Awaited<ReturnType<typeof inspectRecordsAt>>;
  try {
    found = await inspectRecordsAt(address);
  } catch {
    throw new Error(COULD_NOT_CHECK_MESSAGE);
  }
  const { holder, replaceable } = found;
  if (holder) {
    return { id: holder.id, label: holder.label, address, isNew: false };
  }
  if (!replaceable) throw new Error(CANT_TAKE_KEY_MESSAGE);

  // TASK-522: checked again right before the key is stored.
  if (!(await AccountSecureStorage.hasPin())) {
    throw new Error(SET_PIN_FIRST_MESSAGE);
  }

  let deleted = false;
  for (const { id, address: recordAddress, type } of replaceable) {
    try {
      await MultiAccountWalletService.deleteAccount(id, {
        address: recordAddress,
        type,
        keyless: true,
      });
      deleted = true;
    } catch (err) {
      if (deleted) throw new Error(NOT_HERE_YET_MESSAGE);
      throw new Error(
        err instanceof AccountDeletionPreconditionError
          ? CANT_TAKE_KEY_MESSAGE
          : COULD_NOT_CHECK_MESSAGE
      );
    }
  }

  let account: AccountMetadata;
  try {
    account = await MultiAccountWalletService.importStandardAccount({
      type: AccountType.STANDARD,
      privateKey: privateKeyHex,
      label: replaceable.find((record) => record.label)?.label || name,
    });
  } catch (err) {
    throw deleted ? new Error(NOT_HERE_YET_MESSAGE) : err;
  }

  // The signer's own list shows hidden accounts, so the setting is kept.
  if (deleted && replaceable.every((record) => record.isHidden)) {
    try {
      await MultiAccountWalletService.updateAccountMetadata({
        id: account.id,
        isHidden: true,
      });
    } catch {
      // Display only: the key is stored, so the import goes on.
    }
  }
  return { id: account.id, label: account.label, address, isNew: true };
}

/**
 * The account's key as this device stored it, for signing the confirmation.
 * The slot check comes first because getPrivateKey may answer from its cache.
 * The caller zeroes the key.
 */
async function readStoredKey(id: string, address: string): Promise<Uint8Array> {
  let key: Uint8Array | null = null;
  try {
    if (await slotHoldsKey(id, address)) {
      key = await AccountSecureStorage.getPrivateKey(id);
      if (keyBelongsToAddress(key, address)) return key;
    }
  } catch {
    // Refused below, like a key that is missing or another account's.
  }
  key?.fill(0);
  throw new Error(NOT_READ_BACK_MESSAGE);
}

export default function ImportFromOnlineWalletScreen() {
  const tabBar = useTabBarLayout();
  const navigation = useNavigation<any>();
  const { theme } = useTheme();
  const styles = useThemedStyles(createStyles);
  const { scrollY, onScroll } = useHeaderFrost();

  // Block OS screenshots / screen recordings: this airgap screen scans a QR
  // containing a PRIVATE KEY and then displays a signed-confirmation QR. No-op
  // on web/extension.
  useSecureScreen();
  const networkId = useCurrentNetwork();
  const refresh = useWalletStore((state) => state.refresh);

  const [state, setState] = useState<ImportState>('disclaimer');
  const [error, setError] = useState<string | null>(null);
  const [importedAccount, setImportedAccount] =
    useState<ImportedAccountSummary | null>(null);
  const [confirmationQrData, setConfirmationQrData] = useState<string | null>(
    null
  );
  const [doneCountdown, setDoneCountdown] = useState(5);

  // Countdown timer for the Done button
  useEffect(() => {
    if (state === 'displaying_confirmation' && doneCountdown > 0) {
      const timer = setTimeout(() => {
        setDoneCountdown((prev) => prev - 1);
      }, 1000);
      return () => clearTimeout(timer);
    }
  }, [state, doneCountdown]);

  // Reset countdown when entering displaying_confirmation state
  useEffect(() => {
    if (state === 'displaying_confirmation') {
      setDoneCountdown(5);
    }
  }, [state]);

  const handleAcceptDisclaimer = useCallback(async () => {
    // TASK-522: no scan, and so no key, on a wallet with no PIN.
    let pinSet: boolean;
    try {
      pinSet = await AccountSecureStorage.hasPin();
    } catch {
      setError(ORPHAN_PIN_UNVERIFIABLE_MESSAGE);
      setState('error');
      return;
    }
    if (!pinSet) {
      setError(SET_PIN_FIRST_MESSAGE);
      setState('error');
      return;
    }
    setState('scanning');
  }, []);

  const handleScannedData = useCallback(
    async (data: string) => {
      setState('importing');

      // Hoisted so the finally block can zero both copies of the raw secret key
      // (the scanned one, and the one read back from storage) on EVERY path
      // (success, error, and early throw/abort), not just success.
      let privateKeyBytes: Uint8Array | null = null;
      let storedKey: Uint8Array | null = null;

      try {
        // Parse the ARC-300 URI
        const parsed = parseArc0300AccountImportUri(data);

        if (!parsed) {
          throw new Error(
            'Invalid QR code format. Expected an ARC-300 account import URI.'
          );
        }

        if (parsed.kind !== 'standard') {
          throw new Error('This QR code does not contain a private key.');
        }

        if (
          parsed.entries.length === 0 ||
          !parsed.entries[0].privateKeyBase64
        ) {
          throw new Error('No private key found in QR code.');
        }

        const entry = parsed.entries[0];

        // Validate private key exists
        if (!entry.privateKeyBase64) {
          throw new Error('No private key found in QR code.');
        }

        // Normalize the scanned key to a full 64-byte Ed25519 secret key using
        // the SAME expansion the import branch uses (normalizeBase64ToHex):
        // 64-byte secret keys pass through as-is, 32-byte seeds are expanded to
        // the full secret key, and any other length throws a clear error BEFORE
        // we slice(32)/encodeAddress.
        const privateKeyHex = normalizeBase64ToHex(entry.privateKeyBase64);
        const decodedKey = Buffer.from(privateKeyHex, 'hex');
        privateKeyBytes = new Uint8Array(decodedKey);
        decodedKey.fill(0);

        // Derive the address from the private key (bytes 32..64 are the pubkey)
        const publicKeyBytes = privateKeyBytes.slice(32);
        const address = algosdk.encodeAddress(publicKeyBytes);

        // Both halves of the key must be this address's before anything here
        // is changed for it.
        if (!keyBelongsToAddress(privateKeyBytes, address)) {
          throw new Error(KEY_INCOMPLETE_MESSAGE);
        }

        const account = await storeScannedKey(
          privateKeyHex,
          address,
          entry.name || undefined
        );

        // Refresh wallet state to show the new account
        if (account.isNew) await refresh();

        // Only a key this device can read back may be confirmed, so the
        // confirmation is signed with that key and never the scanned bytes.
        storedKey = await readStoredKey(account.id, address);

        // Store ONLY a non-secret projection (label + address). The full
        // StandardAccountMetadata carries the 25-word mnemonic, which must
        // never linger in component state / React devtools / memory snapshots.
        setImportedAccount({ label: account.label, address: account.address });
        setState('signing');

        // Build a verification transaction using the ACTIVE network's genesis
        // so the airgap device signs a payload for the correct chain (a stale
        // hardcoded genesis was a wrong-chain bug). firstValid/lastValid stay
        // 1/1000 below so this self-payment is already-expired and cannot be
        // broadcast.
        const netConfig = getNetworkConfig(networkId);
        const genesisHashBytes = new Uint8Array(
          Buffer.from(netConfig.genesisHash, 'base64')
        );
        const genesisId = netConfig.genesisId;

        // Create a minimal verification transaction (zero-amount self-payment)
        const suggestedParams: algosdk.SuggestedParams = {
          fee: 1000,
          minFee: 1000,
          flatFee: true,
          firstValid: 1,
          lastValid: 1000,
          genesisHash: genesisHashBytes,
          genesisID: genesisId,
        };

        const verificationTxn =
          algosdk.makePaymentTxnWithSuggestedParamsFromObject({
            sender: address,
            receiver: address,
            amount: 0,
            suggestedParams,
            note: new Uint8Array(
              Buffer.from('Airgap signer verification - DO NOT SUBMIT')
            ),
          });

        const signedTxn = verificationTxn.signTxn(storedKey);

        // Create remote signer response
        const requestId = `verify-${Date.now()}`;
        const response = RemoteSignerService.createSuccessResponse(requestId, [
          signedTxn,
        ]);

        // Encode for QR display
        const payload = RemoteSignerService.encodePayload(response);
        setConfirmationQrData(payload);
        setState('displaying_confirmation');
      } catch (err) {
        const message =
          err instanceof Error ? err.message : 'Failed to import account';
        setError(message);
        setState('error');
        // The replaced record is gone: don't leave it in the wallet store.
        if (message === NOT_HERE_YET_MESSAGE) refresh().catch(() => {});
      } finally {
        // Zero both key copies on EVERY path (success, error, early throw) so
        // neither lingers in memory after this handler returns.
        privateKeyBytes?.fill(0);
        storedKey?.fill(0);
      }
    },
    // refresh is a stable walletStore action (same instance handleComplete already
    // depends on); include it so this handler always calls the live refresh.
    [networkId, refresh]
  );

  const handleScanError = useCallback((errorMessage: string) => {
    setError(errorMessage);
    setState('error');
  }, []);

  const handleRetry = useCallback(() => {
    setError(null);
    setImportedAccount(null);
    setConfirmationQrData(null);
    setState('disclaimer');
  }, []);

  const handleComplete = useCallback(async () => {
    setState('complete');
    // Refresh wallet to show the new account
    await refresh();
    // Navigate back after a short delay
    setTimeout(() => {
      navigation.goBack();
    }, 1500);
  }, [navigation, refresh]);

  const handleGoBack = useCallback(() => {
    navigation.goBack();
  }, [navigation]);

  const renderContent = () => {
    switch (state) {
      case 'disclaimer':
        return (
          <Animated.ScrollView
            onScroll={onScroll}
            scrollEventThrottle={16}
            contentContainerStyle={tabBar.content(styles.scrollContent)}
          >
            <GlassSurface level={2} style={styles.disclaimerContent}>
              <View style={styles.iconContainer}>
                <Ionicons
                  name="airplane"
                  size={48}
                  color={theme.colors.warning}
                />
              </View>

              <Text style={styles.title}>Import from Online Wallet</Text>

              <NoticeSurface tone="warning" style={styles.warningBox}>
                <Ionicons
                  name="shield-checkmark"
                  size={24}
                  color={theme.colors.warning}
                />
                <Text style={styles.warningText}>
                  For maximum security, ensure this device is in airplane mode
                  with Wi-Fi and Bluetooth disabled before proceeding.
                </Text>
              </NoticeSurface>

              <View style={styles.infoSection}>
                <Text style={styles.infoTitle}>What will happen:</Text>
                <View style={styles.infoPoints}>
                  <View style={styles.infoPoint}>
                    <Ionicons
                      name="scan-outline"
                      size={20}
                      color={theme.colors.textSecondary}
                    />
                    <Text style={styles.infoPointText}>
                      Scan the QR code from your online wallet
                    </Text>
                  </View>
                  <View style={styles.infoPoint}>
                    <Ionicons
                      name="key-outline"
                      size={20}
                      color={theme.colors.textSecondary}
                    />
                    <Text style={styles.infoPointText}>
                      Import the account with full signing capability
                    </Text>
                  </View>
                  <View style={styles.infoPoint}>
                    <Ionicons
                      name="qr-code-outline"
                      size={20}
                      color={theme.colors.textSecondary}
                    />
                    <Text style={styles.infoPointText}>
                      Display a confirmation QR for the online wallet
                    </Text>
                  </View>
                </View>
              </View>

              <TouchableOpacity
                style={styles.primaryButton}
                onPress={handleAcceptDisclaimer}
              >
                <Ionicons
                  name="scan"
                  size={20}
                  color={theme.colors.buttonText}
                />
                <Text style={styles.primaryButtonText}>Start Scanning</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.cancelButton}
                onPress={handleGoBack}
              >
                <Text style={styles.cancelButtonText}>Cancel</Text>
              </TouchableOpacity>
            </GlassSurface>
          </Animated.ScrollView>
        );

      case 'scanning':
        return (
          <View style={styles.scannerContainer}>
            <AnimatedQRScanner
              onScan={handleScannedData}
              onError={handleScanError}
              instructionsText="Scan the private key QR code from your online wallet"
              showProgress
            />
            <TouchableOpacity
              style={styles.backButton}
              onPress={() => setState('disclaimer')}
            >
              <Ionicons name="arrow-back" size={20} color={theme.colors.text} />
              <Text style={styles.backButtonText}>Back</Text>
            </TouchableOpacity>
          </View>
        );

      case 'importing':
        return (
          <GlassSurface level={2} style={styles.centeredContent}>
            <ActivityIndicator size="large" color={theme.colors.primary} />
            <Text style={styles.statusText}>Importing account...</Text>
          </GlassSurface>
        );

      case 'signing':
        return (
          <GlassSurface level={2} style={styles.centeredContent}>
            <ActivityIndicator size="large" color={theme.colors.primary} />
            <Text style={styles.statusText}>
              Signing verification transaction...
            </Text>
          </GlassSurface>
        );

      case 'displaying_confirmation':
        return (
          <Animated.ScrollView
            onScroll={onScroll}
            scrollEventThrottle={16}
            contentContainerStyle={tabBar.content(styles.confirmationContent)}
          >
            <NoticeSurface tone="success" style={styles.successBanner}>
              <Ionicons
                name="checkmark-circle"
                size={24}
                color={theme.colors.success}
              />
              <Text style={styles.successBannerText}>
                Account imported successfully!
              </Text>
            </NoticeSurface>

            {importedAccount && (
              <GlassSurface level={2} style={styles.accountCard}>
                <Text style={styles.accountLabel}>Imported Account</Text>
                <Text style={styles.accountName}>
                  {importedAccount.label || 'Unnamed Account'}
                </Text>
                <Text style={styles.accountAddress}>
                  {importedAccount.address.slice(0, 8)}...
                  {importedAccount.address.slice(-8)}
                </Text>
              </GlassSurface>
            )}

            <View style={styles.instructionContainer}>
              <Text style={styles.instructionText}>
                Show this QR code to your online wallet to complete the
                transfer:
              </Text>
            </View>

            {confirmationQrData && (
              <View style={styles.qrWrapper}>
                <AnimatedQRCode
                  data={confirmationQrData}
                  size={200}
                  showFrameCounter
                  showControls
                />
              </View>
            )}

            <NoticeSurface tone="warning" style={styles.warningBanner}>
              <Ionicons name="warning" size={20} color={theme.colors.warning} />
              <Text style={styles.warningBannerText}>
                Do not tap Done until you have scanned this QR code with your
                online wallet
              </Text>
            </NoticeSurface>

            <TouchableOpacity
              style={[
                styles.primaryButton,
                doneCountdown > 0 && styles.primaryButtonDisabled,
              ]}
              onPress={handleComplete}
              disabled={doneCountdown > 0}
            >
              <Ionicons
                name="checkmark"
                size={20}
                color={
                  doneCountdown > 0
                    ? theme.colors.textMuted
                    : theme.colors.buttonText
                }
              />
              <Text
                style={[
                  styles.primaryButtonText,
                  doneCountdown > 0 && { color: theme.colors.textMuted },
                ]}
              >
                {doneCountdown > 0 ? `Done (${doneCountdown}s)` : 'Done'}
              </Text>
            </TouchableOpacity>
          </Animated.ScrollView>
        );

      case 'complete':
        return (
          <GlassSurface level={2} style={styles.centeredContent}>
            <View style={styles.successIcon}>
              <Ionicons
                name="checkmark-circle"
                size={64}
                color={theme.colors.success}
              />
            </View>
            <Text style={styles.successTitle}>Import Complete</Text>
            <Text style={styles.successSubtitle}>
              This account is now available for signing.
            </Text>
          </GlassSurface>
        );

      case 'error':
        return (
          <GlassSurface level={2} style={styles.centeredContent}>
            <View style={styles.errorIcon}>
              <Ionicons
                name="close-circle"
                size={64}
                color={theme.colors.error}
              />
            </View>
            <Text style={styles.errorTitle}>Import Failed</Text>
            <Text style={styles.errorMessage}>
              {error || 'An unknown error occurred'}
            </Text>

            <View style={styles.errorActions}>
              <TouchableOpacity
                style={styles.retryButton}
                onPress={handleRetry}
              >
                <Ionicons
                  name="refresh"
                  size={20}
                  color={theme.colors.buttonText}
                />
                <Text style={styles.retryButtonText}>Try Again</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.cancelButton}
                onPress={handleGoBack}
              >
                <Text style={styles.cancelButtonText}>Cancel</Text>
              </TouchableOpacity>
            </View>
          </GlassSurface>
        );

      default:
        return null;
    }
  };

  return (
    <NFTBackground>
      <SafeAreaView
        style={[
          styles.container,
          state !== 'disclaimer' &&
            state !== 'displaying_confirmation' &&
            tabBar.aboveBar,
        ]}
        edges={tabBar.safeEdges}
      >
        {/* Header */}
        <SignerHeaderFrame scrollY={scrollY}>
          <TouchableOpacity
            style={styles.headerBackButton}
            onPress={handleGoBack}
            disabled={['importing', 'signing'].includes(state)}
            accessibilityRole="button"
            accessibilityLabel="Go back"
          >
            <Ionicons
              name="arrow-back"
              size={24}
              color={
                ['importing', 'signing'].includes(state)
                  ? theme.colors.textMuted
                  : theme.colors.text
              }
            />
          </TouchableOpacity>
          <Text style={styles.headerTitle}>Import from Wallet</Text>
          <View style={styles.headerSpacer} />
        </SignerHeaderFrame>

        {/* Content */}
        <View style={styles.content}>{renderContent()}</View>
      </SafeAreaView>
    </NFTBackground>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: {
      flex: 1,
    },
    headerBackButton: {
      minHeight: 44,
      minWidth: 44,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: theme.borderRadius.pill,
      backgroundColor: theme.glassLevels[1].fill,
      borderWidth: 1,
      borderColor: theme.glassLevels[2].border,
    },
    headerTitle: {
      flex: 1,
      textAlign: 'center',
      fontSize: 17,
      fontWeight: '600',
      color: theme.colors.text,
    },
    headerSpacer: {
      width: 44,
    },
    content: {
      flex: 1,
    },
    scrollContent: {
      padding: 16,
    },
    centeredContent: {
      justifyContent: 'center',
      alignItems: 'center',
      padding: 24,
      gap: 16,
      borderRadius: theme.borderRadius.xl,
      marginVertical: 'auto',
      marginHorizontal: 16,
    },
    statusText: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.text,
      textAlign: 'center',
    },

    // Disclaimer styles
    disclaimerContent: {
      alignItems: 'center',
      gap: 20,
      borderRadius: theme.borderRadius.xl,
      padding: 16,
    },
    iconContainer: {
      width: 96,
      height: 96,
      borderRadius: 48,
      backgroundColor: `${theme.colors.warning}20`,
      justifyContent: 'center',
      alignItems: 'center',
    },
    title: {
      fontSize: 24,
      fontWeight: '700',
      color: theme.colors.text,
      textAlign: 'center',
    },
    warningBox: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      padding: 16,
      borderRadius: theme.borderRadius.lg,
      gap: 12,
    },
    warningText: {
      flex: 1,
      fontSize: theme.typography.body.fontSize,
      lineHeight: theme.typography.body.lineHeight,
      color: theme.colors.warning,
      fontWeight: '500',
    },
    infoSection: {
      alignSelf: 'stretch',
      gap: 12,
    },
    infoTitle: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      color: theme.colors.text,
    },
    infoPoints: {
      gap: 12,
    },
    infoPoint: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      borderTopColor: theme.colors.border,
      borderTopWidth: StyleSheet.hairlineWidth,
      paddingTop: 10,
    },
    infoPointText: {
      flex: 1,
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
      lineHeight: theme.typography.body.lineHeight,
    },

    // Scanner styles
    scannerContainer: {
      flex: 1,
    },
    backButton: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      padding: 12,
      margin: 16,
      borderRadius: theme.borderRadius.md,
      backgroundColor: theme.glassLevels[2].fill,
      gap: 8,
      minHeight: 44,
    },
    backButtonText: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '500',
      color: theme.colors.text,
    },

    // Confirmation styles
    confirmationContent: {
      alignItems: 'center',
      padding: 16,
      gap: 16,
    },
    successBanner: {
      flexDirection: 'row',
      alignItems: 'center',
      padding: 12,
      borderRadius: theme.borderRadius.md,
      gap: 8,
      alignSelf: 'stretch',
    },
    successBannerText: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      color: theme.colors.success,
      flexShrink: 1,
    },
    accountCard: {
      padding: 16,
      borderRadius: theme.borderRadius.xl,
      alignItems: 'center',
      alignSelf: 'stretch',
    },
    accountLabel: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '500',
      color: theme.colors.textSecondary,
      marginBottom: 4,
    },
    accountName: {
      fontSize: 18,
      fontWeight: '600',
      color: theme.colors.text,
      marginBottom: 4,
    },
    accountAddress: {
      fontSize: theme.typography.body.fontSize,
      fontFamily: 'monospace',
      color: theme.colors.textSecondary,
    },
    instructionContainer: {
      backgroundColor: theme.glassLevels[2].fill,
      padding: 12,
      borderRadius: theme.borderRadius.lg,
      overflow: 'hidden',
    },
    instructionText: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
      textAlign: 'center',
    },
    qrWrapper: {
      padding: 16,
      backgroundColor: QR_COLORS.background,
      borderRadius: theme.borderRadius.xl,
    },

    // Button styles
    primaryButton: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: 16,
      paddingHorizontal: 24,
      borderRadius: theme.borderRadius.lg,
      backgroundColor: theme.colors.primary,
      gap: 8,
      alignSelf: 'stretch',
      minHeight: 48,
      borderWidth: 1,
      borderColor: theme.colors.glassBorder,
    },
    primaryButtonText: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      color: theme.colors.buttonText,
      flexShrink: 1,
    },
    primaryButtonDisabled: {
      backgroundColor: theme.colors.surfaceElevated,
    },
    warningBanner: {
      flexDirection: 'row',
      alignItems: 'center',
      padding: 12,
      borderRadius: theme.borderRadius.md,
      gap: 8,
      alignSelf: 'stretch',
    },
    warningBannerText: {
      flex: 1,
      fontSize: theme.typography.body.fontSize,
      fontWeight: '500',
      color: theme.colors.warning,
    },
    cancelButton: {
      paddingVertical: 14,
      paddingHorizontal: 32,
      borderRadius: theme.borderRadius.lg,
      borderWidth: 1,
      borderColor: theme.colors.border,
      alignSelf: 'stretch',
      alignItems: 'center',
    },
    cancelButtonText: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '500',
      color: theme.colors.textSecondary,
    },

    // Success styles
    successIcon: {
      padding: 16,
      borderRadius: 50,
      backgroundColor: `${theme.colors.success}15`,
    },
    successTitle: {
      fontSize: 22,
      fontWeight: '700',
      color: theme.colors.success,
    },
    successSubtitle: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
      textAlign: 'center',
    },

    // Error styles
    errorIcon: {
      padding: 16,
      borderRadius: 50,
      backgroundColor: `${theme.colors.error}15`,
    },
    errorTitle: {
      fontSize: 22,
      fontWeight: '700',
      color: theme.colors.error,
    },
    errorMessage: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
      textAlign: 'center',
      paddingHorizontal: 20,
    },
    errorActions: {
      gap: 12,
      marginTop: 16,
      alignSelf: 'stretch',
    },
    retryButton: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: 14,
      paddingHorizontal: 32,
      borderRadius: theme.borderRadius.lg,
      backgroundColor: theme.colors.primary,
      gap: 8,
      minHeight: 48,
      borderWidth: 1,
      borderColor: theme.colors.glassBorder,
    },
    retryButtonText: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      color: theme.colors.buttonText,
      flexShrink: 1,
    },
  });
