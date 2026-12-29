/**
 * Airgap Verification Flow Component
 *
 * Manages the verification step when rekeying TO an airgap signer, in a Modal of
 * its own around the shared signing proof (AirgapSigningProof).
 * Creates a zero-amount self-payment transaction that the airgap device signs
 * to prove it controls the target address. The signature is verified locally
 * WITHOUT submitting to the network.
 */

import { useCoverPaused } from '@/hooks/useCoverPaused';
import { useFullWidthBar } from '@/hooks/useContentWidth';
import React from 'react';
import { ChromeGlass } from '@/components/common/ChromeGlass';
import { View, Text, StyleSheet, TouchableOpacity } from 'react-native';
import { NativeModal } from '@/components/common/NativeModal';
import { ColumnSafeArea } from '@/components/common/ContentColumn';
import { Ionicons } from '@/components/common/Ionicons';
import { useTheme } from '@/contexts/ThemeContext';
import { RemoteSignerAccountMetadata } from '@/types/wallet';
import { NetworkId } from '@/types/network';
import {
  AirgapSigningProofView,
  useAirgapSigningProof,
} from '@/components/remoteSigner/AirgapSigningProof';
import { truncateAddress } from '@/utils/truncateAddress';

const INTRO =
  'Scan this QR code with your airgap signer device to verify it can sign transactions.';
const STEPS = [
  'Open your airgap signer app',
  'Scan this QR code',
  'Review and sign the verification transaction',
  'Tap "Scan Signed Response" below',
];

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
  const fullWidthBar = useFullWidthBar(styles.header.paddingHorizontal);
  const covered = useCoverPaused();

  // Held outside the Modal: a cover hides the Modal, which unmounts what is in
  // it, and the request must still be there when the cover lifts.
  const proof = useAirgapSigningProof({
    address: targetAccount.address,
    networkId,
  });
  const closeDisabled =
    proof.state === 'verifying' || proof.state === 'success';

  return (
    <NativeModal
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
          style={[styles.header, fullWidthBar]}
        >
          <TouchableOpacity
            style={[
              styles.closeButton,
              { backgroundColor: theme.glassLevels[1].fill },
            ]}
            onPress={onCancel}
            disabled={closeDisabled}
            accessibilityRole="button"
            accessibilityLabel="Close"
          >
            <Ionicons
              name="close"
              size={24}
              color={closeDisabled ? theme.colors.disabled : theme.colors.text}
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
        <View style={styles.content}>
          <AirgapSigningProofView
            proof={proof}
            intro={INTRO}
            steps={STEPS}
            onContinue={onVerificationSuccess}
            onGiveUp={onVerificationFailure}
          />
        </View>
      </ColumnSafeArea>
    </NativeModal>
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
});

export default AirgapVerificationFlow;
