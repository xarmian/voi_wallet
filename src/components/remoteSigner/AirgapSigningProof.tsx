/**
 * Airgap Signing Proof
 *
 * Has an airgap signer sign a request built here, and checks the answer
 * against that request. Used before authority over an account moves to a
 * signer: a rekey to it, and handing it an account's own key.
 *
 * The state lives in the hook and the screen in the view, because a host shows
 * the view inside its own Modal: a hidden Modal unmounts what it holds, and iOS
 * drops a Modal nested in another.
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { GlassSurface } from '@/components/common/GlassSurface';
import { GlassButton } from '@/components/common/GlassButton';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
  ActivityIndicator,
} from 'react-native';
import { Ionicons } from '@/components/common/Ionicons';
import { useTheme } from '@/contexts/ThemeContext';
import { NetworkId } from '@/types/network';
import { TransactionService } from '@/services/transactions';
import { RemoteSignerService } from '@/services/remoteSigner';
import {
  RemoteSignerRequest,
  RemoteSignerResponse,
} from '@/types/remoteSigner';
import { AnimatedQRCode } from '@/components/remoteSigner/AnimatedQRCode';
import { AnimatedQRScanner } from '@/components/remoteSigner/AnimatedQRScanner';
import {
  verifyRemoteSignerResponse,
  verifySignedTransaction,
} from '@/utils/signatureVerification';

// A fixed white margin keeps the code scannable in both themes.
const QR_COLORS = { background: 'white' } as const;

const WRONG_ANSWER_MESSAGE =
  "This isn't the answer to the code on this screen. Scan that code with your airgap device, sign it there, then try again.";

type ProofState =
  | 'building'
  | 'displaying_qr'
  | 'scanning_response'
  | 'verifying'
  | 'success'
  | 'error';

/** Throws unless `data` is `request`, signed by `address` and unchanged. */
async function assertAnswers(
  data: string,
  request: RemoteSignerRequest | null,
  address: string
): Promise<void> {
  if (!request) {
    throw new Error('There is no request to check this answer against.');
  }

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
  if (signerResponse.id !== request.id) {
    throw new Error(WRONG_ANSWER_MESSAGE);
  }
  const validation = RemoteSignerService.validateResponse(
    signerResponse,
    request
  );
  if (!validation.valid) {
    throw new Error(validation.error || 'Response does not match request');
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
    throw new Error(`Expected 1 signed transaction, got ${signedTxns.length}`);
  }

  // Verify the signature locally
  const verificationResult = verifySignedTransaction(
    Buffer.from(signedTxns[0]).toString('base64'),
    address
  );
  if (!verificationResult.valid) {
    throw new Error(
      verificationResult.error || 'Signature verification failed'
    );
  }

  // SECURITY: the signed bytes must be the requested ones. The checks above
  // accept any self-payment this address ever signed, an older one included.
  // The address itself is the only signer allowed.
  const answered = await verifyRemoteSignerResponse(request, signerResponse, {
    resolveExpectedSigner: () => address,
    isPairedRemoteSigner: (signer) => signer === address,
  });
  if (!answered.valid) {
    throw new Error(WRONG_ANSWER_MESSAGE);
  }
}

interface AirgapSigningProofOptions {
  /** The address the airgap device must sign for, with its own key */
  address: string;
  /** Network to use for the verification transaction */
  networkId: NetworkId;
  /** Called once an answer passes every check */
  onProven?: () => void;
  /** Builds the request on turning true, drops it on turning false */
  enabled?: boolean;
}

/**
 * Flow:
 * 1. Build verification transaction (self-payment, 0 amount)
 * 2. Display QR code for airgap device to scan
 * 3. User scans signed response from airgap device
 * 4. Verify the response locally (no network submission)
 */
export function useAirgapSigningProof({
  address,
  networkId,
  onProven,
  enabled = true,
}: AirgapSigningProofOptions) {
  const [state, setState] = useState<ProofState>('building');
  const [error, setError] = useState<string | null>(null);
  const [requestPayload, setRequestPayload] = useState<string | null>(null);
  // The request an answer must be for. A ref, so that a scanner opened for an
  // earlier request can't bring that one back.
  const signingRequest = useRef<RemoteSignerRequest | null>(null);
  // Each attempt builds its own request, with a new id.
  const [attempt, setAttempt] = useState(0);
  // The answer check that may still report. A new request, a pause or an
  // unmount moves it on, so a check that finishes later is dropped.
  const currentCheck = useRef(0);

  useEffect(() => {
    let cancelled = false;

    const build = async () => {
      try {
        setState('building');
        setError(null);
        setRequestPayload(null);
        if (!enabled) return;

        // Build a zero-amount self-payment transaction
        const verificationTxn =
          await TransactionService.buildVerificationTransaction({
            signerAddress: address,
            networkId,
          });

        if (cancelled) return;

        // Create a remote signer request
        const request = await RemoteSignerService.createSingleTxnRequest(
          verificationTxn.txn,
          address
        );

        if (cancelled) return;

        // Encode the request as JSON for QR display
        const payload = RemoteSignerService.encodePayload(request);

        signingRequest.current = request;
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
      currentCheck.current += 1;
      signingRequest.current = null;
    };
  }, [address, networkId, attempt, enabled]);

  const startScan = useCallback(() => {
    setState('scanning_response');
  }, []);

  const checkAnswer = useCallback(
    async (data: string) => {
      const check = ++currentCheck.current;
      setState('verifying');

      try {
        await assertAnswers(data, signingRequest.current, address);
        if (check !== currentCheck.current) return;
        setState('success');
        onProven?.();
      } catch (err) {
        if (check !== currentCheck.current) return;
        const message =
          err instanceof Error ? err.message : 'Failed to verify signature';
        setError(message);
        setState('error');
      }
    },
    [address, onProven]
  );

  const fail = useCallback((errorMessage: string) => {
    setError(errorMessage);
    setState('error');
  }, []);

  const retry = useCallback(() => {
    setError(null);
    setState('building');
    setAttempt((n) => n + 1);
  }, []);

  const backToCode = useCallback(() => {
    setState('displaying_qr');
    setError(null);
  }, []);

  // Back to the code from the scanner or a check, which is dropped. The request
  // stays, so its answer can be scanned again.
  const pause = useCallback(() => {
    currentCheck.current += 1;
    setState((current) =>
      current === 'scanning_response' || current === 'verifying'
        ? 'displaying_qr'
        : current
    );
  }, []);

  return {
    state,
    error,
    requestPayload,
    startScan,
    checkAnswer,
    fail,
    retry,
    backToCode,
    pause,
  };
}

interface AirgapSigningProofViewProps {
  proof: ReturnType<typeof useAirgapSigningProof>;
  /** What the code is for, above it */
  intro: string;
  /** What to do, in order; shown numbered */
  steps: string[];
  /** Continue, after an answer passed */
  onContinue?: () => void;
  /** Cancel, on the error screen */
  onGiveUp: (error: string) => void;
  /** Offers to leave for the host's first step, with `note` on when to */
  onStartOver?: () => void;
  note?: string;
}

export function AirgapSigningProofView({
  proof,
  intro,
  steps,
  onContinue,
  onGiveUp,
  onStartOver,
  note,
}: AirgapSigningProofViewProps) {
  const { theme } = useTheme();

  switch (proof.state) {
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
              {intro}
            </Text>
          </View>

          {proof.requestPayload && (
            <View style={styles.qrFrame}>
              <AnimatedQRCode
                data={proof.requestPayload}
                size={200}
                showFrameCounter
                showControls
              />
            </View>
          )}

          <GlassSurface level={2} style={styles.instructions}>
            {steps.map((step, index) => (
              <Text
                key={step}
                style={[styles.instructionStep, { color: theme.colors.text }]}
              >
                {index + 1}. {step}
              </Text>
            ))}
          </GlassSurface>

          <GlassButton
            label="Scan Signed Response"
            variant="primary"
            icon="qr-code-outline"
            onPress={proof.startScan}
          />

          {onStartOver && (
            <>
              <Text style={[styles.note, { color: theme.colors.text }]}>
                {note}
              </Text>
              <GlassButton
                label="Get a New Code"
                variant="secondary"
                icon="refresh"
                onPress={proof.retry}
              />
              <GlassButton
                label="Start Over"
                variant="secondary"
                onPress={onStartOver}
              />
            </>
          )}
        </ScrollView>
      );

    case 'scanning_response':
      return (
        <View style={styles.scannerContainer}>
          <AnimatedQRScanner
            onScan={proof.checkAnswer}
            onError={proof.fail}
            instructionsText="Scan the signed response QR from your airgap device"
            compact
          />
          <TouchableOpacity
            style={[styles.backButton, { backgroundColor: theme.colors.card }]}
            onPress={proof.backToCode}
          >
            <Ionicons name="arrow-back" size={20} color={theme.colors.text} />
            <Text style={[styles.backButtonText, { color: theme.colors.text }]}>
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
          <Text style={[styles.successTitle, { color: theme.colors.success }]}>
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
            onPress={onContinue}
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
            style={[styles.errorMessage, { color: theme.colors.textSecondary }]}
          >
            {proof.error || 'An unknown error occurred'}
          </Text>

          <View style={styles.errorActions}>
            <GlassButton
              label="Try Again"
              variant="primary"
              icon="refresh"
              onPress={proof.retry}
            />

            {onStartOver && (
              <GlassButton
                label="Start Over"
                variant="secondary"
                onPress={onStartOver}
              />
            )}

            <GlassButton
              label="Cancel"
              variant="secondary"
              onPress={() => onGiveUp(proof.error || 'Verification failed')}
            />
          </View>
        </GlassSurface>
      );

    default:
      return null;
  }
}

const styles = StyleSheet.create({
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
  note: { fontSize: 16, lineHeight: 24, alignSelf: 'stretch' },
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
