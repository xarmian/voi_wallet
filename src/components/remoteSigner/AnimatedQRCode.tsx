/**
 * Animated QR Code Component
 *
 * Displays either a static QR code or an animated sequence of QR codes
 * for large payloads using the BC-UR protocol.
 */

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { View, Text, StyleSheet, TouchableOpacity } from 'react-native';
import QRCode from 'react-native-qrcode-svg';
import { Ionicons } from '@/components/common/Ionicons';
import { useTheme } from '@/contexts/ThemeContext';
import {
  AnimatedQRService,
  AnimatedQREncodeResult,
} from '@/services/remoteSigner/animatedQR';

interface AnimatedQRCodeProps {
  /** The data to encode in the QR code(s) */
  data: string;
  /** Size of the QR code in pixels */
  size?: number;
  /** Whether to show frame counter for animated QR */
  showFrameCounter?: boolean;
  /** Whether to show play/pause controls */
  showControls?: boolean;
  /** Callback when encoding is complete */
  onEncodingComplete?: (result: AnimatedQREncodeResult) => void;
  /** Custom background color for QR */
  backgroundColor?: string;
  /** Custom foreground color for QR */
  color?: string;
}

/**
 * AnimatedQRCode - Displays static or animated QR codes
 *
 * Automatically determines if animation is needed based on data size.
 * Uses fountain codes for reliable transmission over lossy channels.
 */
export function AnimatedQRCode({
  data,
  size = 220,
  showFrameCounter = true,
  showControls = true,
  onEncodingComplete,
  backgroundColor = 'white',
  color = '#000000',
}: AnimatedQRCodeProps) {
  const { theme } = useTheme();

  // Encoding state
  const [encodeResult, setEncodeResult] =
    useState<AnimatedQREncodeResult | null>(null);
  const [currentFrameIndex, setCurrentFrameIndex] = useState(0);
  const [isPlaying, setIsPlaying] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Animation timer ref
  const timerRef = useRef<NodeJS.Timeout | null>(null);

  // Encode the data when it changes
  useEffect(() => {
    try {
      const result = AnimatedQRService.encode(data);
      setEncodeResult(result);
      setCurrentFrameIndex(0);
      setError(null);
      onEncodingComplete?.(result);
    } catch (err) {
      const errorMessage =
        err instanceof Error ? err.message : 'Failed to encode data';
      setError(errorMessage);
      console.error('AnimatedQRCode encoding error:', err);
    }
  }, [data, onEncodingComplete]);

  // Animation loop for animated QR
  useEffect(() => {
    if (!encodeResult?.isAnimated || !isPlaying) {
      if (timerRef.current) {
        clearInterval(timerRef.current);
        timerRef.current = null;
      }
      return;
    }

    const intervalMs = 1000 / encodeResult.fps;
    timerRef.current = setInterval(() => {
      setCurrentFrameIndex((prev) => (prev + 1) % encodeResult.frameCount);
    }, intervalMs);

    return () => {
      if (timerRef.current) {
        clearInterval(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [encodeResult, isPlaying]);

  const handlePlayPause = useCallback(() => {
    setIsPlaying((prev) => !prev);
  }, []);

  const handlePrevFrame = useCallback(() => {
    if (!encodeResult) return;
    setCurrentFrameIndex((prev) =>
      prev === 0 ? encodeResult.frameCount - 1 : prev - 1
    );
  }, [encodeResult]);

  const handleNextFrame = useCallback(() => {
    if (!encodeResult) return;
    setCurrentFrameIndex((prev) => (prev + 1) % encodeResult.frameCount);
  }, [encodeResult]);

  // Error state
  if (error) {
    return (
      <View style={[styles.container, { width: size, height: size }]}>
        <View
          style={[
            styles.errorContainer,
            { backgroundColor: theme.colors.card },
          ]}
        >
          <Ionicons
            name="warning-outline"
            size={32}
            color={theme.colors.error}
          />
          <Text style={[styles.errorText, { color: theme.colors.error }]}>
            {error}
          </Text>
        </View>
      </View>
    );
  }

  // Loading state
  if (!encodeResult) {
    return (
      <View style={[styles.container, { width: size, height: size }]}>
        <View style={[styles.loadingContainer, { backgroundColor }]}>
          <Text style={[styles.loadingText, { color }]}>Encoding...</Text>
        </View>
      </View>
    );
  }

  const currentFrame = encodeResult.frames[currentFrameIndex];

  return (
    <View style={styles.wrapper}>
      {/* QR Code */}
      <View
        style={[
          styles.qrContainer,
          { backgroundColor, borderRadius: theme.borderRadius.xl },
        ]}
      >
        <QRCode
          value={currentFrame}
          size={size}
          backgroundColor={backgroundColor}
          color={color}
        />
      </View>

      {/* Frame counter for animated QR */}
      {encodeResult.isAnimated && showFrameCounter && (
        <View
          style={[
            styles.frameCounter,
            { backgroundColor: theme.glassLevels[1].fill },
          ]}
        >
          <Text style={[styles.frameCounterText, { color: theme.colors.text }]}>
            Frame {currentFrameIndex + 1} / {encodeResult.frameCount}
          </Text>
        </View>
      )}

      {/* Animated indicator */}
      {encodeResult.isAnimated && (
        <View
          style={[
            styles.animatedBadge,
            { backgroundColor: theme.colors.primary },
          ]}
        >
          <Ionicons
            name="play-circle"
            size={14}
            color={theme.colors.buttonText}
          />
          <Text
            style={[
              styles.animatedBadgeText,
              { color: theme.colors.buttonText },
            ]}
          >
            Animated QR
          </Text>
        </View>
      )}

      {/* Controls for animated QR */}
      {encodeResult.isAnimated && showControls && (
        <View style={styles.controls}>
          <TouchableOpacity
            style={[
              styles.controlButton,
              {
                backgroundColor: theme.glassLevels[1].fill,
                borderColor: theme.colors.primary,
                borderWidth: 1,
              },
            ]}
            onPress={handlePrevFrame}
            accessibilityRole="button"
            accessibilityLabel="Previous frame"
          >
            <Ionicons name="play-back" size={20} color={theme.colors.text} />
          </TouchableOpacity>

          <TouchableOpacity
            style={[
              styles.controlButton,
              styles.playButton,
              { backgroundColor: theme.colors.primary },
            ]}
            onPress={handlePlayPause}
            accessibilityRole="button"
            accessibilityLabel={isPlaying ? 'Pause' : 'Play'}
          >
            <Ionicons
              name={isPlaying ? 'pause' : 'play'}
              size={24}
              color={theme.colors.buttonText}
            />
          </TouchableOpacity>

          <TouchableOpacity
            style={[
              styles.controlButton,
              {
                backgroundColor: theme.glassLevels[1].fill,
                borderColor: theme.colors.primary,
                borderWidth: 1,
              },
            ]}
            onPress={handleNextFrame}
            accessibilityRole="button"
            accessibilityLabel="Next frame"
          >
            <Ionicons name="play-forward" size={20} color={theme.colors.text} />
          </TouchableOpacity>
        </View>
      )}

      {/* Size info */}
      <View
        style={[
          styles.sizeInfoContainer,
          { backgroundColor: theme.glassLevels[2].fill },
        ]}
      >
        <Text style={[styles.sizeInfo, { color: theme.colors.textSecondary }]}>
          {encodeResult.originalSize} bytes
          {encodeResult.isAnimated && ` • ${encodeResult.fps} fps`}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    alignItems: 'center',
  },
  container: {
    justifyContent: 'center',
    alignItems: 'center',
  },
  qrContainer: {
    padding: 16,
    marginBottom: 8,
  },
  loadingContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    borderRadius: 16,
  },
  loadingText: {
    fontSize: 16,
  },
  errorContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    borderRadius: 16,
    padding: 16,
    gap: 8,
  },
  errorText: {
    fontSize: 16,
    textAlign: 'center',
  },
  frameCounter: {
    paddingHorizontal: 12,
    paddingVertical: 4,
    borderRadius: 12,
    marginBottom: 8,
  },
  frameCounterText: {
    fontSize: 16,
    fontWeight: '500',
  },
  animatedBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 12,
    marginBottom: 12,
  },
  animatedBadgeText: { flexShrink: 1, fontSize: 16, fontWeight: '600' },
  controls: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginBottom: 8,
  },
  controlButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    justifyContent: 'center',
    alignItems: 'center',
  },
  playButton: {
    width: 48,
    height: 48,
    borderRadius: 24,
  },
  sizeInfoContainer: {
    paddingVertical: 4,
    paddingHorizontal: 12,
    borderRadius: 12,
    overflow: 'hidden',
  },
  sizeInfo: {
    fontSize: 16,
  },
});

export default AnimatedQRCode;
