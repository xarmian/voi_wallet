import { columnStyle } from '@/constants/layout';
import { PinKeypad, pinStyles } from '@/components/common/PinKeypad';
import { isCovered } from '@/utils/lockCover';
import { useCoverPaused } from '@/hooks/useCoverPaused';
import {
  useEffect,
  useState,
  useCallback,
  useRef,
  type ComponentRef,
} from 'react';
import {
  Modal,
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  TextInput,
  ActivityIndicator,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { Ionicons } from '@/components/common/Ionicons';
import WholeWordText from '@/components/common/WholeWordText';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import {
  FIT_ONE_LINE,
  ROW_ITEM,
  useEnlargedText,
} from '@/hooks/useEnlargedText';
import { useTheme } from '@/contexts/ThemeContext';
import { Theme, scrims, wallpaper } from '@/constants/themes';
import { KEYPAD_DIGIT_MAX_FONT_SIZE_MULTIPLIER } from '@/constants/accessibility';
import {
  TransactionAuthController,
  TransactionAuthState_Interface,
  LedgerSigningStatus,
  RemoteSignerStatus,
} from '@/services/auth/transactionAuthController';
import { UnifiedTransactionRequest } from '@/services/transactions/unifiedSigner';
import { AnimatedQRCode, AnimatedQRScanner } from '@/components/remoteSigner';
import { RemoteSignerService } from '@/services/remoteSigner';
import { AccountSecureStorage } from '@/services/secure';
import type { SecretSource } from '@/services/secure/SessionKeyVault';
import {
  isRemoteSignerResponse,
  RemoteSignerPayload,
} from '@/types/remoteSigner';
import { hapticNotify } from '@/utils/haptics';
import { redactError } from '@/utils/logRedaction';
import { pinUnreadableText } from '@/utils/pinUnreadable';
import {
  PENDING_TRANSACTION_ALERT,
  isRequestMismatchError,
  toUnsettledTransactionAlert,
} from '@/utils/errorMapping';

interface UnifiedTransactionAuthModalProps {
  visible: boolean;
  controller: TransactionAuthController;
  request: UnifiedTransactionRequest | null;
  onComplete: (success: boolean, result?: any) => void;
  onCancel: () => void;
  title?: string;
  message?: string;
  /**
   * Set by a review screen once the person has made its deliberate confirm
   * gesture (a hold or a confirm tap), so biometrics start from that act and
   * never from an open the person did not cause.
   */
  biometricOnOpen?: boolean;
  formatErrorMessage?: (error: Error) => string | undefined;
}

export default function UnifiedTransactionAuthModal({
  visible,
  controller,
  request,
  onComplete,
  onCancel,
  title = 'Transaction Authentication',
  message = 'Authenticate to complete this transaction',
  formatErrorMessage,
  biometricOnOpen = false,
}: UnifiedTransactionAuthModalProps) {
  const { theme } = useTheme();
  const covered = useCoverPaused();
  const styles = useThemedStyles(createStyles);
  const enlarged = useEnlargedText();
  const [authState, setAuthState] = useState<TransactionAuthState_Interface>(
    controller.getState()
  );
  // The typed PIN digits or passphrase.
  const [pin, setPin] = useState('');
  const [isVerifying, setIsVerifying] = useState(false);
  const [wrongCodeScanned, setWrongCodeScanned] = useState(false);
  // The stored credential kind decides the input: numeric keypad for a PIN, a
  // masked text field for a passphrase.
  const [credentialSource, setCredentialSource] = useState<SecretSource>('pin');
  const isPassphrase = credentialSource === 'passphrase';
  const secretNoun = isPassphrase ? 'passphrase' : 'PIN';

  // Callers keep the modal mounted and Settings can change the kind between two
  // opens, so every open starts from the keypad with nothing typed and reads
  // the kind again.
  const [prevVisible, setPrevVisible] = useState(visible);
  if (visible !== prevVisible) {
    setPrevVisible(visible);
    if (visible) {
      setCredentialSource('pin');
      setPin('');
    }
  }
  useEffect(() => {
    if (!visible) return;
    let current = true;
    AccountSecureStorage.getCredentialSource()
      .then((source) => {
        if (!current || source !== 'passphrase') return;
        setCredentialSource(source);
        // Digits typed on the keypad are not the start of a passphrase.
        setPin('');
      })
      .catch(() => {
        // The keypad stays, as for a PIN wallet.
      });
    return () => {
      current = false;
    };
  }, [visible]);

  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const passphraseInputRef = useRef<ComponentRef<typeof TextInput>>(null);
  const passphraseTopRef = useRef(0);
  const passphraseSubmittingRef = useRef(false);

  // With the keyboard up the sheet can be shorter than its content: bring the
  // field and its button into view. The field wins when both do not fit.
  const showPassphraseForm = useCallback(() => {
    if (passphraseInputRef.current?.isFocused()) {
      scrollRef.current?.scrollTo({
        y: passphraseTopRef.current,
        animated: true,
      });
    }
  }, []);
  // iOS shrinks the sheet along with the keyboard's animation, and a scroll
  // sent before that ends stops at the old, taller sheet's limit.
  useEffect(() => {
    if (!visible || !isPassphrase) return;
    const opened = Keyboard.addListener('keyboardDidShow', showPassphraseForm);
    return () => opened.remove();
  }, [visible, isPassphrase, showPassphraseForm]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- A lock must discard typed digits before the Modal can reopen; this effect only follows the external cover state.
    if (covered) setPin('');
  }, [covered]);

  // --- Auth-flow latches (TASK-241) --------------------------------------
  // initialized / userCancelled are REFS, not state, so
  // the reset logic can never erase them on a stray re-render or when the
  // controller bounces back to `idle` via resetAfterDismiss(). Invariants they
  // protect on the shared transaction-signing auth modal:
  //   • initializeSigningFlow runs EXACTLY ONCE per open (visible false→true) —
  //     never again while `visible` stays true, even after a cancel/error drives
  //     the controller back to `idle`.
  //   • An explicit-cancel latch (userCancelled) SURVIVES the intervening
  //     resetAfterDismiss()-driven `idle` until the modal genuinely closes/reopens
  //     — the bug the old useState + idle-keyed reset effect had (HT-254 Option A).
  // The visibility-transition effect below is the SOLE owner of these latches:
  //   initialized resets on a genuine close (visible→false)
  //   AND a genuine open (false→true); userCancelled clears ONLY on a genuine
  //   open (false→true). Because these are refs (no re-render on write), NOTHING
  //   that renders may branch on their VALUES — they are control-flow only.
  const initializedRef = useRef(false);
  const userCancelledRef = useRef(false);
  // Tracks previous visibility so the transition effect can distinguish a
  // genuine open/close from an in-place re-render.
  const wasVisibleRef = useRef(visible);

  // Guard to prevent onComplete from being called multiple times per auth flow
  // This prevents double-submission when the onComplete prop reference changes during re-renders
  const hasCalledOnComplete = useRef(false);

  useEffect(() => {
    controller.setStartGate?.(() => !isCovered());
    return () => controller.setStartGate?.(null);
  }, [controller]);

  // Subscribe to controller state changes
  useEffect(() => {
    const unsubscribe = controller.subscribe(setAuthState);
    return unsubscribe;
  }, [controller]);

  const wasCoveredRef = useRef(covered);
  useEffect(() => {
    if (wasCoveredRef.current && !covered) {
      void controller.resumeDeferredStart?.();
    }
    wasCoveredRef.current = covered;
  }, [covered, controller]);

  // Visibility-transition effect — the SOLE owner of the auth-flow latches
  // (TASK-241). Declared BEFORE the init effect so that on a genuine open the
  // userCancelled latch is already cleared before init reads it.
  useEffect(() => {
    const wasVisible = wasVisibleRef.current;
    if (!wasVisible && visible) {
      // Genuine OPEN (false→true): start a fresh flow. Clearing userCancelled
      // here (and never on close) is exactly what lets an explicit-cancel latch
      // survive a resetAfterDismiss()-driven `idle` while `visible` stays true.
      initializedRef.current = false;
      userCancelledRef.current = false;
      hasCalledOnComplete.current = false;
    } else if (wasVisible && !visible) {
      // Genuine CLOSE (true→false): reset the controller and clear the
      // init/biometric latches for the next open. userCancelled is left as-is —
      // it is cleared on the next genuine open, above.
      controller.resetAfterDismiss();
      initializedRef.current = false;
      // Callers keep the modal mounted, so digits left from this flow would fill
      // the next one's entry and block typing.
      setPin('');
    }
    wasVisibleRef.current = visible;
  }, [visible, controller]);

  // Initialize signing flow when modal becomes visible with a request.
  // Latched via initializedRef so it fires EXACTLY ONCE per open, and via
  // userCancelledRef so it never restarts after a user cancel/error while
  // `visible` stays true. The refs are not reactive deps; this effect re-runs on
  // the visible/request/authState gates and the guards read the latest ref values.
  useEffect(() => {
    if (
      visible &&
      request &&
      authState.state === 'idle' &&
      !initializedRef.current &&
      !userCancelledRef.current &&
      !authState.error &&
      !authState.ledgerError
    ) {
      // Latch synchronously BEFORE the async initializeSigningFlow so a
      // re-render inside the determineAuthRequirements window can't double-invoke.
      console.log('UnifiedTransactionAuthModal: initializeSigningFlow');
      initializedRef.current = true;
      void (async () => {
        await controller.initializeSigningFlow(request);
        if (userCancelledRef.current || !wasVisibleRef.current) return;
        if (
          request.reviewGrantKey &&
          controller.getState().state === 'authenticating'
        ) {
          if (isCovered()) return;
          await controller.authenticateWithReviewGrant(request.reviewGrantKey);
        } else if (
          controller.getState().state === 'authenticating' &&
          !controller.getState().isRemoteSignerFlow &&
          !controller.getState().isLedgerFlow &&
          biometricOnOpen &&
          controller.getState().biometricAvailable
        ) {
          if (isCovered()) return;
          await controller.authenticateWithBiometrics(message);
        }
      })();
    }
  }, [
    visible,
    request,
    controller,
    authState.state,
    authState.error,
    authState.ledgerError,
    biometricOnOpen,
    message,
  ]);

  // Handle completion state - wait for result to be populated before calling onComplete
  // The hasCalledOnComplete guard prevents double-calls when onComplete prop reference changes
  useEffect(() => {
    if (
      authState.state === 'completed' &&
      authState.result &&
      !hasCalledOnComplete.current
    ) {
      hasCalledOnComplete.current = true;
      onComplete(true, authState.result);
    }
  }, [authState.state, authState.result, onComplete]);

  const handleNumberPress = (number: string) => {
    if (
      authState.isLocked ||
      pin.length >= 6 ||
      authState.state !== 'authenticating'
    )
      return;

    const newPin = pin + number;
    setPin(newPin);

    if (newPin.length === 6) {
      handlePinSubmit(newPin);
    }
  };

  const handleBackspace = () => {
    if (authState.isLocked || authState.state !== 'authenticating') return;
    setPin(pin.slice(0, -1));
  };

  const handlePinSubmit = async (enteredPin: string) => {
    setIsVerifying(true);
    try {
      const success = await controller.authenticateWithPin(enteredPin);
      // A right PIN can still come back to PIN entry with an error, when the
      // signer could not use it to read the key. Six typed digits would block a
      // new one.
      const { state, error } = controller.getState();
      if (!success || (state === 'authenticating' && error)) {
        setPin('');
        hapticNotify('error');
      }
    } catch (error) {
      console.error('PIN authentication error:', redactError(error));
      setPin('');
    } finally {
      setIsVerifying(false);
    }
  };

  // Submits the text exactly as typed, through the same path as the keypad.
  const handlePassphraseSubmit = () => {
    if (
      isCovered() ||
      authState.isLocked ||
      authState.state !== 'authenticating' ||
      isVerifying ||
      pin.length === 0 ||
      // The keyboard's submit key and the button can both fire before
      // isVerifying renders.
      passphraseSubmittingRef.current
    )
      return;
    passphraseSubmittingRef.current = true;
    void handlePinSubmit(pin).finally(() => {
      passphraseSubmittingRef.current = false;
    });
  };

  const handleBiometricAuth = async () => {
    if (isCovered() || isVerifying) return;
    try {
      await controller.authenticateWithBiometrics(message);
    } catch (error) {
      console.error('Biometric authentication error:', redactError(error));
    }
  };

  const handleCancel = useCallback(() => {
    controller.cancel({ byUser: true });
    controller.resetAfterDismiss();
    setPin('');
    initializedRef.current = false;
    // Latch the explicit cancel. resetAfterDismiss() above drives the controller
    // back to `idle`, but this ref survives it (the reset effect no longer keys
    // on `idle`), so the init effect will NOT restart the flow while `visible`
    // stays true. Cleared on the next genuine open.
    userCancelledRef.current = true;
    onCancel();
  }, [controller, onCancel]);

  const handleLedgerRetry = () => {
    controller.retryLedgerConnection();
  };

  // Remote signer handlers
  const handleRemoteSignerScanResponse = useCallback(() => {
    setWrongCodeScanned(false);
    controller.startRemoteSignerScan();
  }, [controller]);

  // `false` keeps the scanner reading.
  const refuseScannedCode = useCallback((reason: unknown): false => {
    console.error('Not a signed response:', redactError(reason));
    setWrongCodeScanned(true);
    return false;
  }, []);

  const handleRemoteSignerScanned = useCallback(
    (data: string) => {
      let payload: RemoteSignerPayload;
      try {
        payload = RemoteSignerService.decodePayload(data);
      } catch (error) {
        return refuseScannedCode(error);
      }
      if (!isRemoteSignerResponse(payload)) {
        return refuseScannedCode(new Error(`Payload type ${payload.t}`));
      }

      setWrongCodeScanned(false);
      return controller.processRemoteSignerResponse(payload).catch((error) => {
        console.error(
          'Failed to process remote signer response:',
          redactError(error)
        );
      });
    },
    [controller, refuseScannedCode]
  );

  // Parts of another code are arriving: the message was about the last one.
  const handleRemoteSignerScanProgress = useCallback(
    () => setWrongCodeScanned(false),
    []
  );

  const handleRemoteSignerCancel = useCallback(() => {
    controller.cancelRemoteSignerFlow();
    handleCancel();
  }, [controller, handleCancel]);

  const getRemoteSignerStatusDisplay = (status: RemoteSignerStatus) => {
    switch (status) {
      case 'displaying_request':
        return {
          icon: 'qr-code' as const,
          title: 'Scan with Signer Device',
          message:
            'Use your air-gapped signer device to scan this QR code and sign the transaction.',
          color: theme.colors.primary,
        };
      case 'waiting_signature':
        return {
          icon: 'scan' as const,
          title: 'Scan Signed Response',
          message:
            'After signing on your signer device, scan the response QR code below.',
          color: theme.colors.primary,
        };
      case 'processing_response':
        return {
          icon: 'hourglass' as const,
          title: 'Processing',
          // A WalletConnect answer goes back to the dApp, which submits it.
          message: request?.walletConnectParams?.sessionBinding
            ? 'Verifying your signed transaction before returning it to the dApp...'
            : 'Verifying and submitting your signed transaction...',
          color: theme.colors.primary,
        };
      case 'error':
        return {
          icon: 'alert-circle' as const,
          title: 'Signing Error',
          message:
            authState.remoteSignerError || 'Failed to complete remote signing.',
          color: theme.colors.error,
        };
      default:
        return {
          icon: 'qr-code' as const,
          title: 'Remote Signer',
          message: 'Preparing remote signing request...',
          color: theme.colors.primary,
        };
    }
  };

  const errorMessageLower = (
    authState.error?.message ||
    authState.ledgerError ||
    ''
  ).toLowerCase();

  const isUserRejectedError =
    authState.state === 'error' &&
    (errorMessageLower.includes('cancelled by user') ||
      errorMessageLower.includes('rejected on ledger'));

  const requestMismatch =
    authState.state === 'error' && isRequestMismatchError(errorMessageLower);

  // Submitted but not confirmed is not a failure (TASK-447).
  const unsettledAlert =
    authState.state === 'error'
      ? toUnsettledTransactionAlert(authState.error)
      : undefined;
  const pendingResult =
    authState.state === 'completed' && authState.result?.confirmed === false;

  const getErrorTitle = () => {
    if (isUserRejectedError) return 'Transaction Cancelled';
    if (requestMismatch) return 'Wrong QR Code';
    if (unsettledAlert) return unsettledAlert.title;
    return 'Transaction Failed';
  };

  const getErrorMessage = () => {
    if (isUserRejectedError) {
      return 'You rejected this transaction on your Ledger device.';
    }
    if (requestMismatch) {
      return 'The signed QR code you scanned does not match the transaction you sent for signing. Please scan the correct response from your signer device.';
    }
    if (unsettledAlert) return unsettledAlert.message;
    return (
      (authState.error && formatErrorMessage?.(authState.error)) ||
      authState.error?.message ||
      authState.ledgerError ||
      'An unknown error occurred.'
    );
  };

  useEffect(() => {
    if (
      (authState.state === 'error' ||
        (authState.state === 'authenticating' &&
          controller.hasEndedReviewFlow?.())) &&
      !isUserRejectedError &&
      (authState.error || authState.ledgerError) &&
      !hasCalledOnComplete.current
    ) {
      hasCalledOnComplete.current = true;
      const err =
        authState.error ||
        new Error(authState.ledgerError || 'Transaction failed');
      onComplete(false, { error: err });
      controller.resetAfterDismiss();
    }
  }, [
    authState.state,
    authState.error,
    authState.ledgerError,
    isUserRejectedError,
    onComplete,
    controller,
  ]);

  const renderPinDots = () => {
    return (
      <View style={styles.pinDots}>
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <View
            key={i}
            style={[
              styles.pinDot,
              i < pin.length && styles.pinDotFilled,
              {
                backgroundColor:
                  i < pin.length ? theme.colors.primaryDark : wallpaper.clear,
              },
            ]}
          />
        ))}
      </View>
    );
  };

  const renderBiometricButton = (style: StyleProp<ViewStyle>) => (
    <TouchableOpacity
      key="bio"
      style={style}
      onPress={handleBiometricAuth}
      disabled={
        isVerifying ||
        authState.isLocked ||
        authState.state !== 'authenticating'
      }
      accessibilityRole="button"
      accessibilityLabel="Use biometrics"
    >
      <Ionicons
        name="finger-print"
        size={28}
        color={
          authState.isLocked ? theme.colors.textMuted : theme.colors.primaryDark
        }
      />
    </TouchableOpacity>
  );

  const renderKeypad = () => {
    // Use SignerAuthModal-style keypad with integrated biometric button
    const rows = [
      ['1', '2', '3'],
      ['4', '5', '6'],
      ['7', '8', '9'],
      ['bio', '0', 'del'],
    ];

    return (
      <PinKeypad>
        {rows.map((row, rowIndex) => (
          <View key={rowIndex} style={styles.keypadRow}>
            {row.map((key) => {
              if (key === 'bio') {
                if (!authState.biometricAvailable) {
                  return <View key={key} style={styles.keypadSpace} />;
                }
                return renderBiometricButton(styles.keypadButton);
              }

              if (key === 'del') {
                return (
                  <TouchableOpacity
                    key={key}
                    style={styles.keypadButton}
                    onPress={handleBackspace}
                    disabled={
                      authState.isLocked || authState.state !== 'authenticating'
                    }
                    accessibilityRole="button"
                    accessibilityLabel="Delete last digit"
                  >
                    <Ionicons
                      name="backspace-outline"
                      size={24}
                      color={
                        authState.isLocked
                          ? theme.colors.textMuted
                          : theme.colors.text
                      }
                    />
                  </TouchableOpacity>
                );
              }

              return (
                <TouchableOpacity
                  key={key}
                  style={styles.keypadButton}
                  onPress={() => handleNumberPress(key)}
                  disabled={
                    authState.isLocked || authState.state !== 'authenticating'
                  }
                >
                  <Text
                    style={[
                      styles.keypadButtonText,
                      authState.isLocked && styles.numberTextDisabled,
                    ]}
                    maxFontSizeMultiplier={
                      KEYPAD_DIGIT_MAX_FONT_SIZE_MULTIPLIER
                    }
                  >
                    {key}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>
        ))}
      </PinKeypad>
    );
  };

  const renderPassphraseInput = () => {
    const blocked =
      authState.isLocked || isVerifying || authState.state !== 'authenticating';
    const submitDisabled = blocked || pin.length === 0;
    return (
      <View
        testID="passphrase-form"
        style={styles.passphraseContainer}
        onLayout={({ nativeEvent }) => {
          passphraseTopRef.current = nativeEvent.layout.y;
          showPassphraseForm();
        }}
      >
        <TextInput
          ref={passphraseInputRef}
          style={styles.passphraseInput}
          value={pin}
          onChangeText={(text) => {
            // A closing keyboard can still hand over text after a lock, a cancel
            // or a close cleared it.
            if (
              !isCovered() &&
              controller.getState().state === 'authenticating'
            )
              setPin(text);
          }}
          placeholder="Enter your passphrase"
          placeholderTextColor={theme.colors.textMuted}
          secureTextEntry
          autoCapitalize="none"
          autoCorrect={false}
          editable={!blocked}
          onFocus={showPassphraseForm}
          onSubmitEditing={handlePassphraseSubmit}
          returnKeyType="go"
          // The sheet's own biometric prompt comes first; a keyboard would
          // open under it.
          autoFocus={!(biometricOnOpen && authState.biometricAvailable)}
        />
        <View style={styles.passphraseActions}>
          <TouchableOpacity
            style={[
              styles.passphraseSubmit,
              submitDisabled && styles.passphraseSubmitDisabled,
            ]}
            onPress={handlePassphraseSubmit}
            disabled={submitDisabled}
            accessibilityRole="button"
          >
            <Text style={styles.passphraseSubmitText}>Confirm</Text>
          </TouchableOpacity>
          {authState.biometricAvailable &&
            renderBiometricButton(styles.passphraseBiometric)}
        </View>
      </View>
    );
  };

  const renderCredentialInput = () =>
    isPassphrase ? (
      renderPassphraseInput()
    ) : (
      <>
        {renderPinDots()}
        {renderKeypad()}
      </>
    );

  const getLedgerStatusDisplay = (status: LedgerSigningStatus) => {
    // Check if device is actually connected and powered on
    const deviceConnected = authState.ledgerDevice?.connected || false;

    switch (status) {
      case 'searching':
        return {
          icon: 'search' as const,
          title: 'Searching for Ledger',
          message: deviceConnected
            ? 'Please unlock your Ledger device and open the Algorand app...'
            : 'Looking for your Ledger device. Please unlock it and open the Algorand app...',
          color: theme.colors.primary,
        };
      case 'connecting':
        return {
          icon: 'link' as const,
          title: 'Connecting to Ledger',
          message:
            'Connecting to your Ledger device. Please ensure it is unlocked and the Algorand app is open.',
          color: theme.colors.primary,
        };
      case 'app_required':
        return {
          icon: 'apps' as const,
          title: 'Open Algorand App',
          message:
            'Please open the Algorand application on your Ledger device.',
          color: theme.colors.primary,
        };
      case 'ready':
        return {
          icon: 'checkmark-circle' as const,
          title: 'Ledger Ready',
          message: 'Your Ledger device is ready. Preparing transaction...',
          color: theme.colors.success,
        };
      case 'device_locked':
        return {
          icon: 'lock-closed' as const,
          title: 'Unlock Ledger',
          message: 'Please unlock your Ledger device to continue.',
          color: theme.colors.primary,
        };
      case 'waiting_confirmation':
        return {
          icon: 'checkmark-circle' as const,
          title: 'Confirm on Ledger',
          message: authState.signingProgress
            ? authState.signingProgress.message ||
              'Please review and approve the transaction on your Ledger device.'
            : 'Please review and approve the transaction on your Ledger device.',
          color: theme.colors.primary,
        };
      case 'error':
        return {
          icon: 'link' as const,
          title: 'Connecting to Ledger',
          message:
            authState.ledgerError ||
            'Trying to connect to your Ledger device. Please ensure it is connected, unlocked, and the Algorand app is open.',
          color: theme.colors.primary,
        };
      default:
        return {
          icon: 'hardware-chip' as const,
          title: 'Initializing Ledger',
          message: 'Preparing Ledger connection...',
          color: theme.colors.primary,
        };
    }
  };

  // Render remote signer content
  const renderRemoteSignerContent = () => {
    const remoteDisplay = getRemoteSignerStatusDisplay(
      authState.remoteSignerStatus
    );

    // Show QR scanner when waiting for signature
    if (authState.remoteSignerStatus === 'waiting_signature') {
      return (
        <View style={styles.remoteSignerContainer}>
          <Text style={styles.remoteSignerTitle}>{remoteDisplay.title}</Text>
          <Text
            style={[
              styles.remoteSignerMessage,
              wrongCodeScanned && { color: theme.colors.error },
            ]}
            accessibilityLiveRegion="polite"
          >
            {wrongCodeScanned
              ? "That isn't the signed response. Scan the code shown on your signer device."
              : remoteDisplay.message}
          </Text>
          <View style={styles.scannerContainer}>
            <AnimatedQRScanner
              onScan={handleRemoteSignerScanned}
              onError={refuseScannedCode}
              onProgress={handleRemoteSignerScanProgress}
              instructionsText="Scan the signed response from your signer device"
              showProgress={true}
              compact={true}
            />
          </View>
        </View>
      );
    }

    // Show processing state
    if (authState.remoteSignerStatus === 'processing_response') {
      return (
        <View style={styles.processingContainer}>
          <ActivityIndicator size="large" color={theme.colors.primary} />
          <Text style={styles.processingTitle}>{remoteDisplay.title}</Text>
          <Text style={styles.processingMessage}>{remoteDisplay.message}</Text>
        </View>
      );
    }

    // Show error state
    if (authState.remoteSignerStatus === 'error') {
      return (
        <View style={styles.errorContainer}>
          <Ionicons name="alert-circle" size={48} color={theme.colors.error} />
          <Text style={styles.errorTitle}>{remoteDisplay.title}</Text>
          <Text style={styles.errorMessage}>{remoteDisplay.message}</Text>
        </View>
      );
    }

    // Default: Show QR code for signer to scan (displaying_request)
    const qrData = authState.remoteSignerRequest
      ? RemoteSignerService.encodePayload(authState.remoteSignerRequest)
      : null;

    return (
      <View style={styles.remoteSignerContainer}>
        <Text style={styles.remoteSignerTitle}>{remoteDisplay.title}</Text>
        <Text style={styles.remoteSignerMessage}>{remoteDisplay.message}</Text>

        {qrData ? (
          <View style={styles.qrWrapper}>
            <AnimatedQRCode
              data={qrData}
              size={180}
              showControls={true}
              showFrameCounter={true}
            />
          </View>
        ) : (
          <View style={styles.loadingQR}>
            <ActivityIndicator size="large" color={theme.colors.primary} />
            <Text style={styles.loadingQRText}>Preparing QR code...</Text>
          </View>
        )}

        {/* Instructions for the signer flow */}
        <View style={styles.remoteSignerInstructions}>
          <View style={styles.instructionStep}>
            <View style={styles.stepNumber}>
              <Text style={styles.stepNumberText}>1</Text>
            </View>
            <Text style={styles.stepText}>
              Scan this QR with your signer device
            </Text>
          </View>
          <View style={styles.instructionStep}>
            <View style={styles.stepNumber}>
              <Text style={styles.stepNumberText}>2</Text>
            </View>
            <Text style={styles.stepText}>Review and sign on the signer</Text>
          </View>
          <View style={styles.instructionStep}>
            <View style={styles.stepNumber}>
              <Text style={styles.stepNumberText}>3</Text>
            </View>
            <Text style={styles.stepText}>
              Tap &quot;Scan Response&quot; below
            </Text>
          </View>
        </View>
      </View>
    );
  };

  const renderContent = () => {
    switch (authState.state) {
      case 'authenticating':
        // Remote signer flow - show QR immediately (no PIN required)
        if (authState.isRemoteSignerFlow) {
          return renderRemoteSignerContent();
        }

        if (authState.isLedgerFlow) {
          // Always show Ledger status flow for Ledger accounts (never PIN/biometric)
          const ledgerDisplay = getLedgerStatusDisplay(authState.ledgerStatus);
          return (
            <View style={styles.ledgerContainer}>
              <Ionicons
                name={ledgerDisplay.icon}
                size={48}
                color={ledgerDisplay.color}
              />
              <Text
                style={[
                  styles.ledgerTitle,
                  authState.ledgerStatus === 'error' && styles.errorTitle,
                ]}
              >
                {ledgerDisplay.title}
              </Text>
              <Text style={styles.ledgerMessage}>{ledgerDisplay.message}</Text>

              {authState.ledgerDevice && (
                <View style={styles.deviceStatusContainer}>
                  <View
                    style={[
                      styles.deviceStatusIndicator,
                      authState.ledgerDevice.connected
                        ? styles.deviceConnected
                        : styles.deviceDisconnected,
                    ]}
                  />
                  <Text style={styles.deviceStatusText}>
                    {authState.ledgerDevice.connected
                      ? `${authState.ledgerDevice.name} connected`
                      : `${authState.ledgerDevice.name} detected`}
                  </Text>
                </View>
              )}
              {(authState.ledgerStatus === 'searching' ||
                authState.ledgerStatus === 'connecting' ||
                authState.ledgerStatus === 'app_required' ||
                authState.ledgerStatus === 'device_locked') && (
                <View style={styles.buttonContainer}>
                  <TouchableOpacity
                    style={[styles.button, styles.cancelButton]}
                    onPress={handleCancel}
                  >
                    <Text style={styles.cancelButtonText}>Cancel</Text>
                  </TouchableOpacity>
                </View>
              )}
            </View>
          );
        }

        // Standard PIN/biometric now uses bottom sheet, so this shouldn't be reached
        // Keep as fallback just in case
        return (
          <>
            {renderCredentialInput()}

            {authState.isLocked && (
              <View style={styles.lockoutContainer}>
                <Text style={styles.lockoutText}>
                  Authentication temporarily locked due to too many failed
                  attempts
                </Text>
              </View>
            )}
          </>
        );

      case 'signing':
        // Remote signer uses the same content rendering for signing state
        if (authState.isRemoteSignerFlow) {
          return renderRemoteSignerContent();
        }

        if (authState.isLedgerFlow) {
          const ledgerDisplay = getLedgerStatusDisplay(authState.ledgerStatus);
          return (
            <View style={styles.processingContainer}>
              {/* Show different activity indicator based on status */}
              {authState.ledgerStatus === 'searching' ||
              authState.ledgerStatus === 'connecting' ? (
                <ActivityIndicator
                  size="large"
                  color={ledgerDisplay.color as any}
                />
              ) : (
                <Ionicons
                  name={ledgerDisplay.icon}
                  size={48}
                  color={ledgerDisplay.color}
                />
              )}
              <Text
                style={[
                  styles.processingTitle,
                  authState.ledgerStatus === 'error' && styles.errorTitle,
                ]}
              >
                {ledgerDisplay.title}
              </Text>
              <Text style={styles.processingMessage}>
                {ledgerDisplay.message}
              </Text>

              {authState.signingProgress &&
                authState.ledgerStatus === 'waiting_confirmation' && (
                  <View style={styles.progressContainer}>
                    <Text style={styles.progressText}>
                      Step {authState.signingProgress.currentStep} of{' '}
                      {authState.signingProgress.totalSteps}
                    </Text>
                  </View>
                )}
            </View>
          );
        }

        return (
          <View style={styles.processingContainer}>
            <ActivityIndicator size="large" color={theme.colors.primary} />
            <Text style={styles.processingTitle}>Signing Transaction</Text>
            <Text style={styles.processingMessage}>
              Please wait while your transaction is being signed...
            </Text>
          </View>
        );

      case 'processing':
        return (
          <View style={styles.processingContainer}>
            <ActivityIndicator size="large" color={theme.colors.primary} />
            <Text style={styles.processingTitle}>Processing Transaction</Text>
            <Text style={styles.processingMessage}>
              Please wait while your transaction is being processed...
            </Text>
          </View>
        );

      case 'completed':
        // A WalletConnect answer is signed here, then returned to the dApp
        // while this stays up: nothing is complete until it gets there.
        if (!pendingResult && request?.walletConnectParams?.sessionBinding) {
          return (
            <View style={styles.processingContainer}>
              <ActivityIndicator size="large" color={theme.colors.primary} />
              <Text style={styles.processingTitle}>Sending to the dApp</Text>
              <Text style={styles.processingMessage}>
                Returning your signature to the dApp…
              </Text>
            </View>
          );
        }
        return (
          <View style={styles.successContainer}>
            <Ionicons
              name={pendingResult ? 'time' : 'checkmark-circle'}
              size={48}
              color={
                pendingResult ? theme.colors.warning : theme.colors.success
              }
            />
            <Text style={styles.successTitle}>
              {pendingResult
                ? PENDING_TRANSACTION_ALERT.title
                : 'Transaction Complete'}
            </Text>
            <Text style={styles.successMessage}>
              {pendingResult
                ? PENDING_TRANSACTION_ALERT.message
                : 'Your transaction has been successfully processed.'}
            </Text>
          </View>
        );

      case 'error':
        return (
          <View style={styles.errorContainer}>
            <Ionicons
              name={
                isUserRejectedError
                  ? 'close-circle'
                  : unsettledAlert
                    ? 'time'
                    : 'alert-circle'
              }
              size={48}
              color={unsettledAlert ? theme.colors.warning : theme.colors.error}
            />
            <Text style={styles.errorTitle}>{getErrorTitle()}</Text>
            <Text style={styles.errorMessage}>{getErrorMessage()}</Text>
          </View>
        );

      default:
        return (
          <View style={styles.processingContainer}>
            <ActivityIndicator size="large" color={theme.colors.primary} />
            <Text style={styles.processingTitle}>Initializing</Text>
            <Text style={styles.processingMessage}>
              Preparing transaction authentication...
            </Text>
          </View>
        );
    }
  };

  const handleCloseAfterError = useCallback(() => {
    userCancelledRef.current = true;
    controller.resetAfterDismiss();
    onCancel();
  }, [controller, onCancel]);

  // WalletConnect's result card is the one result surface: a user rejection
  // closes the modal as a Close tap would, since the modal's own cancelled state
  // would be a second tap. userCancelledRef, set by handleCloseAfterError and by
  // every Cancel path, keeps this to one onCancel.
  const isWalletConnectRequest = !!request?.walletConnectParams?.sessionBinding;
  useEffect(() => {
    if (
      visible &&
      isUserRejectedError &&
      isWalletConnectRequest &&
      !userCancelledRef.current &&
      !hasCalledOnComplete.current
    ) {
      handleCloseAfterError();
    }
  }, [
    visible,
    isUserRejectedError,
    isWalletConnectRequest,
    handleCloseAfterError,
  ]);

  const renderButtons = () => {
    // Remote signer flow buttons
    if (authState.isRemoteSignerFlow) {
      // Show different buttons based on remote signer status
      if (authState.remoteSignerStatus === 'displaying_request') {
        return (
          <View style={styles.buttonContainer}>
            <TouchableOpacity
              style={[styles.button, styles.cancelButton]}
              onPress={handleRemoteSignerCancel}
            >
              <Text style={styles.cancelButtonText}>Cancel</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.button, styles.primaryButton]}
              onPress={handleRemoteSignerScanResponse}
            >
              <Ionicons
                name="scan-outline"
                size={18}
                color={theme.colors.buttonText}
                style={{ marginRight: 6 }}
              />
              <Text style={styles.primaryButtonText}>Scan Response</Text>
            </TouchableOpacity>
          </View>
        );
      }

      if (authState.remoteSignerStatus === 'waiting_signature') {
        return (
          <View style={styles.buttonContainer}>
            <TouchableOpacity
              style={[styles.button, styles.cancelButton]}
              onPress={handleRemoteSignerCancel}
            >
              <Text style={styles.cancelButtonText}>Cancel</Text>
            </TouchableOpacity>
          </View>
        );
      }

      if (authState.remoteSignerStatus === 'error') {
        return (
          <View style={styles.buttonContainer}>
            <TouchableOpacity
              style={[styles.button, styles.cancelButton]}
              onPress={handleRemoteSignerCancel}
            >
              <Text style={styles.cancelButtonText}>Close</Text>
            </TouchableOpacity>
          </View>
        );
      }

      // No buttons during processing
      return null;
    }

    // In 'processing' every entry is signed (and, outside a batch, sent): the
    // device is no longer needed, so nothing is left to cancel or retry,
    // whatever it reports.
    if (authState.state === 'processing') {
      return null;
    }

    if (authState.state === 'signing') {
      if (
        authState.isLedgerFlow &&
        (request?.type === 'batch_transaction' ||
          authState.ledgerStatus === 'error' ||
          authState.ledgerStatus === 'app_required')
      ) {
        return (
          <View style={styles.buttonContainer}>
            <TouchableOpacity
              style={[styles.button, styles.cancelButton]}
              onPress={handleCancel}
            >
              <Text style={styles.cancelButtonText}>Cancel</Text>
            </TouchableOpacity>
            {authState.ledgerStatus === 'error' && (
              <TouchableOpacity
                style={[styles.button, styles.retryButton]}
                onPress={handleLedgerRetry}
              >
                <Text style={styles.retryButtonText}>Try Again</Text>
              </TouchableOpacity>
            )}
          </View>
        );
      }

      // No buttons otherwise while signing
      return null;
    }

    if (authState.state === 'completed') {
      return null;
    }

    if (authState.state === 'error') {
      return (
        <View style={styles.buttonContainer}>
          <TouchableOpacity
            style={[styles.button, styles.cancelButton]}
            onPress={handleCloseAfterError}
          >
            <Text style={styles.cancelButtonText}>
              {isUserRejectedError ? 'Close' : 'Dismiss'}
            </Text>
          </TouchableOpacity>
        </View>
      );
    }

    // Default cancel button for authentication states
    // Suppress when Ledger-specific cancel is already shown in content
    if (
      authState.state === 'authenticating' &&
      authState.isLedgerFlow &&
      (authState.ledgerStatus === 'searching' ||
        authState.ledgerStatus === 'connecting' ||
        authState.ledgerStatus === 'app_required' ||
        authState.ledgerStatus === 'device_locked')
    ) {
      return null;
    }

    return (
      <View style={styles.buttonContainer}>
        <TouchableOpacity
          style={[styles.button, styles.cancelButton]}
          onPress={handleCancel}
        >
          <Text style={styles.cancelButtonText}>Cancel</Text>
        </TouchableOpacity>
      </View>
    );
  };

  // Use bottom sheet style for standard PIN/biometric auth, centered modal for other flows
  const useBottomSheet =
    authState.state === 'authenticating' &&
    !authState.isLedgerFlow &&
    !authState.isRemoteSignerFlow;

  return (
    <Modal
      visible={visible && !covered}
      transparent
      animationType={useBottomSheet ? 'slide' : 'fade'}
      onRequestClose={() => {
        // Only allow closing if not processing
        if (
          authState.state !== 'processing' &&
          (authState.state !== 'signing' ||
            (authState.isLedgerFlow &&
              (request?.type === 'batch_transaction' ||
                authState.ledgerStatus === 'error' ||
                authState.ledgerStatus === 'app_required')))
        ) {
          userCancelledRef.current = true; // Mark as cancelled even if closed via system
          handleCancel();
        }
      }}
    >
      <KeyboardAvoidingView
        style={useBottomSheet ? styles.bottomSheetOverlay : styles.overlay}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        enabled={isPassphrase}
      >
        <View
          style={useBottomSheet ? styles.bottomSheetContainer : styles.modal}
        >
          {useBottomSheet ? (
            // Bottom sheet header for PIN entry
            <>
              <View
                style={[
                  styles.bottomSheetHeader,
                  enlarged && styles.bottomSheetHeaderWrapped,
                ]}
              >
                <TouchableOpacity
                  style={styles.bottomSheetCancelButton}
                  onPress={handleCancel}
                >
                  <Text style={styles.bottomSheetCancelText}>Cancel</Text>
                </TouchableOpacity>
                <WholeWordText
                  style={[
                    styles.bottomSheetTitle,
                    enlarged && styles.bottomSheetTitleEnlarged,
                  ]}
                  {...(!enlarged && { ...FIT_ONE_LINE, minimumFontScale: 0.8 })}
                  accessibilityRole="header"
                >
                  Authenticate
                </WholeWordText>
                {!enlarged && <View style={styles.bottomSheetPlaceholder} />}
              </View>
              {/* Scrolls so very large text on a short window never pushes the sheet's top off screen. */}
              <ScrollView
                ref={scrollRef}
                onLayout={showPassphraseForm}
                style={styles.bottomSheetScroll}
                contentContainerStyle={styles.bottomSheetContent}
                keyboardShouldPersistTaps="handled"
                bounces={false}
                alwaysBounceVertical={false}
              >
                <View style={styles.bottomSheetIconContainer}>
                  <Ionicons
                    name="lock-closed-outline"
                    size={36}
                    color={theme.colors.primaryDark}
                  />
                </View>
                <WholeWordText style={styles.bottomSheetMessage}>
                  {message}
                </WholeWordText>
                {isVerifying && (
                  <ActivityIndicator
                    size="small"
                    color={theme.colors.primary}
                    style={styles.verifying}
                  />
                )}
                {authState.isLocked ? (
                  <WholeWordText style={styles.bottomSheetError}>
                    Too many attempts. Try again in 30 seconds.
                  </WholeWordText>
                ) : authState.pinUnreadable ? (
                  <WholeWordText style={styles.bottomSheetError}>
                    {pinUnreadableText(secretNoun)}
                  </WholeWordText>
                ) : authState.pinAttempts > 0 ? (
                  <WholeWordText style={styles.bottomSheetError}>
                    Incorrect {secretNoun}.{' '}
                    {authState.maxPinAttempts - authState.pinAttempts} attempts
                    remaining.
                  </WholeWordText>
                ) : null}
                {renderCredentialInput()}
              </ScrollView>
            </>
          ) : (
            // Original centered modal for Ledger, Remote Signer, and other states
            <>
              {!authState.isRemoteSignerFlow && (
                <View style={styles.header}>
                  <Ionicons
                    name="shield-checkmark"
                    size={32}
                    color={theme.colors.primary}
                  />
                  <Text style={styles.title}>{title}</Text>
                  <Text style={styles.message}>{message}</Text>
                </View>
              )}

              <ScrollView
                style={styles.content}
                contentContainerStyle={styles.contentContainer}
                showsVerticalScrollIndicator={true}
                keyboardShouldPersistTaps="handled"
              >
                {renderContent()}
              </ScrollView>

              {renderButtons()}

              {authState.pinAttempts > 0 &&
                authState.state === 'authenticating' && (
                  <Text style={styles.attemptsText}>
                    Failed attempts: {authState.pinAttempts}/
                    {authState.maxPinAttempts}
                  </Text>
                )}
            </>
          )}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    ...pinStyles(theme),
    overlay: {
      flex: 1,
      backgroundColor: theme.colors.overlay,
      justifyContent: 'center',
      alignItems: 'center',
      paddingHorizontal: theme.spacing.lg,
    },
    modal: {
      backgroundColor: theme.colors.modalBackground,
      borderRadius: theme.borderRadius.xl,
      padding: theme.spacing.lg,
      width: '100%',
      maxWidth: 400,
      maxHeight: '90%',
      ...theme.shadows.lg,
    },
    header: {
      alignItems: 'center',
      marginBottom: theme.spacing.xl,
    },
    title: {
      fontSize: 18,
      fontWeight: '600',
      color: theme.colors.text,
      marginTop: theme.spacing.md,
      marginBottom: theme.spacing.sm,
      textAlign: 'center',
    },
    message: {
      fontSize: 14,
      color: theme.colors.textSecondary,
      textAlign: 'center',
      lineHeight: 20,
    },
    content: {
      flexGrow: 1,
      flexShrink: 1,
    },
    contentContainer: {
      minHeight: 200,
      justifyContent: 'center',
      paddingBottom: theme.spacing.md,
    },

    // Bottom sheet styles (for PIN entry)
    bottomSheetOverlay: {
      flex: 1,
      backgroundColor: scrims.medium,
      justifyContent: 'flex-end',
    },
    bottomSheetContainer: {
      ...columnStyle,
      maxHeight: '90%',
      backgroundColor: theme.glassLevels[3].fill,
      borderColor: theme.glassLevels[3].border,
      borderWidth: 1,
      borderTopLeftRadius: theme.borderRadius.xxl,
      borderTopRightRadius: theme.borderRadius.xxl,
      ...theme.shadows.lg,
      paddingBottom: Platform.OS === 'ios' ? 34 : 20,
    },
    bottomSheetHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: 16,
      paddingTop: 16,
      paddingBottom: 12,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.colors.border,
    },
    // Give the enlarged title its own line so Cancel cannot squeeze it.
    bottomSheetHeaderWrapped: {
      flexWrap: 'wrap',
      rowGap: theme.spacing.xs,
    },
    bottomSheetCancelButton: {
      minWidth: 44,
      minHeight: 44,
      justifyContent: 'center',
      paddingHorizontal: theme.spacing.sm,
    },
    bottomSheetCancelText: {
      ...theme.typography.body,
      color: theme.colors.primaryDark,
    },
    // ROW_ITEM, not flex: 1, so the title gives back its full-row width when the
    // text size goes back down with the sheet open.
    bottomSheetTitle: {
      ...ROW_ITEM,
      minWidth: 0,
      textAlign: 'center',
      marginHorizontal: theme.spacing.xs,
      fontSize: 17,
      fontWeight: '600',
      color: theme.colors.text,
    },
    bottomSheetTitleEnlarged: {
      flexGrow: 0,
      width: '100%',
      marginHorizontal: 0,
    },
    bottomSheetPlaceholder: {
      width: 60,
    },
    bottomSheetScroll: {
      flexGrow: 0,
      flexShrink: 1,
    },
    bottomSheetContent: {
      alignItems: 'center',
      paddingTop: 12,
      paddingHorizontal: 20,
    },
    bottomSheetIconContainer: {
      width: 60,
      height: 60,
      borderRadius: theme.borderRadius.xl,
      backgroundColor: theme.glassLevels[2].fill,
      justifyContent: 'center',
      alignItems: 'center',
      marginBottom: 10,
    },
    bottomSheetMessage: {
      fontSize: 18,
      fontWeight: '600',
      color: theme.colors.text,
      marginBottom: 12,
      textAlign: 'center',
    },
    bottomSheetError: {
      fontSize: 14,
      color: theme.colors.error,
      textAlign: 'center',
      marginBottom: 10,
    },
    verifying: {
      marginBottom: 8,
    },

    // PIN dots (shared style)
    pinDots: {
      flexDirection: 'row',
      gap: 20,
      marginBottom: 12,
    },

    // Passphrase entry (shared style)
    passphraseContainer: {
      width: '100%',
      maxWidth: 300,
      alignSelf: 'center',
      gap: theme.spacing.md,
    },
    passphraseInput: {
      borderWidth: 1,
      borderColor: theme.colors.border,
      borderRadius: theme.borderRadius.lg,
      paddingHorizontal: theme.spacing.lg,
      paddingVertical: theme.spacing.md,
      fontSize: 18,
      color: theme.colors.text,
      backgroundColor: theme.glassLevels[1].fill,
    },
    passphraseActions: {
      flexDirection: 'row',
      gap: theme.spacing.md,
    },
    passphraseSubmit: {
      flex: 1,
      backgroundColor: theme.colors.primary,
      borderRadius: theme.borderRadius.lg,
      paddingVertical: theme.spacing.md,
      alignItems: 'center',
      justifyContent: 'center',
    },
    passphraseSubmitDisabled: {
      opacity: 0.5,
    },
    passphraseSubmitText: {
      color: theme.colors.buttonText,
      fontSize: 16,
      fontWeight: '600',
    },
    passphraseBiometric: {
      minWidth: 56,
      minHeight: 44,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: theme.borderRadius.lg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.glassLevels[2].border,
      backgroundColor: theme.glassLevels[2].fill,
    },

    numberTextDisabled: {
      color: theme.colors.textMuted,
    },

    // States
    processingContainer: {
      alignItems: 'center',
      paddingVertical: theme.spacing.xl,
    },
    processingTitle: {
      fontSize: 18,
      fontWeight: '600',
      color: theme.colors.primary,
      marginTop: theme.spacing.lg,
      marginBottom: theme.spacing.sm,
      textAlign: 'center',
    },
    processingMessage: {
      fontSize: 14,
      color: theme.colors.textSecondary,
      textAlign: 'center',
      lineHeight: 20,
    },

    // Ledger
    ledgerContainer: {
      alignItems: 'center',
      paddingVertical: theme.spacing.xl,
    },
    ledgerTitle: {
      fontSize: 18,
      fontWeight: '600',
      color: theme.colors.primary,
      marginTop: theme.spacing.lg,
      marginBottom: theme.spacing.sm,
      textAlign: 'center',
    },
    ledgerMessage: {
      fontSize: 14,
      color: theme.colors.textSecondary,
      textAlign: 'center',
      lineHeight: 20,
    },
    deviceStatusContainer: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.spacing.sm,
      marginTop: theme.spacing.md,
      paddingHorizontal: theme.spacing.md,
      paddingVertical: theme.spacing.sm,
      backgroundColor: theme.colors.surface,
      borderRadius: theme.borderRadius.md,
    },
    deviceStatusIndicator: {
      width: 8,
      height: 8,
      borderRadius: 4,
    },
    deviceConnected: {
      backgroundColor: theme.colors.success,
    },
    deviceDisconnected: {
      backgroundColor: theme.colors.warning,
    },
    deviceStatusText: {
      fontSize: 12,
      color: theme.colors.textSecondary,
    },
    progressContainer: {
      marginTop: theme.spacing.md,
      padding: theme.spacing.md,
      backgroundColor: theme.colors.surface,
      borderRadius: theme.borderRadius.md,
    },
    progressText: {
      fontSize: 12,
      color: theme.colors.textSecondary,
      textAlign: 'center',
    },

    // Success
    successContainer: {
      alignItems: 'center',
      paddingVertical: theme.spacing.xl,
    },
    successTitle: {
      fontSize: 18,
      fontWeight: '600',
      color: theme.colors.success,
      marginTop: theme.spacing.lg,
      marginBottom: theme.spacing.sm,
      textAlign: 'center',
    },
    successMessage: {
      fontSize: 14,
      color: theme.colors.textSecondary,
      textAlign: 'center',
      lineHeight: 20,
    },

    // Error
    errorContainer: {
      alignItems: 'center',
      paddingVertical: theme.spacing.xl,
    },
    errorTitle: {
      fontSize: 18,
      fontWeight: '600',
      color: theme.colors.error,
      marginTop: theme.spacing.lg,
      marginBottom: theme.spacing.sm,
      textAlign: 'center',
    },
    errorMessage: {
      fontSize: 14,
      color: theme.colors.textSecondary,
      textAlign: 'center',
      lineHeight: 20,
    },

    // Lockout
    lockoutContainer: {
      marginBottom: theme.spacing.lg,
      paddingHorizontal: theme.spacing.sm,
    },
    lockoutText: {
      fontSize: 12,
      color: theme.colors.error,
      textAlign: 'center',
      lineHeight: 16,
    },

    // Buttons
    buttonContainer: {
      marginTop: theme.spacing.lg,
      flexDirection: 'row',
      gap: theme.spacing.md,
    },
    button: {
      flex: 1,
      paddingVertical: theme.spacing.lg,
      borderRadius: theme.borderRadius.lg,
      alignItems: 'center',
    },
    cancelButton: {
      backgroundColor: theme.colors.surface,
      borderWidth: 1,
      borderColor: theme.colors.border,
    },
    cancelButtonText: {
      color: theme.colors.textSecondary,
      fontSize: 16,
      fontWeight: '600',
    },
    retryButton: {
      backgroundColor: theme.colors.primary,
    },
    retryButtonText: {
      color: theme.colors.buttonText,
      fontSize: 16,
      fontWeight: '600',
    },
    primaryButton: {
      backgroundColor: theme.colors.primary,
      flexDirection: 'row',
      justifyContent: 'center',
    },
    primaryButtonText: {
      color: theme.colors.buttonText,
      fontSize: 16,
      fontWeight: '600',
    },

    // Attempts
    attemptsText: {
      fontSize: 12,
      color: theme.colors.error,
      textAlign: 'center',
      marginTop: theme.spacing.sm,
    },

    // Remote signer styles
    remoteSignerContainer: {
      alignItems: 'center',
      paddingVertical: theme.spacing.md,
    },
    remoteSignerTitle: {
      fontSize: 18,
      fontWeight: '600',
      color: theme.colors.text,
      marginBottom: theme.spacing.xs,
      textAlign: 'center',
    },
    remoteSignerMessage: {
      fontSize: 14,
      color: theme.colors.textSecondary,
      textAlign: 'center',
      lineHeight: 20,
      marginBottom: theme.spacing.md,
      paddingHorizontal: theme.spacing.sm,
    },
    qrWrapper: {
      alignItems: 'center',
      marginVertical: theme.spacing.md,
    },
    loadingQR: {
      alignItems: 'center',
      justifyContent: 'center',
      height: 200,
      gap: theme.spacing.md,
    },
    loadingQRText: {
      fontSize: 14,
      color: theme.colors.textSecondary,
    },
    remoteSignerInstructions: {
      width: '100%',
      marginTop: theme.spacing.md,
      paddingHorizontal: theme.spacing.sm,
    },
    instructionStep: {
      flexDirection: 'row',
      alignItems: 'center',
      marginBottom: theme.spacing.sm,
    },
    stepNumber: {
      width: 22,
      height: 22,
      borderRadius: 11,
      backgroundColor: theme.colors.primary,
      justifyContent: 'center',
      alignItems: 'center',
      marginRight: theme.spacing.sm,
    },
    stepNumberText: {
      fontSize: 12,
      fontWeight: '600',
      color: theme.colors.buttonText,
    },
    stepText: {
      flex: 1,
      fontSize: 13,
      color: theme.colors.text,
    },
    scannerContainer: {
      width: '100%',
      height: 450,
      borderRadius: theme.borderRadius.lg,
      overflow: 'hidden',
      marginVertical: theme.spacing.md,
    },
  });
