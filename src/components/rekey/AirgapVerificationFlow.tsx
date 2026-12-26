/**
 * Airgap Verification Flow Component
 *
 * Manages the verification step when rekeying TO an airgap signer.
 * Creates a zero-amount self-payment transaction that the airgap device signs
 * to prove it controls the target address. The signature is verified locally
 * WITHOUT submitting to the network.
 */

import { useCoverPaused } from '@/hooks/useCoverPaused';
import React, { useState, useEffect, useCallback } from 'react';
import { ChromeGlass } from '@/components/common/ChromeGlass';
import { GlassSurface } from '@/components/common/GlassSurface';
import { GlassButton } from '@/components/common/GlassButton';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
  ActivityIndicator,
  Modal,
} from 'react-native';
import { ColumnSafeArea } from '@/components/common/ContentColumn';
import { Ionicons } from '@/components/common/Ionicons';
import { useTheme } from '@/contexts/ThemeContext';
import { RemoteSignerAccountMetadata } from '@/types/wallet';
import { NetworkId } from '@/types/network';
import { TransactionService } from '@/services/transactions';
import { RemoteSignerService } from '@/services/remoteSigner';
import {
  RemoteSignerRequest,
  RemoteSignerResponse,
} from '@/types/remoteSigner';
import { AnimatedQRCode } from '@/components/remoteSigner/AnimatedQRCode';
import { AnimatedQRScanner } from '@/components/remoteSigner/AnimatedQRScanner';
import { verifySignedTransaction } from '@/utils/signatureVerification';
import { truncateAddress } from '@/utils/truncateAddress';

// A fixed white margin keeps the code scannable in both themes.
const QR_COLORS = { background: 'white' } as const;

type VerificationState =
  | 'building'
  | 'displaying_qr'
  | 'scanning_response'
  | 'verifying'
  | 'success'
  | 'error';

interface AirgapVerificationFlowProps {
  /** The airgap signer account we want to verify */
  targetAccount: RemoteSignerAccountMetadata;
  /** Network to use for the verification transaction */
  networkId: NetworkId;
  /** Called when verification succeeds */
  onVerificationSuccess: () => void;
  /** Called when verification fails */
  onVerificationFailure: (error: string) => void;
  /** Called when user cancels the flow */
  onCancel: () => void;
}

/**
 * AirgapVerificationFlow - Verifies an airgap device can sign before rekeying
 *
 * Flow:
 * 1. Build verification transaction (self-payment, 0 amount)
 * 2. Display QR code for airgap device to scan
 * 3. User scans signed response from airgap device
 * 4. Verify signature locally (no network submission)
 * 5. Report success/failure
 */
export function AirgapVerificationFlow({
  targetAccount,
  networkId,
  onVerificationSuccess,
  onVerificationFailure,
  onCancel,
}: AirgapVerificationFlowProps) {
  const { theme } = useTheme();
  const covered = useCoverPaused();

  const [state, setState] = useState<VerificationState>('building');
  const [error, setError] = useState<string | null>(null);
  const [requestPayload, setRequestPayload] = useState<string | null>(null);
  const [signingRequest, setSigningRequest] =
    useState<RemoteSignerRequest | null>(null);

  // Build verification transaction on mount
  useEffect(() => {
    let cancelled = false;

    const build = async () => {
      try {
        setState('building');
        setError(null);

        // Build a zero-amount self-payment transaction
        const verificationTxn =
          await TransactionService.buildVerificationTransaction({
            signerAddress: targetAccount.address,
            networkId,
          });

        if (cancelled) return;

        // Create a remote signer request
        const request = await RemoteSignerService.createSingleTxnRequest(
          verificationTxn.txn,
          targetAccount.address
        );

        if (cancelled) return;

        // Encode the request as JSON for QR display
        const payload = RemoteSignerService.encodePayload(request);

        setSigningRequest(request);
        setRequestPayload(payload);
        setState('displaying_qr');
      } catch (err) {
        if (cancelled) return;
        const message =
          err instanceof Error
            ? err.message
            : 'Failed to build verification transaction';
        setError(message);
        setState('error');
      }
    };

    build();

    return () => {
      cancelled = true;
    };
  }, [targetAccount.address, networkId]);

  const buildVerificationTransaction = async () => {
    try {
      setState('building');
      setError(null);

      // Build a zero-amount self-payment transaction
      const verificationTxn =
        await TransactionService.buildVerificationTransaction({
          signerAddress: targetAccount.address,
          networkId,
        });

      // Create a remote signer request
      const request = await RemoteSignerService.createSingleTxnRequest(
        verificationTxn.txn,
        targetAccount.address
      );

      // Encode the request as JSON for QR display
      const payload = RemoteSignerService.encodePayload(request);

      setSigningRequest(request);
      setRequestPayload(payload);
      setState('displaying_qr');
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : 'Failed to build verification transaction';
      setError(message);
      setState('error');
    }
  };

  const handleScanResponse = useCallback(() => {
    setState('scanning_response');
  }, []);

  const handleScannedData = useCallback(
    (data: string) => {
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

        // Validate response matches our request
        if (signingRequest) {
          const validation = RemoteSignerService.validateResponse(
            signerResponse,
            signingRequest
          );
          if (!validation.valid) {
            throw new Error(
              validation.error || 'Response does not match request'
            );
          }
        }

        // Extract the signed transaction
        const signedTxns =
          RemoteSignerService.extractSignedTransactions(signerResponse);
        if (signedTxns.length === 0) {
          throw new Error('No signed transactions in response');
        }

        // SECURITY: Ensure exactly one transaction was returned
        // This prevents transaction group substitution attacks
        if (signedTxns.length !== 1) {
          throw new Error(
            `Expected 1 signed transaction, got ${signedTxns.length}`
          );
        }

        // Verify the signature locally
        const signedTxnBase64 = Buffer.from(signedTxns[0]).toString('base64');
        const verificationResult = verifySignedTransaction(
          signedTxnBase64,
          targetAccount.address
        );

        if (!verificationResult.valid) {
          throw new Error(
            verificationResult.error || 'Signature verification failed'
          );
        }

        // Success! User will click Continue button to proceed
        setState('success');
      } catch (err) {
        const message =
          err instanceof Error ? err.message : 'Failed to verify signature';
        setError(message);
        setState('error');
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- onVerificationSuccess is NOT invoked in this handler (success is signalled via setState('success'); the parent's handler runs on the user's Continue tap at onPress={onVerificationSuccess}), so keeping it here is behaviour-neutral. It is retained as a defensive hand-mirror (matching handleRetry at :251) so that if a future edit ever calls it inside this airgap-rekey handler the dep is already correct rather than silently stale. Removing it — what the rule suggests — would also change nothing today; we do not rely on the caller passing a stable handler.
    [signingRequest, targetAccount.address, onVerificationSuccess]
  );

  const handleScanError = useCallback((errorMessage: string) => {
    setError(errorMessage);
    setState('error');
  }, []);

  const handleRetry = useCallback(() => {
    setError(null);
    buildVerificationTransaction();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- deps hand-mirror buildVerificationTransaction's inputs (targetAccount.address, networkId), both listed here. A future read added there must be mirrored here, or this airgap-rekey retry would silently re-run with stale input.
  }, [targetAccount.address, networkId]);

  const handleBackToQR = useCallback(() => {
    setState('displaying_qr');
    setError(null);
  }, []);

  const renderContent = () => {
    switch (state) {
      case 'building':
        return (
          <GlassSurface level={2} style={styles.centeredContent}>
            <ActivityIndicator size="large" color={theme.colors.primary} />
            <Text style={[styles.statusText, { color: theme.colors.text }]}>
              Building verification transaction...
            </Text>
          </GlassSurface>
        );

      case 'displaying_qr':
        return (
          <ScrollView contentContainerStyle={styles.qrContent}>
            <View
              style={[
                styles.infoBox,
                { backgroundColor: theme.colors.infoLight },
              ]}
            >
              <Ionicons
                name="information-circle"
                size={20}
                color={theme.colors.info}
              />
              <Text style={[styles.infoText, { color: theme.colors.info }]}>
                Scan this QR code with your airgap signer device to verify it
                can sign transactions.
              </Text>
            </View>

            {requestPayload && (
              <View style={styles.qrFrame}>
                <AnimatedQRCode
                  data={requestPayload}
                  size={200}
                  showFrameCounter
                  showControls
                />
              </View>
            )}

            <GlassSurface level={2} style={styles.instructions}>
              <Text
                style={[styles.instructionStep, { color: theme.colors.text }]}
              >
                1. Open your airgap signer app
              </Text>
              <Text
                style={[styles.instructionStep, { color: theme.colors.text }]}
              >
                2. Scan this QR code
              </Text>
              <Text
                style={[styles.instructionStep, { color: theme.colors.text }]}
              >
                3. Review and sign the verification transaction
              </Text>
              <Text
                style={[styles.instructionStep, { color: theme.colors.text }]}
              >
                4. Tap &quot;Scan Signed Response&quot; below
              </Text>
            </GlassSurface>

            <GlassButton
              label="Scan Signed Response"
              variant="primary"
              icon="qr-code-outline"
              onPress={handleScanResponse}
            />
          </ScrollView>
        );

      case 'scanning_response':
        return (
          <View style={styles.scannerContainer}>
            <AnimatedQRScanner
              onScan={handleScannedData}
              onError={handleScanError}
              instructionsText="Scan the signed response QR from your airgap device"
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
          <GlassSurface level={2} style={styles.centeredContent}>
            <ActivityIndicator size="large" color={theme.colors.primary} />
            <Text style={[styles.statusText, { color: theme.colors.text }]}>
              Verifying signature...
            </Text>
          </GlassSurface>
        );

      case 'success':
        return (
          <GlassSurface level={2} style={styles.centeredContent}>
            <View
              style={[
                styles.successIcon,
                { backgroundColor: theme.colors.successLight },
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
              Verification Successful
            </Text>
            <Text
              style={[
                styles.successSubtitle,
                { color: theme.colors.textSecondary },
              ]}
            >
              The airgap device has been verified.
            </Text>
            <TouchableOpacity
              style={[
                styles.primaryButton,
                { backgroundColor: theme.colors.success, marginTop: 24 },
              ]}
              onPress={onVerificationSuccess}
            >
              <Text
                style={[
                  styles.primaryButtonText,
                  { color: theme.colors.onSuccess },
                ]}
              >
                Continue
              </Text>
            </TouchableOpacity>
          </GlassSurface>
        );

      case 'error':
        return (
          <GlassSurface level={2} style={styles.centeredContent}>
            <View
              style={[
                styles.errorIcon,
                { backgroundColor: theme.colors.errorLight },
              ]}
            >
              <Ionicons
                name="close-circle"
                size={64}
                color={theme.colors.error}
              />
            </View>
            <Text style={[styles.errorTitle, { color: theme.colors.error }]}>
              Verification Failed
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
              <GlassButton
                label="Try Again"
                variant="primary"
                icon="refresh"
                onPress={handleRetry}
              />

              <GlassButton
                label="Cancel"
                variant="secondary"
                onPress={() =>
                  onVerificationFailure(error || 'Verification failed')
                }
              />
            </View>
          </GlassSurface>
        );

      default:
        return null;
    }
  };

  return (
    <Modal
      visible={!covered}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={onCancel}
    >
      <ColumnSafeArea
        style={[
          styles.container,
          { backgroundColor: theme.colors.modalBackground },
        ]}
        edges={['top', 'bottom']}
      >
        {/* Header */}
        <ChromeGlass
          level={3}
          solidWithoutBlur
          bottomBorderOnly
          style={styles.header}
        >
          <TouchableOpacity
            style={[
              styles.closeButton,
              { backgroundColor: theme.glassLevels[1].fill },
            ]}
            onPress={onCancel}
            disabled={state === 'verifying' || state === 'success'}
            accessibilityRole="button"
            accessibilityLabel="Close"
          >
            <Ionicons
              name="close"
              size={24}
              color={
                state === 'verifying' || state === 'success'
                  ? theme.colors.disabled
                  : theme.colors.text
              }
            />
          </TouchableOpacity>

          <View style={styles.headerTitleContainer}>
            <Text style={[styles.headerTitle, { color: theme.colors.text }]}>
              Verify Airgap Signer
            </Text>
            <Text
              style={[
                styles.headerSubtitle,
                { color: theme.colors.textSecondary },
              ]}
            >
              {targetAccount.label || truncateAddress(targetAccount.address)}
            </Text>
          </View>

          <View style={styles.headerSpacer} />
        </ChromeGlass>

        {/* Content */}
        <View style={styles.content}>{renderContent()}</View>
      </ColumnSafeArea>
    </Modal>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  closeButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitleContainer: {
    flex: 1,
    alignItems: 'center',
  },
  headerTitle: {
    fontSize: 17,
    fontWeight: '600',
  },
  headerSubtitle: {
    fontSize: 16,
    marginTop: 2,
  },
  headerSpacer: {
    width: 44, // Match close button width for centering
  },
  content: {
    flex: 1,
    padding: 16,
  },
  centeredContent: {
    marginVertical: 'auto',
    borderRadius: 20,
    padding: 16,
    justifyContent: 'center',
    alignItems: 'center',
    gap: 16,
  },
  statusText: {
    fontSize: 16,
    textAlign: 'center',
  },
  qrFrame: {
    padding: 16,
    backgroundColor: QR_COLORS.background,
    borderRadius: 20,
  },
  qrContent: { gap: 16, paddingBottom: 16, alignItems: 'center' },
  infoBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    padding: 12,
    borderRadius: 8,
    gap: 8,
  },
  infoText: {
    flex: 1,
    fontSize: 16,
    lineHeight: 24,
  },
  instructions: { padding: 16, borderRadius: 18, alignSelf: 'stretch', gap: 8 },
  instructionStep: {
    fontSize: 16,
    lineHeight: 24,
  },
  primaryButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 14,
    paddingHorizontal: 24,
    borderRadius: 12,
    gap: 8,
    marginTop: 8,
  },
  primaryButtonText: {
    fontSize: 16,
    fontWeight: '600',
  },
  scannerContainer: {
    flex: 1,
  },
  backButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 12,
    paddingHorizontal: 20,
    borderRadius: 8,
    gap: 8,
    marginTop: 16,
  },
  backButtonText: {
    fontSize: 16,
    fontWeight: '500',
  },
  successIcon: {
    padding: 16,
    borderRadius: 50,
  },
  successTitle: {
    fontSize: 20,
    fontWeight: '600',
  },
  successSubtitle: {
    fontSize: 16,
    textAlign: 'center',
  },
  errorIcon: {
    padding: 16,
    borderRadius: 50,
  },
  errorTitle: {
    fontSize: 20,
    fontWeight: '600',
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
  },
});

export default AirgapVerificationFlow;
