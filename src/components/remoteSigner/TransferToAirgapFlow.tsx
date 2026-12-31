/**
 * TransferToAirgapFlow Component
 *
 * Multi-step flow for transferring an account whose own key this device holds
 * (canTransferOwnKey) to an airgap signer device.
 * The flow:
 * 1. Show disclaimer (recommending new keys on airgap device)
 * 2. Authenticate with PIN/biometric
 * 3. Display ARC-300 QR code with private key
 * 4. Scan verification response from airgap device
 * 5. Verify signature locally
 * 6. Have the airgap device sign a normal request built here, and check that
 *    its answer is for that request
 * 7. Confirm deletion (explicit user action)
 * 8. Convert account to REMOTE_SIGNER type
 */

import { NoticeSurface } from '@/components/common/NoticeSurface';
import { GlassSurface } from '@/components/common/GlassSurface';
import { useCoverPaused } from '@/hooks/useCoverPaused';
import { useFullWidthBar } from '@/hooks/useContentWidth';
import React, { useState, useCallback, useEffect, useRef } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ActivityIndicator,
  ScrollView,
  AppState,
} from 'react-native';
import { NativeModal } from '@/components/common/NativeModal';
import { ColumnSafeArea } from '@/components/common/ContentColumn';
import { Ionicons } from '@/components/common/Ionicons';
import { useTheme } from '@/contexts/ThemeContext';
import { RemoteSignerAccountMetadata } from '@/types/wallet';
import { OwnKeyAccount } from '@/services/wallet/ownKeyCustody';
import { assertNoKeyCopy } from '@/services/wallet/accountCopies';
import { keyBelongsToAddress } from '@/utils/keyIdentity';
import { RemoteSignerService } from '@/services/remoteSigner';
import { RemoteSignerResponse } from '@/types/remoteSigner';
import { MultiAccountWalletService } from '@/services/wallet';
import { SecureKeyManager } from '@/services/secure/keyManager';
import { withFreshAuth } from '@/services/secure/freshAuth';
import UnifiedAuthModal from '@/components/UnifiedAuthModal';
import { AnimatedQRCode } from '@/components/remoteSigner/AnimatedQRCode';
import { AnimatedQRScanner } from '@/components/remoteSigner/AnimatedQRScanner';
import {
  AirgapSigningProofView,
  useAirgapSigningProof,
} from '@/components/remoteSigner/AirgapSigningProof';
import { verifyAirgapTransferConfirmation } from '@/utils/signatureVerification';
import { generateArc0300AccountExportUri } from '@/utils/arc0300';
import { findNetworkConfig, getNetworkConfig } from '@/services/network/config';
import { useCurrentNetwork } from '@/store/networkStore';
import { useSecureScreen } from '@/hooks/useSecureScreen';
import { useFreshAuthPrompt } from '@/hooks/useFreshAuthPrompt';

// QR scan colors stay fixed in both themes.
const QR_COLORS = { background: 'white' } as const;

const CUSTOM_NETWORK_MESSAGE =
  "Airgap signing isn't available on custom networks. Switch to another network, then try again. Your key stays on this device.";
const NOT_PROVEN_MESSAGE =
  "Your airgap device hasn't signed the test request yet, so your key stays on this device.";

const PROOF_INTRO =
  "One more check: let's make sure your airgap device can sign for this account. Nothing is sent.";
const PROOF_STEPS = [
  'On your airgap device, tap Done',
  'Tap Scan Signing Request and scan this code within 5 minutes',
  'Review the request and sign it',
  'Tap "Scan Signed Response" below',
];
const PROOF_NOTE =
  "If your airgap device says Missing Keys, it didn't save the key. That's OK: your key is still on this device. Start over, or close this screen to cancel.";

type TransferState =
  | 'disclaimer'
  | 'generating'
  | 'displaying_qr'
  | 'scanning_response'
  | 'verifying'
  | 'checking_signer'
  | 'confirm_deletion'
  | 'converting'
  | 'success'
  | 'error';

interface TransferToAirgapFlowProps {
  /** The account to transfer: one whose own key this device holds */
  account: OwnKeyAccount;
  /** Called when transfer succeeds */
  onSuccess: (newAccount: RemoteSignerAccountMetadata) => void;
  /** Called when user cancels the flow */
  onCancel: () => void;
}

export function TransferToAirgapFlow({
  account,
  onSuccess,
  onCancel,
}: TransferToAirgapFlowProps) {
  const { theme } = useTheme();
  const fullWidthBar = useFullWidthBar(styles.header.paddingHorizontal);
  const covered = useCoverPaused();
  const networkId = useCurrentNetwork();

  // Block OS screenshots / screen recordings: this flow displays an ARC-0300 QR
  // code that encodes the account's PRIVATE KEY. No-op on web/extension.
  useSecureScreen();

  // The key export's prompt draws inside this flow's Modal: iOS would drop the
  // app-wide host's Modal while this one is presented.
  const prompt = useFreshAuthPrompt();

  const [state, setState] = useState<TransferState>('disclaimer');
  const [error, setError] = useState<string | null>(null);
  const [privateKeyQrData, setPrivateKeyQrData] = useState<string | null>(null);
  // Set only when the airgap device has answered this run's signing request.
  // Without it the key is never removed.
  const [verifiedSignerDeviceId, setVerifiedSignerDeviceId] = useState<
    string | null
  >(null);
  // The airgap confirmation carries no device name today; the setter is unused,
  // so keep only the (undefined) value passed to convertStandardToRemoteSigner.
  const [verifiedSignerDeviceName] = useState<string | undefined>(undefined);

  // Cancels a pending fresh-auth prompt/read when the flow goes away or the app
  // goes to the background.
  const exportAbortRef = useRef<AbortController | null>(null);

  // The airgap device answered this run's signing request
  const handleSignerProven = useCallback(() => {
    // The response carries no device info, so use a generated device ID.
    setVerifiedSignerDeviceId(`airgap-${Date.now()}`);
    setState((current) =>
      current === 'checking_signer' ? 'confirm_deletion' : current
    );
  }, []);

  // Held outside the Modal, which unmounts what is in it on a cover. Leaving
  // the step drops the request.
  const proof = useAirgapSigningProof({
    address: account.address,
    networkId,
    onProven: handleSignerProven,
    enabled: state === 'checking_signer',
  });
  const { pause: pauseProof } = proof;

  // The key-bearing URI and the signer's proof belong to one run: a new run
  // needs a new prompt, a new export and a new proof.
  const dropSecrets = useCallback(() => {
    exportAbortRef.current?.abort();
    setPrivateKeyQrData(null);
    setVerifiedSignerDeviceId(null);
    setError(null);
  }, []);

  const startOver = useCallback(() => {
    dropSecrets();
    setState('disclaimer');
  }, [dropSecrets]);

  // The background and a lock return to the start, except while the airgap
  // device signs: that takes longer than this device stays awake, no key is on
  // screen, and its answer is only good for the same request.
  const interrupt = useCallback(() => {
    dropSecrets();
    pauseProof();
    setState((current) =>
      current === 'checking_signer' ? current : 'disclaimer'
    );
  }, [dropSecrets, pauseProof]);

  useEffect(() => {
    if (covered) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- The external lock must discard the key-bearing QR and require fresh authentication, matching the background handler.
      interrupt();
    }
  }, [covered, interrupt]);

  // Handle disclaimer acceptance
  const handleAcceptDisclaimer = useCallback(async () => {
    setVerifiedSignerDeviceId(null);
    // The signer can't prove itself on a custom network (createSigningRequest
    // refuses one), so say so before the key is read or shown.
    if (findNetworkConfig(networkId)?.kind === 'custom') {
      setError(CUSTOM_NETWORK_MESSAGE);
      setState('error');
      return;
    }
    setState('generating');
    exportAbortRef.current?.abort();
    const abort = new AbortController();
    exportAbortRef.current = abort;

    // The conversion removes only this entry's key, so another copy would stay
    // on this device. Asked before the prompt, and outside the try below: its
    // catch rewrites some messages.
    try {
      await assertNoKeyCopy(account);
    } catch (err) {
      if (abort.signal.aborted) return;
      setError(
        err instanceof Error ? err.message : 'Failed to prepare transfer'
      );
      setState('error');
      return;
    }
    if (abort.signal.aborted) return;

    // Hoisted so the finally block can zero the raw secret key on EVERY path
    // (success, error, early throw), not just success.
    let privateKey: Uint8Array | null = null;

    try {
      // Retrieve the private key (will prompt for biometric/PIN authentication internally)
      privateKey = await withFreshAuth(
        'export_private_key',
        (cap) => SecureKeyManager.revealPrivateKey(account.id, cap),
        { signal: abort.signal }
      );

      // Backgrounded or closed while authenticating: show nothing. The finally
      // block zeroes the key that was read.
      if (abort.signal.aborted) return;

      if (!privateKey) {
        throw new Error('Could not retrieve private key for this account');
      }
      // TASK-425 U2: export only the account's OWN key, never one for
      // another address.
      if (!keyBelongsToAddress(privateKey, account.address)) {
        throw new Error('The stored key does not belong to this account');
      }

      // Generate ARC-300 URI. The returned string embeds the key and is an
      // immutable JS string (cannot be zeroed); its lifetime is minimized by
      // clearing privateKeyQrData the moment the QR leaves screen (below).
      const arc300Uri = generateArc0300AccountExportUri({
        privateKeyBytes: privateKey,
        name: account.label,
      });

      // For now we'll just use the raw URI - if it needs animation, AnimatedQRCode handles it
      setPrivateKeyQrData(arc300Uri);
      setState('displaying_qr');
    } catch (err) {
      // Closed or backgrounded mid-prompt: the flow was already reset.
      if (abort.signal.aborted) return;
      // A cancelled prompt shows nothing: back to the disclaimer, no error.
      if ((err as { code?: string } | null)?.code === 'cancelled') {
        setState('disclaimer');
        return;
      }
      const message =
        err instanceof Error ? err.message : 'Failed to prepare transfer';
      // Check for authentication errors
      if (
        message.includes('Authentication') ||
        message.includes('cancelled') ||
        message.includes('PIN')
      ) {
        setError(
          'Authentication required to access private key. Please try again.'
        );
      } else {
        setError(message);
      }
      setState('error');
    } finally {
      // Zero the raw secret key on EVERY path so the mutable Uint8Array never
      // lingers in memory after this handler returns.
      privateKey?.fill(0);
    }
  }, [account, networkId]);

  // Handle scanning the verification response
  const handleScanResponse = useCallback(() => {
    setState('scanning_response');
  }, []);

  // Handle the scanned response from airgap device
  const handleScannedData = useCallback(
    async (data: string) => {
      setState('verifying');

      try {
        // Parse the response
        const response = RemoteSignerService.decodePayload(data);

        // Check if it's a valid response
        if (!RemoteSignerService.isResponse(response)) {
          throw new Error('Scanned data is not a valid signing response');
        }

        const signerResponse = response as RemoteSignerResponse;

        // Check if the signing was rejected
        if (!signerResponse.ok) {
          throw new Error(
            signerResponse.err?.m || 'Signing was rejected on the airgap device'
          );
        }

        // Extract the signed transaction
        const signedTxns =
          RemoteSignerService.extractSignedTransactions(signerResponse);
        if (signedTxns.length === 0) {
          throw new Error('No signed transactions in response');
        }

        // Verify exactly one transaction
        if (signedTxns.length !== 1) {
          throw new Error(
            `Expected 1 signed transaction, got ${signedTxns.length}`
          );
        }

        // Verify the confirmation locally. The local key is offered for removal
        // only after the signing proof that follows.
        // verifyAirgapTransferConfirmation layers wallet-side checks (bounded
        // blob, amount === 0, genesis === active network) on top of the
        // sig/self-payment/no-rekey/no-msig core. NOTE: it is NOT a
        // freshness/replay guard (see the helper's docblock); the signing
        // proof answers a request built in this run, so it is one.
        const signedTxnBase64 = Buffer.from(signedTxns[0]).toString('base64');
        const netConfig = getNetworkConfig(networkId);
        const verificationResult = verifyAirgapTransferConfirmation(
          signedTxnBase64,
          {
            expectedSignerAddress: account.address,
            expectedGenesisHashBase64: netConfig.genesisHash,
          }
        );

        if (!verificationResult.valid) {
          throw new Error(
            verificationResult.error || 'Signature verification failed'
          );
        }

        // The private-key QR has served its purpose; drop the key-bearing URI
        // from React state NOW rather than holding it through the steps after.
        setPrivateKeyQrData(null);

        setState('checking_signer');
      } catch (err) {
        const message =
          err instanceof Error ? err.message : 'Failed to verify signature';
        setError(message);
        setState('error');
      }
    },
    [account.address, networkId]
  );

  // Handle user confirming deletion
  const handleConfirmDeletion = useCallback(async () => {
    if (!verifiedSignerDeviceId) {
      setError(NOT_PROVEN_MESSAGE);
      setState('error');
      return;
    }

    setState('converting');

    try {
      // Convert the account
      const newAccount =
        await MultiAccountWalletService.convertStandardToRemoteSigner(
          account.id,
          verifiedSignerDeviceId,
          verifiedSignerDeviceName
        );

      setState('success');

      // Small delay to show success state
      setTimeout(() => {
        onSuccess(newAccount);
      }, 1500);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Failed to convert account';
      setError(message);
      setState('error');
    }
  }, [account.id, verifiedSignerDeviceId, verifiedSignerDeviceName, onSuccess]);

  // Handle scan error
  const handleScanError = useCallback((errorMessage: string) => {
    setError(errorMessage);
    setState('error');
  }, []);

  // A run is for one account on one network. On unmount this also drops the
  // key-bearing URI, so it is never retained past the lifetime of this flow
  // (e.g. if the modal is dismissed while the QR is on screen).
  useEffect(
    () => startOver,
    [account.id, account.address, networkId, startOver]
  );

  // Going to the background drops the key-bearing QR: coming back shows no key
  // and a new export needs a new prompt.
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (next) => {
      if (next === 'background') interrupt();
    });
    return () => subscription?.remove?.();
  }, [interrupt]);

  // Handle back to QR
  const handleBackToQR = useCallback(() => {
    setState('displaying_qr');
    setError(null);
  }, []);

  const renderContent = () => {
    switch (state) {
      case 'disclaimer':
        return (
          <ScrollView contentContainerStyle={styles.scrollContent}>
            <View style={styles.disclaimerContent}>
              <View
                style={[
                  styles.warningIcon,
                  { backgroundColor: `${theme.colors.warning}20` },
                ]}
              >
                <Ionicons
                  name="warning"
                  size={48}
                  color={theme.colors.warning}
                />
              </View>

              <Text
                style={[styles.disclaimerTitle, { color: theme.colors.text }]}
              >
                Transfer Account to Airgap Device
              </Text>

              <NoticeSurface tone="warning" style={styles.warningBox}>
                <Ionicons
                  name="shield-checkmark"
                  size={24}
                  color={theme.colors.warning}
                />
                <Text
                  style={[styles.warningText, { color: theme.colors.warning }]}
                >
                  For maximum security, we recommend creating a new account on
                  your airgap device while it&apos;s in airplane mode. This
                  feature is provided for convenience only.
                </Text>
              </NoticeSurface>

              <GlassSurface level={2} style={styles.disclaimerPoints}>
                <View style={styles.disclaimerPoint}>
                  <Ionicons
                    name="key-outline"
                    size={20}
                    color={theme.colors.textSecondary}
                  />
                  <Text
                    style={[
                      styles.pointText,
                      { color: theme.colors.textSecondary },
                    ]}
                  >
                    Your private key will be displayed as a QR code
                  </Text>
                </View>
                <View style={styles.disclaimerPoint}>
                  <Ionicons
                    name="phone-portrait-outline"
                    size={20}
                    color={theme.colors.textSecondary}
                  />
                  <Text
                    style={[
                      styles.pointText,
                      { color: theme.colors.textSecondary },
                    ]}
                  >
                    Scan the QR code with your airgap signer device
                  </Text>
                </View>
                <View style={styles.disclaimerPoint}>
                  <Ionicons
                    name="checkmark-circle-outline"
                    size={20}
                    color={theme.colors.textSecondary}
                  />
                  <Text
                    style={[
                      styles.pointText,
                      { color: theme.colors.textSecondary },
                    ]}
                  >
                    Verify the transfer with a signed confirmation
                  </Text>
                </View>
                <View style={styles.disclaimerPoint}>
                  <Ionicons
                    name="trash-outline"
                    size={20}
                    color={theme.colors.textSecondary}
                  />
                  <Text
                    style={[
                      styles.pointText,
                      { color: theme.colors.textSecondary },
                    ]}
                  >
                    The private key will be removed from this device
                  </Text>
                </View>
              </GlassSurface>

              <View
                style={[
                  styles.accountCard,
                  {
                    backgroundColor: theme.glassLevels[2].fill,
                    borderColor: theme.glassLevels[2].border,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.accountLabel,
                    { color: theme.colors.textSecondary },
                  ]}
                >
                  Account to Transfer
                </Text>
                <Text
                  style={[styles.accountName, { color: theme.colors.text }]}
                >
                  {account.label || 'Unnamed Account'}
                </Text>
                <Text
                  style={[
                    styles.accountAddress,
                    { color: theme.colors.textSecondary },
                  ]}
                >
                  {account.address.slice(0, 8)}...{account.address.slice(-8)}
                </Text>
              </View>

              <TouchableOpacity
                style={[
                  styles.primaryButton,
                  { backgroundColor: theme.colors.warning },
                ]}
                onPress={handleAcceptDisclaimer}
              >
                <Text
                  style={[
                    styles.primaryButtonText,
                    { color: theme.colors.onWarning },
                  ]}
                >
                  I Understand, Continue
                </Text>
              </TouchableOpacity>
            </View>
          </ScrollView>
        );

      case 'generating':
        return (
          <View style={styles.centeredContent}>
            <ActivityIndicator size="large" color={theme.colors.primary} />
            <Text style={[styles.statusText, { color: theme.colors.text }]}>
              Preparing transfer...
            </Text>
          </View>
        );

      case 'displaying_qr':
        return (
          <ScrollView contentContainerStyle={styles.qrContent}>
            <View
              style={[
                styles.warningBanner,
                {
                  borderWidth: 2,
                  borderColor: theme.colors.error,
                  backgroundColor: `${theme.colors.error}15`,
                },
              ]}
            >
              <Ionicons name="eye-off" size={20} color={theme.colors.error} />
              <Text
                style={[
                  styles.warningBannerText,
                  { color: theme.colors.error },
                ]}
              >
                This QR code contains your private key. Keep it private!
              </Text>
            </View>

            {privateKeyQrData && (
              <View style={styles.qrWrapper}>
                <AnimatedQRCode
                  data={privateKeyQrData}
                  size={220}
                  showFrameCounter
                  showControls
                />
              </View>
            )}

            <GlassSurface level={2} style={styles.instructions}>
              <Text
                style={[styles.instructionStep, { color: theme.colors.text }]}
              >
                1. Open the Voi app on your airgap device
              </Text>
              <Text
                style={[styles.instructionStep, { color: theme.colors.text }]}
              >
                2. Tap &quot;Import from Wallet&quot;
              </Text>
              <Text
                style={[styles.instructionStep, { color: theme.colors.text }]}
              >
                3. Scan this QR code
              </Text>
              <Text
                style={[styles.instructionStep, { color: theme.colors.text }]}
              >
                4. When ready, tap the button below to scan the confirmation
              </Text>
            </GlassSurface>

            <TouchableOpacity
              style={[
                styles.primaryButton,
                { backgroundColor: theme.colors.primary },
              ]}
              onPress={handleScanResponse}
            >
              <Ionicons
                name="scan-outline"
                size={20}
                color={theme.colors.buttonText}
              />
              <Text
                style={[
                  styles.primaryButtonText,
                  { color: theme.colors.buttonText },
                ]}
              >
                Scan Confirmation QR
              </Text>
            </TouchableOpacity>
          </ScrollView>
        );

      case 'scanning_response':
        return (
          <View style={styles.scannerContainer}>
            <AnimatedQRScanner
              onScan={handleScannedData}
              onError={handleScanError}
              instructionsText="Scan the confirmation QR from your airgap device"
              compact
            />
            <TouchableOpacity
              style={[
                styles.backButton,
                { backgroundColor: theme.colors.card },
              ]}
              onPress={handleBackToQR}
            >
              <Ionicons name="arrow-back" size={20} color={theme.colors.text} />
              <Text
                style={[styles.backButtonText, { color: theme.colors.text }]}
              >
                Back to QR Code
              </Text>
            </TouchableOpacity>
          </View>
        );

      case 'verifying':
        return (
          <View style={styles.centeredContent}>
            <ActivityIndicator size="large" color={theme.colors.primary} />
            <Text style={[styles.statusText, { color: theme.colors.text }]}>
              Verifying signature...
            </Text>
          </View>
        );

      case 'checking_signer':
        return (
          <View style={styles.signerCheck}>
            <AirgapSigningProofView
              proof={proof}
              intro={PROOF_INTRO}
              steps={PROOF_STEPS}
              note={PROOF_NOTE}
              onStartOver={startOver}
              onGiveUp={onCancel}
            />
          </View>
        );

      case 'confirm_deletion':
        return (
          <ScrollView contentContainerStyle={styles.confirmContent}>
            <View
              style={[
                styles.successIcon,
                { backgroundColor: `${theme.colors.success}15` },
              ]}
            >
              <Ionicons
                name="checkmark-circle"
                size={64}
                color={theme.colors.success}
              />
            </View>

            <Text style={[styles.confirmTitle, { color: theme.colors.text }]}>
              Verification Successful
            </Text>

            <Text
              style={[
                styles.confirmSubtitle,
                { color: theme.colors.textSecondary },
              ]}
            >
              Your airgap device has received the account and can sign
              transactions.
            </Text>

            <NoticeSurface tone="danger" style={styles.dangerBox}>
              <Ionicons name="warning" size={24} color={theme.colors.error} />
              <Text style={[styles.dangerText, { color: theme.colors.error }]}>
                Proceeding will permanently remove the private key from this
                device. This cannot be undone.
              </Text>
            </NoticeSurface>

            <TouchableOpacity
              style={[
                styles.dangerButton,
                { backgroundColor: theme.colors.error },
              ]}
              onPress={handleConfirmDeletion}
            >
              <Ionicons
                name="trash-outline"
                size={20}
                color={theme.colors.onError}
              />
              <Text
                style={[
                  styles.primaryButtonText,
                  { color: theme.colors.onError },
                ]}
              >
                Remove Key and Complete Transfer
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[
                styles.cancelButton,
                { borderColor: theme.colors.border },
              ]}
              onPress={onCancel}
            >
              <Text
                style={[
                  styles.cancelButtonText,
                  { color: theme.colors.textSecondary },
                ]}
              >
                Cancel
              </Text>
            </TouchableOpacity>
          </ScrollView>
        );

      case 'converting':
        return (
          <View style={styles.centeredContent}>
            <ActivityIndicator size="large" color={theme.colors.primary} />
            <Text style={[styles.statusText, { color: theme.colors.text }]}>
              Converting account...
            </Text>
          </View>
        );

      case 'success':
        return (
          <View style={styles.centeredContent}>
            <View
              style={[
                styles.successIcon,
                { backgroundColor: `${theme.colors.success}15` },
              ]}
            >
              <Ionicons
                name="checkmark-circle"
                size={64}
                color={theme.colors.success}
              />
            </View>
            <Text
              style={[styles.successTitle, { color: theme.colors.success }]}
            >
              Transfer Complete
            </Text>
            <Text
              style={[
                styles.successSubtitle,
                { color: theme.colors.textSecondary },
              ]}
            >
              This account now signs transactions via your airgap device.
            </Text>
          </View>
        );

      case 'error':
        return (
          <View style={styles.centeredContent}>
            <View
              style={[
                styles.errorIcon,
                { backgroundColor: `${theme.colors.error}15` },
              ]}
            >
              <Ionicons
                name="close-circle"
                size={64}
                color={theme.colors.error}
              />
            </View>
            <Text style={[styles.errorTitle, { color: theme.colors.error }]}>
              Transfer Failed
            </Text>
            <Text
              style={[
                styles.errorMessage,
                { color: theme.colors.textSecondary },
              ]}
            >
              {error || 'An unknown error occurred'}
            </Text>

            <View style={styles.errorActions}>
              <TouchableOpacity
                style={[
                  styles.retryButton,
                  { backgroundColor: theme.colors.primary },
                ]}
                onPress={startOver}
              >
                <Ionicons
                  name="refresh"
                  size={20}
                  color={theme.colors.buttonText}
                />
                <Text
                  style={[
                    styles.retryButtonText,
                    { color: theme.colors.buttonText },
                  ]}
                >
                  Try Again
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[
                  styles.cancelButton,
                  { borderColor: theme.colors.border },
                ]}
                onPress={onCancel}
              >
                <Text
                  style={[
                    styles.cancelButtonText,
                    { color: theme.colors.textSecondary },
                  ]}
                >
                  Cancel
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        );

      default:
        return null;
    }
  };

  const canClose = ![
    'generating',
    'verifying',
    'converting',
    'success',
  ].includes(state);

  return (
    <NativeModal
      visible={!covered}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={
        prompt.open ? prompt.cancel : canClose ? onCancel : undefined
      }
    >
      <ColumnSafeArea
        style={[
          styles.container,
          { backgroundColor: theme.colors.modalBackground },
        ]}
        edges={['top', 'bottom']}
        accessibilityElementsHidden={prompt.open}
        importantForAccessibility={prompt.open ? 'no-hide-descendants' : 'auto'}
      >
        {/* Header */}
        <View
          style={[
            styles.header,
            {
              borderColor: theme.glassLevels[3].border,
              backgroundColor: theme.glassLevels[3].fill,
            },
            fullWidthBar,
          ]}
        >
          <TouchableOpacity
            style={[
              styles.closeButton,
              {
                borderRadius: theme.borderRadius.pill,
                backgroundColor: theme.glassLevels[1].fill,
              },
            ]}
            onPress={onCancel}
            disabled={!canClose}
            accessibilityRole="button"
            accessibilityLabel="Close"
          >
            <Ionicons
              name="close"
              size={24}
              color={canClose ? theme.colors.text : theme.colors.textMuted}
            />
          </TouchableOpacity>

          <View style={styles.headerTitleContainer}>
            <Text style={[styles.headerTitle, { color: theme.colors.text }]}>
              Transfer to Airgap
            </Text>
          </View>

          <View style={styles.headerSpacer} />
        </View>

        {/* Content */}
        <View style={styles.content}>{renderContent()}</View>
      </ColumnSafeArea>

      <UnifiedAuthModal inline {...prompt.props} />
    </NativeModal>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  header: {
    borderTopWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: 9,
    borderBottomWidth: 1,
  },
  closeButton: {
    minWidth: 44,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 8,
  },
  headerTitleContainer: {
    flex: 1,
    alignItems: 'center',
  },
  headerTitle: {
    fontSize: 17,
    fontWeight: '600',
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
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    gap: 16,
    padding: 16,
  },
  statusText: {
    fontSize: 16,
    textAlign: 'center',
  },

  // Disclaimer styles
  disclaimerContent: {
    alignItems: 'center',
    gap: 20,
  },
  warningIcon: {
    padding: 20,
    borderRadius: 50,
    marginBottom: 8,
  },
  disclaimerTitle: {
    fontSize: 22,
    fontWeight: '700',
    textAlign: 'center',
  },
  warningBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    padding: 16,
    borderRadius: 18,
    gap: 12,
  },
  warningText: {
    flex: 1,
    fontSize: 16,
    lineHeight: 24,
    fontWeight: '500',
  },
  disclaimerPoints: {
    padding: 16,
    borderRadius: 18,
    alignSelf: 'stretch',
    gap: 12,
  },
  disclaimerPoint: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  pointText: {
    flex: 1,
    fontSize: 16,
    lineHeight: 24,
  },
  accountCard: {
    alignSelf: 'stretch',
    padding: 16,
    borderRadius: 18,
    borderWidth: 1,
    alignItems: 'center',
  },
  accountLabel: {
    fontSize: 16,
    fontWeight: '500',
    marginBottom: 4,
  },
  accountName: {
    fontSize: 18,
    fontWeight: '600',
    marginBottom: 4,
  },
  accountAddress: {
    fontSize: 16,
    fontFamily: 'monospace',
  },

  // QR display styles
  qrContent: {
    alignItems: 'center',
    padding: 16,
    gap: 16,
  },
  warningBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 12,
    borderRadius: 18,
    gap: 8,
    alignSelf: 'stretch',
  },
  warningBannerText: {
    flex: 1,
    fontSize: 16,
    fontWeight: '500',
  },
  qrWrapper: {
    backgroundColor: QR_COLORS.background,
    padding: 16,
    borderRadius: 16,
  },
  instructions: {
    paddingVertical: 12,
    borderRadius: 18,
    alignSelf: 'stretch',
    gap: 8,
    paddingHorizontal: 8,
  },
  instructionStep: {
    fontSize: 16,
    lineHeight: 24,
  },

  // Scanner styles
  scannerContainer: {
    flex: 1,
  },
  backButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 12,
    paddingHorizontal: 20,
    borderRadius: 18,
    gap: 8,
    margin: 16,
  },
  backButtonText: {
    fontSize: 16,
    fontWeight: '500',
  },

  signerCheck: {
    flex: 1,
    padding: 16,
  },

  // Confirmation styles
  confirmContent: {
    flexGrow: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
    gap: 16,
  },
  confirmTitle: {
    fontSize: 22,
    fontWeight: '700',
    textAlign: 'center',
  },
  confirmSubtitle: {
    fontSize: 16,
    textAlign: 'center',
    lineHeight: 24,
  },
  dangerBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    padding: 16,
    borderRadius: 18,
    gap: 12,
    marginTop: 8,
  },
  dangerText: {
    flex: 1,
    fontSize: 16,
    lineHeight: 24,
    fontWeight: '500',
  },
  dangerButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 16,
    paddingHorizontal: 24,
    borderRadius: 18,
    gap: 8,
    alignSelf: 'stretch',
    marginTop: 8,
  },

  // Button styles
  primaryButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 16,
    paddingHorizontal: 24,
    borderRadius: 18,
    gap: 8,
    alignSelf: 'stretch',
  },
  primaryButtonText: {
    flexShrink: 1,
    textAlign: 'center',
    fontSize: 16,
    fontWeight: '600',
  },
  cancelButton: {
    paddingVertical: 14,
    paddingHorizontal: 32,
    borderRadius: 18,
    borderWidth: 1,
    alignSelf: 'stretch',
    alignItems: 'center',
  },
  cancelButtonText: {
    fontSize: 16,
    fontWeight: '500',
  },

  // Success styles
  successIcon: {
    padding: 16,
    borderRadius: 50,
  },
  successTitle: {
    fontSize: 22,
    fontWeight: '700',
  },
  successSubtitle: {
    fontSize: 16,
    textAlign: 'center',
    lineHeight: 24,
  },

  // Error styles
  errorIcon: {
    padding: 16,
    borderRadius: 50,
  },
  errorTitle: {
    fontSize: 22,
    fontWeight: '700',
  },
  errorMessage: {
    fontSize: 16,
    textAlign: 'center',
    paddingHorizontal: 20,
  },
  errorActions: {
    flexDirection: 'column',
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
    borderRadius: 18,
    gap: 8,
  },
  retryButtonText: {
    flexShrink: 1,
    textAlign: 'center',
    fontSize: 16,
    fontWeight: '600',
  },
});

export default TransferToAirgapFlow;
