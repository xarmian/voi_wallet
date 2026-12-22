import { useTabBarLayout } from '@/components/navigation/TabBarInsets';
/**
 * Signature Display Screen (Signer Mode)
 *
 * This screen signs the request and displays the signed transaction as a QR
 * code for the wallet device to scan. The TransactionReviewScreen collects the
 * danger acknowledgment and the authentication, then passes a one-use review
 * ack; without a valid one for this exact request, nothing is signed here.
 */

import { NFTBackground } from '@/components/common/NFTBackground';
import { GlassButton } from '@/components/common/GlassButton';
import { NoticeSurface } from '@/components/common/NoticeSurface';
import { GlassSurface } from '@/components/common/GlassSurface';
import Animated from 'react-native-reanimated';
import { useHeaderFrost } from '@/hooks/useHeaderFrost';
import { SignerHeaderFrame } from '@/components/remoteSigner/SignerHeaderFrame';
import React, { useState, useEffect, useMemo } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  Platform,
  ActivityIndicator,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useNavigation, useRoute, RouteProp } from '@react-navigation/native';
import { Ionicons } from '@/components/common/Ionicons';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { useSecureScreen } from '@/hooks/useSecureScreen';
import { useTheme } from '@/contexts/ThemeContext';
import { Theme } from '@/constants/themes';
import { useRemoteSignerStore } from '@/store/remoteSignerStore';
import { useWalletStore } from '@/store/walletStore';
import { RemoteSignerService } from '@/services/remoteSigner';
import { consumeReviewAck } from '@/services/remoteSigner/reviewAck';
import { AccountSecureStorage } from '@/services/secure';
import {
  RemoteSignerRequest,
  RemoteSignerResponse,
} from '@/types/remoteSigner';
import { filterOwnKeyAccounts } from '@/services/wallet/ownKeyCustody';
import { keyBelongsToAddress } from '@/utils/keyIdentity';
import { AnimatedQRCode } from '@/components/remoteSigner';
import algosdk from 'algosdk';
import { redactError } from '@/utils/logRedaction';
import { assertSignableKeyreg } from '@/utils/keyregSafety';
import { isCovered } from '@/utils/lockCover';

// QR scan colors stay fixed in both themes.
const QR_COLORS = { background: 'white' } as const;

type RouteParams = {
  SignatureDisplay: {
    request: RemoteSignerRequest;
    pin?: string; // Optional PIN (undefined if biometric auth was used)
    reviewAck: string; // One-use proof that the review screen approved request
  };
};

type ScreenState = 'signing' | 'display' | 'error';

export default function SignatureDisplayScreen() {
  const tabBar = useTabBarLayout();
  const { theme } = useTheme();
  const styles = useThemedStyles(createStyles);
  const { scrollY, onScroll } = useHeaderFrost();
  const navigation = useNavigation<any>();
  const route = useRoute<RouteProp<RouteParams, 'SignatureDisplay'>>();

  // Block OS screenshots / screen recordings while the signed-transaction QR is
  // on screen (no-op on web/extension).
  useSecureScreen();

  const { request, pin, reviewAck } = route.params;

  const accounts = useWalletStore((state) => state.wallet?.accounts ?? []);
  const setPendingRequest = useRemoteSignerStore(
    (state) => state.setPendingRequest
  );
  const markRequestProcessed = useRemoteSignerStore(
    (state) => state.markRequestProcessed
  );

  const [screenState, setScreenState] = useState<ScreenState>('signing');
  const [signingProgress, setSigningProgress] = useState({
    current: 0,
    total: 0,
  });
  const [response, setResponse] = useState<RemoteSignerResponse | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [hasStartedSigning, setHasStartedSigning] = useState(false);

  // Generate QR data from response
  const qrData = useMemo(() => {
    if (!response) return null;
    return RemoteSignerService.encodePayload(response);
  }, [response]);

  // Start signing when component mounts, once the review ack shows that
  // TransactionReviewScreen approved and authenticated this request
  useEffect(() => {
    if (hasStartedSigning) return;
    setHasStartedSigning(true);

    if (isCovered()) {
      setErrorMessage('Signing failed');
      setScreenState('error');
      return;
    }
    if (!consumeReviewAck(reviewAck, request)) {
      setErrorMessage(
        'This request was not approved on the review screen. Nothing was signed. Go back and review it again.'
      );
      setScreenState('error');
      return;
    }

    const signTransactions = async () => {
      setSigningProgress({ current: 0, total: request.txns.length });

      try {
        // Sign all transactions
        const signedTxns: Uint8Array[] = [];
        // TASK-425 U2: the accounts whose own key we hold, a REKEYED account
        // that kept its key included.
        const ownKeyAccounts = await filterOwnKeyAccounts(accounts);

        // TASK-439: refuse the whole request, before any key is loaded, if
        // any transaction is a permanent non-participation keyreg.
        for (const txnData of request.txns) {
          assertSignableKeyreg(Buffer.from(txnData.b, 'base64'));
        }

        for (let i = 0; i < request.txns.length; i++) {
          setSigningProgress({ current: i + 1, total: request.txns.length });

          const txnData = request.txns[i];
          const txnBytes = Buffer.from(txnData.b, 'base64');
          const txn = algosdk.decodeUnsignedTransaction(txnBytes);

          // Get the signer address (use auth address if provided)
          const signerAddress = txnData.a || txnData.s;

          // Find the account with this address
          const account = ownKeyAccounts.find(
            (acc) => acc.address === signerAddress
          );

          if (!account) {
            throw new Error(
              `No signing key found for address: ${signerAddress}`
            );
          }

          // The PIN reached this screen through route params, so a lock that
          // landed after authentication must stop the signature here, before
          // each key read (the existing error state offers Retry).
          if (isCovered()) throw new Error('Signing failed');

          // Get the private key
          // If PIN was provided (PIN auth), use it
          // If no PIN (biometric auth), getPrivateKey will use biometric-protected storage
          const privateKey = await AccountSecureStorage.getPrivateKey(
            account.id,
            pin
          );
          if (!privateKey) {
            throw new Error(
              `Could not retrieve private key for account: ${account.label || account.address}`
            );
          }
          // TASK-425 U2: sign only with the account's OWN key.
          if (!keyBelongsToAddress(privateKey, account.address)) {
            privateKey.fill(0);
            throw new Error(
              `The stored key does not belong to account: ${account.label || account.address}`
            );
          }

          try {
            // Sign the transaction
            const signedTxn = txn.signTxn(privateKey);
            signedTxns.push(signedTxn);
          } finally {
            // Zero the raw secret key on EVERY path (success OR a signing
            // error), so it is never left lingering in memory.
            privateKey.fill(0);
          }
        }

        // Create success response
        const successResponse = RemoteSignerService.createSuccessResponse(
          request.id,
          signedTxns
        );

        // Mark request as processed (prevents replay)
        markRequestProcessed(request.id);

        // Clear pending request
        setPendingRequest(null);

        setResponse(successResponse);
        setScreenState('display');
      } catch (error) {
        console.error('Signing failed:', redactError(error));
        setErrorMessage(
          error instanceof Error ? error.message : 'Signing failed'
        );
        setScreenState('error');
      }
    };

    signTransactions();
  }, [
    hasStartedSigning,
    request,
    pin,
    reviewAck,
    accounts,
    markRequestProcessed,
    setPendingRequest,
  ]);

  const handleDone = () => {
    navigation.popToTop();
  };

  const handleRetry = () => {
    // Go back to TransactionReviewScreen to re-authenticate
    navigation.goBack();
  };

  // Render signing progress
  const renderSigning = () => (
    <GlassSurface level={2} style={styles.signingContainer}>
      <ActivityIndicator size="large" color={theme.colors.primary} />
      <Text style={styles.signingTitle}>Signing Transactions</Text>
      <View style={styles.progressBar}>
        <View
          style={[
            styles.progressFill,
            {
              width: `${(signingProgress.current / signingProgress.total) * 100}%`,
            },
          ]}
        />
      </View>
    </GlassSurface>
  );

  // Render QR display
  const renderDisplay = () => (
    <Animated.ScrollView
      onScroll={onScroll}
      scrollEventThrottle={16}
      style={styles.displayContainer}
      contentContainerStyle={tabBar.content(styles.displayContent)}
    >
      <NoticeSurface tone="success" style={styles.successHeader}>
        <Ionicons
          name="checkmark-circle"
          size={48}
          color={theme.colors.success}
        />
        <Text style={styles.successTitle}>Transaction Signed</Text>
        <Text style={styles.successSubtitle}>
          Scan this QR code with your wallet device to complete the transaction
        </Text>
      </NoticeSurface>

      {qrData && (
        <View style={styles.qrFrame}>
          <AnimatedQRCode
            data={qrData}
            size={220}
            showControls={true}
            showFrameCounter={true}
          />
        </View>
      )}

      <GlassSurface level={2} style={styles.responseInfo}>
        <Text style={styles.responseLabel}>Request ID</Text>
        <Text style={styles.responseValue}>{response?.id}</Text>

        <Text style={styles.responseLabel}>Transactions Signed</Text>
        <Text style={styles.responseValue}>{response?.sigs?.length || 0}</Text>

        {qrData && (
          <>
            <Text style={styles.responseLabel}>QR Data Size</Text>
            <Text style={styles.responseValue}>{qrData.length} bytes</Text>
          </>
        )}
      </GlassSurface>

      <GlassButton variant="primary" label="Done" onPress={handleDone} />
    </Animated.ScrollView>
  );

  // Render error state
  const renderError = () => (
    <GlassSurface level={2} style={styles.errorContainer}>
      <View style={styles.errorTile}>
        <Ionicons name="alert-circle" size={48} color={theme.colors.error} />
      </View>
      <Text style={styles.errorTitle}>Signing Failed</Text>
      <Text style={styles.errorMessage}>{errorMessage}</Text>

      <GlassButton variant="primary" label="Try Again" onPress={handleRetry} />

      <GlassButton
        variant="secondary"
        label="Cancel"
        onPress={() => navigation.popToTop()}
      />
    </GlassSurface>
  );

  return (
    <NFTBackground>
      <SafeAreaView
        style={[styles.container, screenState !== 'display' && tabBar.aboveBar]}
        edges={tabBar.safeEdges}
      >
        {/* Header */}
        <SignerHeaderFrame scrollY={scrollY}>
          <TouchableOpacity
            style={styles.backButton}
            onPress={() => {
              if (screenState === 'display') {
                handleDone();
              } else {
                navigation.goBack();
              }
            }}
            accessibilityRole="button"
            accessibilityLabel={screenState === 'display' ? 'Done' : 'Go back'}
          >
            <Ionicons
              name={screenState === 'display' ? 'checkmark' : 'arrow-back'}
              size={24}
              color={theme.colors.text}
            />
          </TouchableOpacity>
          <Text style={styles.title}>
            {screenState === 'signing' && 'Signing...'}
            {screenState === 'display' && 'Scan Response'}
            {screenState === 'error' && 'Error'}
          </Text>
          <View style={styles.placeholder} />
        </SignerHeaderFrame>

        {/* Content */}
        {screenState === 'signing' && renderSigning()}
        {screenState === 'display' && renderDisplay()}
        {screenState === 'error' && renderError()}
      </SafeAreaView>
    </NFTBackground>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: {
      flex: 1,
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
    // Signing Progress
    signingContainer: {
      justifyContent: 'center',
      alignItems: 'center',
      padding: 24,
      borderRadius: theme.borderRadius.xl,
      marginVertical: 'auto',
      marginHorizontal: 16,
    },
    signingTitle: {
      fontSize: 20,
      fontWeight: '600',
      color: theme.colors.text,
      marginTop: theme.spacing.lg,
      textAlign: 'center',
    },
    signingProgress: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
      marginTop: theme.spacing.sm,
    },
    progressBar: {
      width: '80%',
      height: 4,
      backgroundColor: theme.colors.border,
      borderRadius: 2,
      marginTop: theme.spacing.lg,
      overflow: 'hidden',
    },
    progressFill: {
      height: '100%',
      backgroundColor: theme.colors.primary,
    },
    // Display
    displayContainer: {
      flex: 1,
    },
    displayContent: {
      padding: 16,
      alignItems: 'center',
      gap: 8,
    },
    successHeader: {
      alignItems: 'center',
      marginBottom: 16,
      borderRadius: theme.borderRadius.xl,
      paddingVertical: 16,
      alignSelf: 'stretch',
    },
    successTitle: {
      fontSize: 24,
      fontWeight: '600',
      color: theme.colors.success,
      marginTop: theme.spacing.md,
      textAlign: 'center',
    },
    successSubtitle: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
      textAlign: 'center',
      marginTop: theme.spacing.sm,
      paddingHorizontal: theme.spacing.lg,
    },
    qrFrame: {
      padding: 16,
      backgroundColor: QR_COLORS.background,
      borderRadius: theme.borderRadius.xl,
    },
    responseInfo: {
      width: '100%',
      borderRadius: theme.borderRadius.xl,
      padding: theme.spacing.md,
      marginBottom: 16,
      marginTop: 16,
    },
    responseLabel: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
      marginBottom: 2,
    },
    responseValue: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.text,
      marginBottom: theme.spacing.sm,
      fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
    },
    // Error
    errorContainer: {
      justifyContent: 'center',
      alignItems: 'center',
      padding: 24,
      borderRadius: theme.borderRadius.xl,
      marginVertical: 'auto',
      marginHorizontal: 16,
      gap: 10,
    },
    errorTile: {
      padding: 12,
      borderRadius: theme.borderRadius.lg,
      backgroundColor: theme.colors.errorLight,
    },
    errorTitle: {
      fontSize: 24,
      fontWeight: '600',
      color: theme.colors.error,
      marginTop: theme.spacing.md,
      textAlign: 'center',
    },
    errorMessage: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
      textAlign: 'center',
      marginTop: theme.spacing.sm,
      marginBottom: theme.spacing.xl,
    },
  });
