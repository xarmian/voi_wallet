import { NFTBackground } from '@/components/common/NFTBackground';
import { GlassSurface } from '@/components/common/GlassSurface';
import { redactError } from '@/utils/logRedaction';
import { useCoverPaused } from '@/hooks/useCoverPaused';
import { isCovered } from '@/utils/lockCover';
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
import { useFocusEffect } from '@react-navigation/native';
import { Ionicons } from '@/components/common/Ionicons';
import { DeepLinkService } from '@/services/deeplink';
import { isWalletConnectUri } from '@/services/walletconnect/utils';
import { isArc0090Uri } from '@/utils/arc0090Uri';
import { parseArc0300AccountImportUri } from '@/utils/arc0300';
import algosdk from 'algosdk';
import { useTheme } from '@/contexts/ThemeContext';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { Theme, scrims } from '@/constants/themes';
import { getFromClipboard } from '@/utils/clipboard';
import { jsQR } from '@/utils/jsqrLoader';
import { CameraView, Camera } from 'expo-camera';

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

interface Props {
  onClose: () => void;
  onSuccess?: (uri: string) => void;
  /**
   * When the scanner was opened to fill in a recipient, an ARC-0090 link that
   * carries only an address (`algorand://ADDR`, `voi://ADDR`,
   * `perawallet://ADDR`) is handed to `onSuccess` as that address instead of
   * opening a new payment request.
   */
  handBackAddressLinks?: boolean;
}

// An ARC-0090 link with an address and nothing else: no path, no query.
const ADDRESS_ONLY_LINK =
  /^(?:algorand|voi|perawallet):\/\/([A-Za-z2-7]{58})\/?$/i;

export default function QRScanner({
  onClose,
  onSuccess,
  handBackAddressLinks = false,
}: Props) {
  const [hasPermission, setHasPermission] = useState<boolean | null>(() =>
    Platform.OS === 'web' ? true : null
  );
  const [scanned, setScanned] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [isCapturing, setIsCapturing] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const { theme } = useTheme();
  const styles = useThemedStyles(createStyles);

  const requestCameraPermission = async () => {
    const { status } = await Camera.requestCameraPermissionsAsync();
    setHasPermission(status === 'granted');
  };

  const covered = useCoverPaused();
  const wasCovered = useRef(covered);
  const scanInFlight = useRef(false);
  // A code the scanner just declined to act on. The camera keeps reporting
  // the code it is pointed at, so without this the same alert or screen would
  // come straight back. Ignore it until the camera reads a different code,
  // and keep it across a refocus because a declined code's own error screen
  // returns focus to the scanner.
  const lastRejectedScan = useRef<string | null>(null);
  useEffect(() => {
    if (wasCovered.current && !covered && !scanInFlight.current) {
      setScanned(false);
      setIsProcessing(false);
    }
    wasCovered.current = covered;
  }, [covered]);

  useEffect(() => {
    // Only request camera permission on native platforms
    if (Platform.OS !== 'web') {
      void Camera.requestCameraPermissionsAsync().then(({ status }) => {
        setHasPermission(status === 'granted');
      });
    }
  }, []);

  // Scan QR code from image data using jsQR. Web-only: every caller is behind
  // a `Platform.OS === 'web'` guard (see `handleScreenCapture` below), and on
  // native `jsQR` is `null` because jsqr is not bundled there (TASK-210) —
  // native scanning goes through expo-camera's `onBarcodeScanned`. The
  // optional call therefore yields `undefined`, handled as "no QR code found".
  const scanQRFromImageData = useCallback(
    (imageData: ImageData): string | null => {
      try {
        const code = jsQR?.(imageData.data, imageData.width, imageData.height);
        return code?.data || null;
      } catch (e) {
        console.error('jsQR error:', redactError(e));
        return null;
      }
    },
    []
  );

  // Web: Handle screen capture
  const handleScreenCapture = async () => {
    if (Platform.OS !== 'web' || isProcessing || isCapturing) return;

    setIsCapturing(true);

    try {
      // Request screen capture
      const stream = await (navigator.mediaDevices as any).getDisplayMedia({
        video: { cursor: 'never' },
        audio: false,
      });

      // Create video element to capture frame
      const video = document.createElement('video');
      video.srcObject = stream;
      await video.play();

      // Wait a moment for video to be ready
      await new Promise((resolve) => setTimeout(resolve, 100));

      // Create canvas and draw video frame
      const canvas = document.createElement('canvas');
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      const ctx = canvas.getContext('2d');

      if (!ctx) {
        throw new Error('Could not get canvas context');
      }

      ctx.drawImage(video, 0, 0);

      // Stop the stream
      stream.getTracks().forEach((track: MediaStreamTrack) => track.stop());

      // Get image data and scan for QR code
      const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const qrData = scanQRFromImageData(imageData);

      if (qrData) {
        await handleBarCodeScanned({ type: 'qr', data: qrData });
      } else {
        showAlert(
          'No QR Code Found',
          'Could not find a QR code in the captured screen. Please make sure the QR code is visible and try again.',
          [{ text: 'OK' }]
        );
      }
    } catch (error: any) {
      // User cancelled or error occurred
      if (error.name !== 'NotAllowedError' && error.name !== 'AbortError') {
        console.error('Screen capture error:', redactError(error));
        showAlert(
          'Capture Error',
          'Failed to capture screen. Please try again.',
          [{ text: 'OK' }]
        );
      }
    } finally {
      setIsCapturing(false);
    }
  };

  // Web: Handle file upload
  const handleFileUpload = async (
    event: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = event.target.files?.[0];
    if (!file || isProcessing) return;

    setIsProcessing(true);

    try {
      const img = new Image();
      const reader = new FileReader();

      const qrData = await new Promise<string | null>((resolve, reject) => {
        reader.onload = (e) => {
          img.onload = () => {
            const canvas = document.createElement('canvas');
            canvas.width = img.width;
            canvas.height = img.height;
            const ctx = canvas.getContext('2d');

            if (!ctx) {
              reject(new Error('Could not get canvas context'));
              return;
            }

            ctx.drawImage(img, 0, 0);
            const imageData = ctx.getImageData(
              0,
              0,
              canvas.width,
              canvas.height
            );
            const data = scanQRFromImageData(imageData);
            resolve(data);
          };
          img.onerror = () => reject(new Error('Failed to load image'));
          img.src = e.target?.result as string;
        };
        reader.onerror = () => reject(new Error('Failed to read file'));
        reader.readAsDataURL(file);
      });

      // Reset file input
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }

      if (qrData) {
        await handleBarCodeScanned({ type: 'qr', data: qrData });
      } else {
        showAlert(
          'No QR Code Found',
          'Could not find a QR code in the uploaded image. Please try a different image.',
          [{ text: 'OK' }]
        );
        setIsProcessing(false);
      }
    } catch (error) {
      console.error('File upload error:', redactError(error));
      showAlert(
        'Upload Error',
        'Failed to process the uploaded image. Please try again.',
        [{ text: 'OK' }]
      );
      setIsProcessing(false);
      // Reset file input
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  // Web: Trigger file input click
  const triggerFileUpload = () => {
    if (fileInputRef.current && !isProcessing) {
      fileInputRef.current.click();
    }
  };

  // Rearm scanning on focus while keeping the last declined code.
  useFocusEffect(
    React.useCallback(() => {
      setScanned(false);
      setIsProcessing(false);
    }, [])
  );

  const handleBarCodeScanned = async ({
    type,
    data,
  }: {
    type: string;
    data: string;
  }) => {
    if (scanInFlight.current || scanned || isProcessing) {
      return;
    }

    scanInFlight.current = true;
    setScanned(true);
    setIsProcessing(true);

    const rawValue = typeof data === 'string' ? data.trim() : '';
    if (!rawValue) {
      scanInFlight.current = false;
      setScanned(false);
      setIsProcessing(false);
      lastRejectedScan.current = rawValue;
      showAlert(
        'QR Code Error',
        'QR code data is empty. Please try scanning again.',
        [
          {
            text: 'Try Again',
            onPress: () => {
              setScanned(false);
              setIsProcessing(false);
            },
          },
          { text: 'Cancel', style: 'cancel', onPress: onClose },
        ]
      );
      return;
    }

    try {
      const arcImportResult = parseArc0300AccountImportUri(rawValue);
      if (arcImportResult) {
        lastRejectedScan.current = rawValue;
        showAlert(
          'Account Import QR Code',
          'This is an account import QR code. Please use the Account Import feature from Settings → Import Account → QR Code to import accounts.',
          [
            {
              text: 'OK',
              onPress: () => {
                setScanned(false);
                setIsProcessing(false);
              },
            },
          ]
        );
        return;
      }

      const addressOnly = handBackAddressLinks
        ? ADDRESS_ONLY_LINK.exec(rawValue)
        : null;
      const linkAddress = addressOnly
        ? resolveAlgorandAddress(addressOnly[1])
        : null;

      if (isWalletConnectUri(rawValue)) {
        await handleWalletConnectUri(rawValue);
      } else if (linkAddress) {
        // A recipient for the screen that opened the scanner, not a request.
        await onSuccess?.(linkAddress);
      } else if (isArc0090Uri(rawValue)) {
        // Handle ARC-0090 URIs (algorand://, voi://, perawallet://)
        // This includes payment, keyreg, appl, and query URIs
        await handleArc0090Uri(rawValue);
      } else {
        // Try to handle as a regular URL or address
        await handleGenericUri(rawValue);
      }
    } catch (error) {
      // Ensure we always show a user-friendly error message
      let errorMessage = 'Failed to process QR code. Please try again.';
      if (error instanceof Error) {
        errorMessage = error.message;
      }

      lastRejectedScan.current = rawValue;
      showAlert('QR Code Error', errorMessage, [
        {
          text: 'Try Again',
          onPress: () => {
            setScanned(false);
            setIsProcessing(false);
          },
        },
        { text: 'Cancel', style: 'cancel', onPress: onClose },
      ]);
    } finally {
      scanInFlight.current = false;
    }
  };

  // The native callback must check the store before touching scan state.
  // Web uploads and paste keep using the shared processing path directly.
  const handleCameraScan = (event: { type: string; data: string }) => {
    if (isCovered()) return;
    const value = typeof event.data === 'string' ? event.data.trim() : '';
    if (lastRejectedScan.current !== null && value === lastRejectedScan.current)
      return;
    lastRejectedScan.current = null;
    return handleBarCodeScanned(event);
  };

  const handleWalletConnectUri = async (uri: string) => {
    try {
      const deepLinkService = DeepLinkService.getInstance();
      const handled = await deepLinkService.testDeepLink(uri);

      if (handled) {
        // For WalletConnect, we'll call onSuccess but the QRScannerScreen
        // won't auto-close, so errors can still be shown
        onSuccess?.(uri);
      } else {
        // If handled is false, it means an error screen was already shown
        // Don't throw an error here to avoid showing an additional alert
        // Reset scanner state so user can try again
        lastRejectedScan.current = uri;
        setScanned(false);
        setIsProcessing(false);
      }
    } catch (error) {
      // Only throw for unexpected errors (not user input errors)
      throw error;
    }
  };

  /**
   * Handle ARC-0090 URIs (algorand://, voi://, perawallet://)
   * Routes to appropriate screens via DeepLinkService
   */
  const handleArc0090Uri = async (uri: string) => {
    try {
      const deepLinkService = DeepLinkService.getInstance();
      const handled = await deepLinkService.testDeepLink(uri);

      if (handled) {
        // The deep link service already opened the target: payment and asset
        // links pop back to Main, closing the scanner; app queries replace it.
        // Calling onSuccess would navigate a second time; no onClose is needed.
      } else {
        // The service did not act on this link (it usually says why in an
        // alert or prompt). Ignore this same code until the camera reads a
        // different one, then let the user scan again.
        lastRejectedScan.current = uri;
        setScanned(false);
        setIsProcessing(false);
      }
    } catch (error) {
      console.error(
        '[QRScanner] handleArc0090Uri - error:',
        redactError(error)
      );
      throw new Error(
        `URI processing failed: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  };

  const resolveAlgorandAddress = (value: string): string | null => {
    const candidate = value.trim();
    if (!candidate) {
      return null;
    }

    try {
      if (algosdk.isValidAddress(candidate)) {
        return candidate;
      }
    } catch (error) {
      console.error('Address validation failed:', redactError(error));
    }

    const upperCandidate = candidate.toUpperCase();
    if (upperCandidate !== candidate) {
      try {
        if (algosdk.isValidAddress(upperCandidate)) {
          return upperCandidate;
        }
      } catch (error) {
        console.error(
          'Uppercase address validation failed:',
          redactError(error)
        );
      }
    }

    return null;
  };

  const handleGenericUri = async (data: string) => {
    const cleaned = data.trim();

    // Check if it looks like an address
    const resolvedAddress = resolveAlgorandAddress(cleaned);
    if (resolvedAddress) {
      await onSuccess?.(resolvedAddress);
      return;
    }

    // Check if it's a URL
    if (cleaned.startsWith('http://') || cleaned.startsWith('https://')) {
      lastRejectedScan.current = cleaned;
      showAlert(
        'URL Detected',
        'This appears to be a web URL. This QR scanner is designed for WalletConnect and Voi URIs.',
        [
          {
            text: 'Try Again',
            onPress: () => {
              setScanned(false);
              setIsProcessing(false);
            },
          },
          { text: 'Cancel', style: 'cancel', onPress: onClose },
        ]
      );
      return;
    }

    // Unknown format
    throw new Error(
      'Unsupported QR code format. Please scan a WalletConnect or payment QR code.'
    );
  };

  const handlePasteUri = async () => {
    if (scanned || isProcessing) {
      return;
    }

    setScanned(true);
    setIsProcessing(true);

    try {
      const clipboardText = await getFromClipboard();
      const rawValue = clipboardText.trim();

      if (!rawValue) {
        showAlert(
          'Clipboard Empty',
          'No text found in clipboard. Please copy a WalletConnect URI, payment request, or address and try again.',
          [
            {
              text: 'OK',
              onPress: () => {
                setScanned(false);
                setIsProcessing(false);
              },
            },
          ]
        );
        return;
      }

      // Process the pasted URI through the same logic as scanned QR codes
      await handleBarCodeScanned({ type: 'qr', data: rawValue });
    } catch (error) {
      let errorMessage =
        'Failed to process clipboard content. Please try again.';
      if (error instanceof Error) {
        errorMessage = error.message;
      }

      showAlert('Paste Error', errorMessage, [
        {
          text: 'Try Again',
          onPress: () => {
            setScanned(false);
            setIsProcessing(false);
          },
        },
        { text: 'Cancel', style: 'cancel', onPress: onClose },
      ]);
    }
  };

  const renderOverlay = () => (
    <View style={styles.overlay}>
      <View style={styles.header}>
        <TouchableOpacity
          style={styles.closeButton}
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel="Close"
        >
          <Ionicons name="close" size={24} color={theme.colors.buttonText} />
        </TouchableOpacity>
        <Text style={styles.title}>Scan QR Code</Text>
        <View style={styles.placeholder} />
      </View>

      <View style={styles.scanArea}>
        <View style={styles.scanFrame}>
          <View style={[styles.corner, styles.topLeft]} />
          <View style={[styles.corner, styles.topRight]} />
          <View style={[styles.corner, styles.bottomLeft]} />
          <View style={[styles.corner, styles.bottomRight]} />
        </View>
      </View>

      <View style={styles.instructions}>
        <Text style={styles.instructionText}>
          Position the QR code within the frame to scan
        </Text>
        <Text style={styles.supportedFormats}>
          Supports WalletConnect and Voi/Algorand/Pera payment requests
        </Text>
      </View>

      <View style={styles.bottomSection}>
        <TouchableOpacity
          style={[
            styles.pasteButton,
            (scanned || isProcessing) && styles.pasteButtonDisabled,
          ]}
          onPress={handlePasteUri}
          disabled={scanned || isProcessing}
        >
          <Ionicons
            name="clipboard-outline"
            size={20}
            color={
              scanned || isProcessing
                ? theme.colors.textMuted
                : theme.colors.buttonText
            }
          />
          <Text
            style={[
              styles.pasteButtonText,
              (scanned || isProcessing) && styles.pasteButtonTextDisabled,
            ]}
          >
            Paste URI from Clipboard
          </Text>
        </TouchableOpacity>
      </View>

      {scanned && (
        <View style={styles.processingContainer}>
          <View style={styles.processingBadge}>
            <Text style={styles.processingText}>
              {isProcessing ? 'Processing...' : 'Scanned! Tap to scan again'}
            </Text>
          </View>
        </View>
      )}
    </View>
  );

  // Web: Render web-specific scanner UI
  const renderWebScanner = () => (
    <View style={{ flex: 1 }}>
      {/* Hidden file input for image upload */}
      {Platform.OS === 'web' && (
        <input
          ref={fileInputRef as any}
          type="file"
          accept="image/*"
          onChange={handleFileUpload as any}
          style={{ display: 'none' }}
        />
      )}

      <View style={styles.webHeader}>
        <TouchableOpacity
          style={styles.webCloseButton}
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel="Close"
        >
          <Ionicons name="close" size={24} color={theme.colors.text} />
        </TouchableOpacity>
        <Text style={[styles.webTitle, { color: theme.colors.text }]}>
          Scan QR Code
        </Text>
        <View style={styles.placeholder} />
      </View>

      <GlassSurface level={2} style={styles.webContent}>
        <View
          style={[
            styles.webIconContainer,
            { backgroundColor: theme.colors.surface },
          ]}
        >
          <Ionicons name="qr-code" size={80} color={theme.colors.primaryDark} />
        </View>

        <Text
          style={[styles.webDescription, { color: theme.colors.textSecondary }]}
        >
          Scan a QR code from your screen, upload an image, or paste a URI from
          clipboard
        </Text>

        {/* Screen Capture Button */}
        <TouchableOpacity
          style={[
            styles.webButton,
            { backgroundColor: theme.colors.primary },
            (isProcessing || isCapturing) && styles.webButtonDisabled,
          ]}
          onPress={handleScreenCapture}
          disabled={isProcessing || isCapturing}
        >
          {isCapturing ? (
            <ActivityIndicator color={theme.colors.buttonText} size="small" />
          ) : (
            <Ionicons name="scan" size={24} color={theme.colors.buttonText} />
          )}
          <Text style={styles.webButtonText}>
            {isCapturing ? 'Capturing...' : 'Scan Screen for QR Code'}
          </Text>
        </TouchableOpacity>

        {/* File Upload Button */}
        <TouchableOpacity
          style={[
            styles.webButton,
            styles.webButtonSecondary,
            { borderColor: theme.colors.primary },
            isProcessing && styles.webButtonDisabled,
          ]}
          onPress={triggerFileUpload}
          disabled={isProcessing}
        >
          <Ionicons name="image" size={24} color={theme.colors.primaryDark} />
          <Text
            style={[
              styles.webButtonSecondaryText,
              { color: theme.colors.primaryDark },
            ]}
          >
            Upload QR Code Image
          </Text>
        </TouchableOpacity>

        {/* Paste from Clipboard Button */}
        <TouchableOpacity
          style={[
            styles.webButton,
            styles.webButtonSecondary,
            { borderColor: theme.colors.primary },
            isProcessing && styles.webButtonDisabled,
          ]}
          onPress={handlePasteUri}
          disabled={isProcessing}
        >
          <Ionicons
            name="clipboard"
            size={24}
            color={theme.colors.primaryDark}
          />
          <Text
            style={[
              styles.webButtonSecondaryText,
              { color: theme.colors.primaryDark },
            ]}
          >
            Paste URI from Clipboard
          </Text>
        </TouchableOpacity>

        {isProcessing && (
          <View style={styles.webProcessingContainer}>
            <ActivityIndicator color={theme.colors.primaryDark} size="large" />
            <Text
              style={[
                styles.webProcessingText,
                { color: theme.colors.textSecondary },
              ]}
            >
              Processing...
            </Text>
          </View>
        )}

        <Text
          style={[
            styles.webSupportedFormats,
            { color: theme.colors.textMuted },
          ]}
        >
          Supports WalletConnect, Voi/Algorand payment requests, and addresses
        </Text>
      </GlassSurface>
    </View>
  );

  // Web platform - show web scanner UI
  if (Platform.OS === 'web') {
    return <NFTBackground>{renderWebScanner()}</NFTBackground>;
  }

  // Native: Loading state
  if (hasPermission === null) {
    return (
      <NFTBackground>
        <GlassSurface level={2} style={styles.permissionContainer}>
          <Text style={styles.permissionText}>
            Requesting camera permission...
          </Text>
        </GlassSurface>
      </NFTBackground>
    );
  }

  // Native: No permission state
  if (hasPermission === false) {
    return (
      <NFTBackground>
        <GlassSurface level={2} style={styles.permissionContainer}>
          <View style={styles.tile}>
            <Ionicons
              name="camera"
              size={48}
              color={theme.colors.primaryDark}
            />
          </View>
          <Text style={styles.permissionTitle}>Camera Permission Required</Text>
          <Text style={styles.permissionText}>
            Please enable camera access to scan QR codes
          </Text>
          <TouchableOpacity
            style={styles.permissionButton}
            onPress={requestCameraPermission}
          >
            <Text style={styles.permissionButtonText}>Enable Camera</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.cancelButton} onPress={onClose}>
            <Text style={styles.cancelButtonText}>Cancel</Text>
          </TouchableOpacity>
        </GlassSurface>
      </NFTBackground>
    );
  }

  // Native: Camera scanner
  return (
    <NFTBackground>
      <View style={styles.container}>
        {!covered && (
          <CameraView
            style={StyleSheet.absoluteFill}
            facing="back"
            onBarcodeScanned={
              scanned || isProcessing ? undefined : handleCameraScan
            }
            barcodeScannerSettings={{
              barcodeTypes: ['qr'],
            }}
          />
        )}
        {renderOverlay()}
      </View>
    </NFTBackground>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: {
      flex: 1,
      backgroundColor: theme.colors.scrim,
    },
    overlay: {
      flex: 1,
      backgroundColor: scrims.medium,
    },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingTop: 60,
      paddingHorizontal: 20,
      paddingBottom: 16,
    },
    closeButton: {
      width: 44,
      height: 44,
      borderRadius: 22,
      backgroundColor: scrims.medium,
      justifyContent: 'center',
      alignItems: 'center',
      borderWidth: 1,
      borderColor: theme.colors.buttonHighlight,
    },
    title: {
      fontSize: 18,
      fontWeight: '600',
      color: theme.colors.buttonText,
    },
    placeholder: {
      width: 44,
    },
    scanArea: {
      flex: 1,
      justifyContent: 'center',
      alignItems: 'center',
    },
    scanFrame: {
      width: 250,
      height: 250,
      position: 'relative',
    },
    corner: {
      position: 'absolute',
      width: 30,
      height: 30,
      borderColor: theme.colors.buttonText,
    },
    topLeft: {
      top: 0,
      left: 0,
      borderTopWidth: 4,
      borderLeftWidth: 4,
      borderTopLeftRadius: 8,
    },
    topRight: {
      top: 0,
      right: 0,
      borderTopWidth: 4,
      borderRightWidth: 4,
      borderTopRightRadius: 8,
    },
    bottomLeft: {
      bottom: 0,
      left: 0,
      borderBottomWidth: 4,
      borderLeftWidth: 4,
      borderBottomLeftRadius: 8,
    },
    bottomRight: {
      bottom: 0,
      right: 0,
      borderBottomWidth: 4,
      borderRightWidth: 4,
      borderBottomRightRadius: 8,
    },
    instructions: {
      paddingHorizontal: 40,
      paddingBottom: 20,
      alignItems: 'center',
    },
    instructionText: {
      fontSize: 16,
      color: theme.colors.buttonText,
      textAlign: 'center',
      marginBottom: 8,
    },
    supportedFormats: {
      fontSize: 12,
      color: theme.colors.buttonText,
      textAlign: 'center',
    },
    bottomSection: {
      paddingHorizontal: 40,
      paddingBottom: 60,
      alignItems: 'center',
    },
    pasteButton: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.colors.primary,
      paddingHorizontal: 20,
      paddingVertical: 12,
      borderRadius: theme.borderRadius.lg,
      borderWidth: 1,
      borderColor: theme.colors.buttonHighlight,
      gap: 8,
    },
    pasteButtonDisabled: {
      backgroundColor: theme.colors.surfaceElevated,
      borderColor: theme.glassLevels[2].border,
    },
    pasteButtonText: {
      fontSize: 14,
      fontWeight: '600',
      color: theme.colors.buttonText,
      flexShrink: 1,
    },
    pasteButtonTextDisabled: {
      color: theme.colors.textSecondary,
    },
    processingContainer: {
      position: 'absolute',
      bottom: 100,
      left: 0,
      right: 0,
      alignItems: 'center',
    },
    processingBadge: {
      backgroundColor: scrims.heavy,
      paddingHorizontal: 16,
      paddingVertical: 8,
      borderRadius: 16,
    },
    processingText: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.buttonText,
      textAlign: 'center',
    },
    permissionContainer: {
      justifyContent: 'center',
      alignItems: 'center',
      paddingHorizontal: 20,
      marginHorizontal: 16,
      marginVertical: 'auto',
      paddingVertical: 24,
      borderRadius: theme.borderRadius.xl,
    },
    tile: {
      padding: 16,
      borderRadius: theme.borderRadius.xl,
      backgroundColor: theme.colors.primaryLight,
    },
    permissionTitle: {
      fontSize: 20,
      fontWeight: '600',
      color: theme.colors.text,
      marginTop: 20,
      marginBottom: 12,
      textAlign: 'center',
    },
    permissionText: {
      fontSize: 16,
      color: theme.colors.textSecondary,
      textAlign: 'center',
      lineHeight: 22,
      marginBottom: 30,
    },
    permissionButton: {
      backgroundColor: theme.colors.primary,
      paddingHorizontal: 32,
      paddingVertical: 12,
      borderRadius: theme.borderRadius.lg,
      marginBottom: 16,
      minHeight: 48,
      borderTopWidth: 1,
      borderTopColor: theme.colors.buttonHighlight,
      justifyContent: 'center',
    },
    permissionButtonText: {
      fontSize: 16,
      fontWeight: '600',
      color: theme.colors.buttonText,
    },
    cancelButton: {
      paddingHorizontal: 32,
      paddingVertical: 12,
      minHeight: 44,
      justifyContent: 'center',
      backgroundColor: theme.glassLevels[1].fill,
      borderRadius: theme.borderRadius.lg,
    },
    cancelButtonText: {
      fontSize: 16,
      color: theme.colors.primary,
    },
    // Web-specific styles
    webHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: 20,
      paddingVertical: 16,
      borderBottomWidth: 1,
      borderBottomColor: theme.colors.border,
    },
    webCloseButton: {
      width: 44,
      height: 44,
      borderRadius: theme.borderRadius.pill,
      backgroundColor: theme.glassLevels[1].fill,
      justifyContent: 'center',
      alignItems: 'center',
      minHeight: 44,
      minWidth: 44,
      borderWidth: 1,
      borderColor: theme.glassLevels[2].border,
    },
    webTitle: {
      fontSize: 18,
      fontWeight: '600',
    },
    webContent: {
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: 20,
      paddingBottom: 24,
      marginHorizontal: 16,
      marginVertical: 'auto',
      paddingVertical: 24,
      borderRadius: theme.borderRadius.xl,
    },
    webIconContainer: {
      width: 140,
      height: 140,
      borderRadius: 70,
      alignItems: 'center',
      justifyContent: 'center',
      marginBottom: 24,
    },
    webDescription: {
      fontSize: 16,
      textAlign: 'center',
      marginBottom: 32,
      lineHeight: 24,
      paddingHorizontal: 16,
    },
    webButton: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: 16,
      paddingHorizontal: 24,
      borderRadius: 12,
      marginBottom: 12,
      width: '100%',
      maxWidth: 320,
      gap: 12,
    },
    webButtonSecondary: {
      backgroundColor: theme.glassLevels[1].fill,
      borderWidth: 2,
    },
    webButtonDisabled: {
      opacity: 0.5,
    },
    webButtonText: {
      fontSize: 16,
      fontWeight: '600',
      color: theme.colors.buttonText,
      flexShrink: 1,
    },
    webButtonSecondaryText: {
      fontSize: 16,
      fontWeight: '600',
      flexShrink: 1,
    },
    webProcessingContainer: {
      alignItems: 'center',
      marginTop: 24,
    },
    webProcessingText: {
      fontSize: theme.typography.body.fontSize,
      marginTop: 12,
    },
    webSupportedFormats: {
      fontSize: theme.typography.body.fontSize,
      textAlign: 'center',
      marginTop: 24,
    },
  });
