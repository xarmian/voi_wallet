import { useTabBarLayout } from '@/components/navigation/TabBarInsets';
/**
 * Sign Request Scanner Screen (Signer Mode)
 *
 * This screen allows the signer device to scan a QR code containing
 * a transaction signing request from the wallet device.
 */

import { NFTBackground } from '@/components/common/NFTBackground';
import { GlassSurface } from '@/components/common/GlassSurface';
import { SignerHeaderFrame } from '@/components/remoteSigner/SignerHeaderFrame';
import React, { useState, useEffect, useRef, useCallback } from 'react';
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
import { Camera } from 'expo-camera';
import { jsQR } from '@/utils/jsqrLoader';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { useTheme } from '@/contexts/ThemeContext';
import { Theme, scrims } from '@/constants/themes';
import { useRemoteSignerStore } from '@/store/remoteSignerStore';
import { useWalletStore } from '@/store/walletStore';
import { RemoteSignerService } from '@/services/remoteSigner';
import { isRemoteSignerRequest } from '@/types/remoteSigner';
import { getFromClipboard } from '@/utils/clipboard';
import { filterOwnKeyAccounts } from '@/services/wallet/ownKeyCustody';
import { AnimatedQRScanner } from '@/components/remoteSigner';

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

export default function SignRequestScannerScreen() {
  const tabBar = useTabBarLayout();
  const { theme } = useTheme();
  const styles = useThemedStyles(createStyles);
  const navigation = useNavigation<any>();

  const accounts = useWalletStore((state) => state.wallet?.accounts ?? []);
  const validateRequest = useRemoteSignerStore(
    (state) => state.validateRequest
  );
  const setPendingRequest = useRemoteSignerStore(
    (state) => state.setPendingRequest
  );

  const [isProcessing, setIsProcessing] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    if (Platform.OS !== 'web') {
      requestCameraPermission();
    }
  }, []);

  const requestCameraPermission = async () => {
    try {
      await Camera.requestCameraPermissionsAsync();
    } catch (error) {
      console.error('Camera permission error:', error);
    }
  };

  const processQRData = useCallback(
    async (data: string) => {
      // This screen stays mounted under the ones it opens; a scan counts only
      // while it is the focused screen.
      if (!navigation.isFocused()) return;
      if (isProcessing) return;
      setIsProcessing(true);

      try {
        // Decode the payload
        const payload = RemoteSignerService.decodePayload(data);

        // Verify it's a signing request
        if (!isRemoteSignerRequest(payload)) {
          showAlert(
            'Invalid QR Code',
            'This QR code is not a transaction signing request.'
          );
          setIsProcessing(false);
          return;
        }

        // Validate the request (timestamp, duplicate check, etc.)
        const validation = validateRequest(payload);
        if (!validation.valid) {
          showAlert(
            'Invalid Request',
            validation.error || 'Request validation failed'
          );
          setIsProcessing(false);
          return;
        }

        // Check if we have the keys for all signers. TASK-425 U2: probed now,
        // so a REKEYED account that kept its own key counts.
        const signableAddresses = new Set(
          (await filterOwnKeyAccounts(accounts)).map((acc) => acc.address)
        );
        const missingSigners: string[] = [];
        for (const txn of payload.txns) {
          const signerAddr = txn.a || txn.s; // Use auth address if provided
          if (!signableAddresses.has(signerAddr)) {
            missingSigners.push(signerAddr);
          }
        }

        if (missingSigners.length > 0) {
          showAlert(
            'Missing Keys',
            `This device does not have the signing keys for:\n${missingSigners.slice(0, 3).join('\n')}${missingSigners.length > 3 ? `\n...and ${missingSigners.length - 3} more` : ''}`
          );
          setIsProcessing(false);
          return;
        }

        // Focus may have moved during the key lookup
        if (!navigation.isFocused()) return;

        // All validations passed - set as pending and navigate to review
        setPendingRequest(payload);
        navigation.navigate('RemoteSignerTransactionReview', {
          request: payload,
        });
      } catch (error) {
        console.error('Failed to process QR data:', error);
        showAlert(
          'Invalid QR Code',
          'Could not read the QR code. Make sure you are scanning a transaction signing request.'
        );
      } finally {
        setIsProcessing(false);
      }
    },
    [isProcessing, validateRequest, accounts, setPendingRequest, navigation]
  );

  const handlePasteFromClipboard = async () => {
    try {
      const text = await getFromClipboard();
      if (text) {
        processQRData(text.trim());
      }
    } catch {
      showAlert('Error', 'Failed to read from clipboard');
    }
  };

  // Web file input handler
  const handleFileSelect = async (
    event: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = event.target.files?.[0];
    if (!file) return;

    try {
      const image = new Image();
      const reader = new FileReader();

      reader.onload = (e) => {
        image.onload = () => {
          const canvas = canvasRef.current;
          if (!canvas) return;

          canvas.width = image.width;
          canvas.height = image.height;
          const ctx = canvas.getContext('2d');
          if (!ctx) return;

          ctx.drawImage(image, 0, 0);
          const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);

          // Web-only path (this whole handler is DOM-bound and reachable only
          // behind the `Platform.OS === 'web'` guards at :53 and in the render
          // switch below). On native `jsQR` is `null` — jsqr is not bundled
          // there (TASK-210) — so the optional call yields `undefined` and
          // falls through to the "no QR code found" branch rather than
          // throwing.
          const code = jsQR?.(
            imageData.data,
            imageData.width,
            imageData.height
          );
          if (code?.data) {
            processQRData(code.data);
          } else {
            showAlert(
              'No QR Code Found',
              'Could not find a QR code in the selected image.'
            );
          }
        };
        image.src = e.target?.result as string;
      };
      reader.readAsDataURL(file);
    } catch {
      showAlert('Error', 'Failed to process the image file.');
    }
  };

  // Render web UI
  const renderWebUI = () => (
    <View style={styles.webContainer}>
      <GlassSurface level={2} style={styles.webContent}>
        <Ionicons name="scan-outline" size={64} color={theme.colors.primary} />
        <Text style={styles.webTitle}>Scan Signing Request</Text>
        <Text style={styles.webDescription}>
          Upload an image of the QR code from your wallet device, or paste the
          request data from clipboard.
        </Text>

        <TouchableOpacity
          style={styles.webButton}
          onPress={() => fileInputRef.current?.click()}
        >
          <Ionicons
            name="image-outline"
            size={20}
            color={theme.colors.buttonText}
          />
          <Text style={styles.webButtonText}>Upload QR Image</Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.webButton, styles.webButtonSecondary]}
          onPress={handlePasteFromClipboard}
        >
          <Ionicons
            name="clipboard-outline"
            size={20}
            color={theme.colors.primary}
          />
          <Text style={[styles.webButtonText, styles.webButtonTextSecondary]}>
            Paste from Clipboard
          </Text>
        </TouchableOpacity>

        <input
          ref={fileInputRef as any}
          type="file"
          accept="image/*"
          onChange={handleFileSelect as any}
          style={{ display: 'none' }}
        />
        <canvas ref={canvasRef as any} style={{ display: 'none' }} />
      </GlassSurface>
    </View>
  );

  // Handle scan from AnimatedQRScanner (supports both static and animated QR)
  const handleAnimatedScan = useCallback(
    (data: string) => {
      if (isProcessing) return;
      processQRData(data);
    },
    [isProcessing, processQRData]
  );

  const handleScanError = useCallback((error: string) => {
    showAlert('Scan Error', error);
  }, []);

  // Render camera UI using AnimatedQRScanner
  const renderCameraUI = () => {
    return (
      <View style={styles.cameraContainer}>
        <AnimatedQRScanner
          onScan={handleAnimatedScan}
          onError={handleScanError}
          instructionsText="Scan the transaction QR code from your wallet device"
          showProgress={true}
        />
      </View>
    );
  };

  return (
    <NFTBackground>
      <SafeAreaView
        style={[styles.container, tabBar.aboveBar]}
        edges={tabBar.safeEdges}
      >
        {/* Header */}
        <SignerHeaderFrame>
          <TouchableOpacity
            style={styles.backButton}
            onPress={() => navigation.goBack()}
            accessibilityRole="button"
            accessibilityLabel="Go back"
          >
            <Ionicons name="arrow-back" size={24} color={theme.colors.text} />
          </TouchableOpacity>
          <Text style={styles.title}>Scan Request</Text>
          <View style={styles.placeholder} />
        </SignerHeaderFrame>

        {/* Content */}
        {Platform.OS === 'web' ? renderWebUI() : renderCameraUI()}

        {/* Processing indicator */}
        {isProcessing && (
          <View style={styles.processingOverlay}>
            <ActivityIndicator size="large" color={theme.colors.buttonText} />
            <Text style={styles.processingText}>Processing request...</Text>
          </View>
        )}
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
    cameraContainer: {
      flex: 1,
    },
    webContainer: {
      flex: 1,
      justifyContent: 'center',
      alignItems: 'center',
      padding: 16,
    },
    webContent: {
      alignItems: 'center',
      maxWidth: 400,
      borderRadius: theme.borderRadius.xl,
      padding: 20,
      width: '100%',
    },
    webTitle: {
      fontSize: 24,
      fontWeight: '600',
      color: theme.colors.text,
      marginTop: theme.spacing.lg,
      marginBottom: theme.spacing.sm,
      textAlign: 'center',
      flexShrink: 1,
    },
    webDescription: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
      textAlign: 'center',
      marginBottom: theme.spacing.xl,
      lineHeight: 24,
    },
    webButton: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.colors.primary,
      paddingVertical: theme.spacing.md,
      paddingHorizontal: 16,
      borderRadius: theme.borderRadius.lg,
      marginBottom: theme.spacing.md,
      width: '100%',
      gap: theme.spacing.sm,
      minHeight: 48,
      borderWidth: 1,
      borderColor: theme.colors.glassBorder,
    },
    webButtonSecondary: {
      backgroundColor: theme.glassLevels[1].fill,
      borderWidth: 1,
      borderColor: theme.colors.primaryDark,
    },
    webButtonText: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      color: theme.colors.buttonText,
      textAlign: 'center',
      flexShrink: 1,
    },
    webButtonTextSecondary: {
      color: theme.colors.primaryDark,
    },
    processingOverlay: {
      ...StyleSheet.absoluteFill,
      backgroundColor: scrims.heavy,
      justifyContent: 'center',
      alignItems: 'center',
    },
    processingText: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.buttonText,
      marginTop: theme.spacing.md,
    },
  });
