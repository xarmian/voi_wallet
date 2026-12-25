/**
 * Animated QR Scanner Component
 *
 * A QR scanner that can handle both static and animated (multi-frame) QR codes
 * using the BC-UR protocol with fountain codes.
 */

import { useContentWidth } from '@/hooks/useContentWidth';
import { GlassSurface } from '@/components/common/GlassSurface';
import { redactError } from '@/utils/logRedaction';
import { useCoverPaused } from '@/hooks/useCoverPaused';
import { isCovered } from '@/utils/lockCover';
import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
} from 'react-native';
import {
  CameraView,
  useCameraPermissions,
  type CameraViewProps,
} from 'expo-camera';
import { useFocusEffect } from '@react-navigation/native';
import { Ionicons } from '@/components/common/Ionicons';
import { URDecoder } from '@ngraveio/bc-ur';
import { scrims } from '@/constants/themes';
import { useTheme } from '@/contexts/ThemeContext';
import {
  AnimatedQRService,
  AnimatedQRDecodeState,
} from '@/services/remoteSigner/animatedQR';

/** What onScan and onError say about a code: `false` refuses it. */
export type ScanAnswer = void | false | Promise<void | false>;

interface AnimatedQRScannerProps {
  /**
   * Called when a complete payload is decoded (static or animated). The scanner
   * then stops, unless this answers `false`: it keeps reading, and ignores the
   * refused code while that stays in front of the camera.
   *
   * The answer may be a promise. The scanner reads nothing until it resolves,
   * and drops the answer if the scanner was reset or unmounted meanwhile.
   */
  onScan: (data: string) => ScanAnswer;
  /**
   * Called when scanning fails, with the same answers as onScan. Without an
   * answer, a single-frame code that can't be decoded doesn't stop the scanner:
   * a promise only makes it wait.
   */
  onError?: (error: string) => ScanAnswer;
  /** Called when a frame is received (for progress updates) */
  onProgress?: (state: AnimatedQRDecodeState) => void;
  /** Custom overlay content */
  overlayContent?: React.ReactNode;
  /** Whether to show progress bar for animated QR */
  showProgress?: boolean;
  /** Instructions text */
  instructionsText?: string;
  /** Whether to auto-reset the scanner when the screen gains focus (default: true) */
  autoResetOnFocus?: boolean;
  /** Use compact layout with smaller scan area (for embedding in modals) */
  compact?: boolean;
}

/** The part of the decode state that is drawn. */
type ScanProgress = Pick<AnimatedQRDecodeState, 'progress' | 'receivedCount'>;

const NO_PROGRESS: ScanProgress = { progress: 0, receivedCount: 0 };

const BARCODE_SETTINGS: CameraViewProps['barcodeScannerSettings'] = {
  barcodeTypes: ['qr'],
};

/** Memoized, so that a progress change does not render the camera. */
const ScannerCamera = React.memo(function ScannerCamera({
  onBarcodeScanned,
}: Required<Pick<CameraViewProps, 'onBarcodeScanned'>>) {
  return (
    <CameraView
      style={StyleSheet.absoluteFill}
      facing="back"
      barcodeScannerSettings={BARCODE_SETTINGS}
      onBarcodeScanned={onBarcodeScanned}
    />
  );
});

/**
 * AnimatedQRScanner - Scans both static and animated QR codes
 *
 * Automatically detects UR-encoded frames and accumulates them until
 * the complete payload is decoded using fountain codes.
 */
export function AnimatedQRScanner({
  onScan,
  onError,
  onProgress,
  overlayContent,
  showProgress = true,
  instructionsText = 'Position the QR code within the frame',
  autoResetOnFocus = true,
  compact = false,
}: AnimatedQRScannerProps) {
  const { theme } = useTheme();
  const width = useContentWidth();
  const scanAreaSize = compact ? Math.min(width * 0.55, 220) : width * 0.75;
  const [permission, requestPermission] = useCameraPermissions();

  // Decoder state
  const decoderRef = useRef<URDecoder | null>(null);
  const [scanProgress, setScanProgress] = useState(NO_PROGRESS);
  const [isAnimatedMode, setIsAnimatedMode] = useState(false);

  // Prevent duplicate scans. Refs, because nothing on screen shows them.
  const lastFrameRef = useRef<string>('');
  const lastScanTimeRef = useRef<number>(0);
  const hasCompletedRef = useRef<boolean>(false);
  // A frame of the last animated code that was refused.
  const refusedFrameRef = useRef<string | null>(null);
  // Changes with every reset, so that a late answer can tell it is out of date.
  const resetCountRef = useRef(0);

  // Reset decoder
  const resetDecoder = useCallback(() => {
    decoderRef.current = AnimatedQRService.createDecoder();
    setScanProgress(NO_PROGRESS);
    setIsAnimatedMode(false);
    lastFrameRef.current = '';
    hasCompletedRef.current = false;
    refusedFrameRef.current = null;
    resetCountRef.current += 1;
  }, []);

  const covered = useCoverPaused();
  const wasCovered = useRef(covered);
  useEffect(() => {
    if (wasCovered.current && !covered) {
      resetDecoder();
    }
    wasCovered.current = covered;
  }, [covered, resetDecoder]);

  // Initialize decoder on mount
  useEffect(() => {
    decoderRef.current = AnimatedQRService.createDecoder();
    return () => {
      resetCountRef.current += 1;
    };
  }, []);

  // Auto-reset decoder when screen gains focus (handles back navigation after successful scan)
  useFocusEffect(
    useCallback(() => {
      if (autoResetOnFocus) {
        resetDecoder();
      }
    }, [autoResetOnFocus, resetDecoder])
  );

  /** Applies what onScan or onError answered about the code of `frame`. */
  const takeAnswer = useCallback(
    (frame: string, answer: ScanAnswer) => {
      const stopped = hasCompletedRef.current;
      const resetCount = resetCountRef.current;
      const apply = (result: void | false) => {
        if (resetCountRef.current !== resetCount) return;
        hasCompletedRef.current = stopped && result !== false;
        if (result === false && AnimatedQRService.isMultipartURFrame(frame)) {
          resetDecoder();
          lastFrameRef.current = frame;
          refusedFrameRef.current = frame;
        }
      };

      if (typeof answer !== 'object') {
        apply(answer);
        return;
      }
      hasCompletedRef.current = true;
      void answer.then(apply, (error) => {
        apply();
        throw error;
      });
    },
    [resetDecoder]
  );

  // Handle barcode scan
  const handleBarCodeScanned = useCallback(
    ({ data }: { data: string }) => {
      if (isCovered()) return;
      // Prevent rapid duplicate scans
      const now = Date.now();
      if (now - lastScanTimeRef.current < 100) return;
      lastScanTimeRef.current = now;

      // Prevent processing after completion
      if (hasCompletedRef.current) return;

      // Skip if same frame (for animated QR)
      if (data === lastFrameRef.current) return;
      lastFrameRef.current = data;

      // Check if this is a UR-encoded frame
      if (AnimatedQRService.isURFrame(data)) {
        // Handle UR frame (potentially animated)
        const isMultipart = AnimatedQRService.isMultipartURFrame(data);

        if (isMultipart) {
          if (
            refusedFrameRef.current &&
            AnimatedQRService.isSamePayload(refusedFrameRef.current, data)
          )
            return;

          // Multi-part animated QR - use fountain code decoder
          setIsAnimatedMode(true);

          // Process the frame
          if (!decoderRef.current) {
            decoderRef.current = AnimatedQRService.createDecoder();
          }

          const state = AnimatedQRService.processFrame(
            decoderRef.current,
            data
          );

          // Keep the previous object when nothing on screen changes. The
          // decoded payload stays out of React state.
          const { progress, receivedCount } = state;
          setScanProgress((previous) =>
            previous.progress === progress &&
            previous.receivedCount === receivedCount
              ? previous
              : { progress, receivedCount }
          );
          onProgress?.(state);

          if (state.isComplete) {
            hasCompletedRef.current = true;
            // A code that holds no text is '': onScan refuses it.
            if (state.isSuccess && state.data !== undefined) {
              takeAnswer(data, onScan(state.data));
            } else if (state.error) {
              takeAnswer(data, onError?.(state.error));
            }
          }
        } else {
          // Single-part UR - decode directly
          try {
            const decoded = AnimatedQRService.decodeSinglePartUR(data);
            hasCompletedRef.current = true;
            takeAnswer(data, onScan(decoded));
          } catch (error) {
            console.error(
              '[AnimatedQRScanner] Single-part UR decode error:',
              redactError(error)
            );
            takeAnswer(
              data,
              onError?.(
                error instanceof Error ? error.message : 'Failed to decode QR'
              )
            );
          }
        }
      } else {
        // Regular QR code (not UR-encoded)
        // Pass through directly
        hasCompletedRef.current = true;
        takeAnswer(data, onScan(data));
      }
    },
    [onScan, onError, onProgress, takeAnswer]
  );

  // Handle permission
  if (!permission) {
    return (
      <View style={styles.permissionPage}>
        <View
          style={[
            styles.statusContainer,
            {
              backgroundColor: theme.glassLevels[2].fill,
              borderRadius: theme.borderRadius.lg,
            },
          ]}
        >
          <Text style={[styles.statusText, { color: theme.colors.text }]}>
            Requesting camera permission...
          </Text>
        </View>
      </View>
    );
  }

  if (!permission.granted) {
    return (
      <View style={styles.permissionPage}>
        <GlassSurface
          level={2}
          style={[
            styles.permissionContainer,
            { borderRadius: theme.borderRadius.xl },
          ]}
        >
          <Ionicons
            style={{
              padding: 12,
              borderRadius: theme.borderRadius.lg,
              backgroundColor: theme.colors.primaryLight,
              overflow: 'hidden',
            }}
            name="camera-outline"
            size={48}
            color={theme.colors.textSecondary}
          />
          <Text style={[styles.permissionTitle, { color: theme.colors.text }]}>
            Camera Permission Required
          </Text>
          <Text
            style={[
              styles.permissionText,
              { color: theme.colors.textSecondary },
            ]}
          >
            We need camera access to scan QR codes
          </Text>
          <TouchableOpacity
            style={[
              styles.permissionButton,
              { backgroundColor: theme.colors.primary },
            ]}
            onPress={requestPermission}
          >
            <Text
              style={[
                styles.permissionButtonText,
                { color: theme.colors.buttonText },
              ]}
            >
              Grant Permission
            </Text>
          </TouchableOpacity>
        </GlassSurface>
      </View>
    );
  }

  return (
    <View style={styles.container}>
      {!covered && <ScannerCamera onBarcodeScanned={handleBarCodeScanned} />}

      {/* Overlay */}
      <View style={styles.overlay}>
        {/* Top section */}
        <View style={[styles.overlaySection, styles.overlayTop]}>
          {overlayContent}
        </View>

        {/* Middle section with scan frame */}
        <View style={[styles.middleSection, { height: scanAreaSize }]}>
          <View style={styles.overlaySection} />
          <View
            style={[
              styles.scanArea,
              { width: scanAreaSize, height: scanAreaSize },
            ]}
          >
            {/* Corner markers */}
            <View
              style={[
                styles.corner,
                styles.topLeft,
                { borderColor: theme.colors.buttonText },
              ]}
            />
            <View
              style={[
                styles.corner,
                styles.topRight,
                { borderColor: theme.colors.buttonText },
              ]}
            />
            <View
              style={[
                styles.corner,
                styles.bottomLeft,
                { borderColor: theme.colors.buttonText },
              ]}
            />
            <View
              style={[
                styles.corner,
                styles.bottomRight,
                { borderColor: theme.colors.buttonText },
              ]}
            />
          </View>
          <View style={styles.overlaySection} />
        </View>

        {/* Bottom section */}
        <View style={[styles.overlaySection, styles.overlayBottom]}>
          <ScrollView contentContainerStyle={styles.controls}>
            {/* Instructions */}
            <Text
              style={[styles.instructions, { color: theme.colors.buttonText }]}
            >
              {instructionsText}
            </Text>

            {/* Animated QR indicator */}
            {isAnimatedMode && (
              <View
                style={[
                  styles.animatedIndicator,
                  { backgroundColor: theme.colors.primary },
                ]}
              >
                <Ionicons
                  name="play-circle"
                  size={16}
                  color={theme.colors.buttonText}
                />
                <Text
                  style={[
                    styles.animatedText,
                    { color: theme.colors.buttonText },
                  ]}
                >
                  Receiving animated QR...
                </Text>
              </View>
            )}

            {/* Progress bar for animated QR */}
            {isAnimatedMode && showProgress && (
              <View style={[styles.progressContainer, { width: scanAreaSize }]}>
                <View
                  style={[
                    styles.progressBar,
                    { backgroundColor: theme.colors.buttonHighlight },
                  ]}
                >
                  <View
                    style={[
                      styles.progressFill,
                      {
                        backgroundColor: theme.colors.primary,
                        width: `${scanProgress.progress}%`,
                      },
                    ]}
                  />
                </View>
                <Text
                  style={[
                    styles.progressText,
                    { color: theme.colors.buttonText },
                  ]}
                >
                  {Math.round(scanProgress.progress)}% •{' '}
                  {scanProgress.receivedCount} frames
                </Text>
              </View>
            )}

            {/* Reset button for animated QR */}
            {isAnimatedMode && (
              <TouchableOpacity
                style={[
                  styles.resetButton,
                  { borderColor: theme.colors.buttonHighlight },
                ]}
                onPress={resetDecoder}
              >
                <Ionicons
                  name="refresh"
                  size={16}
                  color={theme.colors.buttonText}
                />
                <Text
                  style={[
                    styles.resetButtonText,
                    { color: theme.colors.buttonText },
                  ]}
                >
                  Reset Scanner
                </Text>
              </TouchableOpacity>
            )}
          </ScrollView>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  overlay: {
    ...StyleSheet.absoluteFill,
  },
  overlaySection: {
    flex: 1,
    backgroundColor: scrims.strong,
  },
  overlayTop: {
    justifyContent: 'flex-end',
    alignItems: 'center',
    paddingBottom: 20,
  },
  overlayBottom: { paddingTop: 20 },
  controls: {
    justifyContent: 'flex-start',
    alignItems: 'center',
    paddingBottom: 12,
    gap: 12,
  },
  middleSection: {
    flexDirection: 'row',
  },
  scanArea: {
    position: 'relative',
  },
  corner: {
    position: 'absolute',
    width: 24,
    height: 24,
    borderWidth: 3,
  },
  topLeft: {
    top: 0,
    left: 0,
    borderRightWidth: 0,
    borderBottomWidth: 0,
  },
  topRight: {
    top: 0,
    right: 0,
    borderLeftWidth: 0,
    borderBottomWidth: 0,
  },
  bottomLeft: {
    bottom: 0,
    left: 0,
    borderRightWidth: 0,
    borderTopWidth: 0,
  },
  bottomRight: {
    bottom: 0,
    right: 0,
    borderLeftWidth: 0,
    borderTopWidth: 0,
  },
  instructions: {
    fontSize: 16,
    textAlign: 'center',
    paddingHorizontal: 20,
  },
  animatedIndicator: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 16,
  },
  animatedText: {
    flexShrink: 1,
    fontSize: 16,
    fontWeight: '600',
  },
  progressContainer: {
    alignItems: 'center',
    gap: 4,
  },
  progressBar: {
    width: '100%',
    height: 4,
    borderRadius: 2,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    borderRadius: 2,
  },
  progressText: {
    fontSize: 16,
  },
  resetButton: {
    minHeight: 44,
    backgroundColor: scrims.medium,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 18,
    borderWidth: 1,
  },
  resetButtonText: {
    flexShrink: 1,
    fontSize: 16,
  },
  statusContainer: { padding: 16, overflow: 'hidden' },
  statusText: {
    fontSize: 16,
    textAlign: 'center',
  },
  permissionPage: { flex: 1, justifyContent: 'center', padding: 16 },
  permissionContainer: {
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
    gap: 12,
  },
  permissionTitle: {
    fontSize: 18,
    fontWeight: '600',
    textAlign: 'center',
  },
  permissionText: {
    fontSize: 16,
    textAlign: 'center',
    marginBottom: 8,
  },
  permissionButton: {
    minHeight: 48,
    justifyContent: 'center',
    paddingHorizontal: 24,
    paddingVertical: 12,
    borderRadius: 18,
  },
  permissionButtonText: {
    fontSize: 16,
    fontWeight: '600',
  },
});

export default AnimatedQRScanner;
