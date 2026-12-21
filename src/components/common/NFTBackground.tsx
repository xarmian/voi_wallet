import React, { useMemo, useRef } from 'react';
import { BlurTargetView } from 'expo-blur';
import { BackdropTarget, isBlurViewAvailable } from './SafeBlurView';
import { CoastBackdrop } from './CoastBackdrop';
import { ContentColumn } from './ContentColumn';
import { MAX_CONTENT_WIDTH } from '@/constants/layout';
import { Platform, View, StyleSheet, useWindowDimensions } from 'react-native';
import { wallpaper } from '@/constants/themes';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import {
  initialWindowMetrics,
  SafeAreaInsetsContext,
  useSafeAreaInsets,
} from 'react-native-safe-area-context';
import { useTheme } from '@/contexts/ThemeContext';

// A nested screen must not paint a second, cropped copy of a wide stack's wallpaper.
const WideStackBackdrop = React.createContext(false);

interface NFTBackgroundProps {
  behindNavigator?: boolean;
  children: React.ReactNode;
  /** Show vignette overlay around edges */
  showVignette?: boolean;
  /** Vignette intensity (0-1) */
  vignetteIntensity?: number;
  /** Show subtle color overlay for better readability */
  showOverlay?: boolean;
  /** Overlay opacity (0-1) */
  overlayOpacity?: number;
  /** Show bottom gradient fade for navigation area */
  showBottomFade?: boolean;
}

function LightHeaderFade() {
  const { top } = useSafeAreaInsets();
  // Keep the tint strong through a wrapped title, then fade over 80 points.
  const titleBottom = top + 88;
  const height = titleBottom + 80;
  return (
    <LinearGradient
      colors={wallpaper.light.top}
      locations={[0, titleBottom / height, 1]}
      style={[styles.topGradient, { height }]}
      start={{ x: 0.5, y: 0 }}
      end={{ x: 0.5, y: 1 }}
      pointerEvents="none"
    />
  );
}

function LightWallpaperHeader() {
  // The lock screen can render outside the navigator's safe-area provider.
  const insets = React.useContext(SafeAreaInsetsContext);
  if (insets) return <LightHeaderFade />;

  return (
    <SafeAreaInsetsContext.Provider
      value={
        initialWindowMetrics?.insets ?? { top: 0, bottom: 0, left: 0, right: 0 }
      }
    >
      <LightHeaderFade />
    </SafeAreaInsetsContext.Provider>
  );
}

export const NFTBackground: React.FC<NFTBackgroundProps> = ({
  children,
  behindNavigator = false,
  showVignette = true,
  vignetteIntensity = 0.65,
  showOverlay = true,
  overlayOpacity,
  showBottomFade = true,
}) => {
  const { theme, nftBackgroundEnabled, nftOverlayIntensity } = useTheme();
  const wide = useWindowDimensions().width > MAX_CONTENT_WIDTH;
  const hasStackBackdrop = React.useContext(WideStackBackdrop);
  const parentTarget = React.useContext(BackdropTarget);
  const Content = behindNavigator ? View : ContentColumn;
  const isDark = theme.mode === 'dark';
  const target = useRef<React.ComponentRef<typeof View>>(null);
  const needsTarget = Platform.OS === 'android' && isBlurViewAvailable();
  const Background = needsTarget ? BlurTargetView : View;

  const hasNFTBackground = !!theme.backgroundImageUrl && nftBackgroundEnabled;

  // Overlay color based on theme mode and user-configured intensity
  const overlayColor = useMemo(() => {
    if (!showOverlay) return wallpaper.clear;
    const intensity = overlayOpacity ?? nftOverlayIntensity;
    return isDark
      ? wallpaper.dark.overlay(intensity)
      : wallpaper.light.overlay(intensity);
  }, [showOverlay, isDark, nftOverlayIntensity, overlayOpacity]);

  // Vignette gradient colors (radial effect simulated with linear gradients)
  const vignetteColors = useMemo((): [string, string, string] => {
    if (!showVignette)
      return [wallpaper.clear, wallpaper.clear, wallpaper.clear];
    const vignette = isDark ? wallpaper.vignette : wallpaper.light.vignette;
    return [
      vignette(0),
      vignette(vignetteIntensity * 0.3),
      vignette(vignetteIntensity),
    ];
  }, [showVignette, vignetteIntensity, isDark]);

  // Bottom fade gradient colors for navigation area
  const bottomFadeColors = useMemo((): readonly [string, string] => {
    if (!showBottomFade) return [wallpaper.clear, wallpaper.clear];
    return isDark ? wallpaper.dark.bottom : wallpaper.light.bottom;
  }, [showBottomFade, isDark]);

  return (
    <View
      style={[
        styles.container,
        !hasStackBackdrop && { backgroundColor: theme.colors.background },
      ]}
    >
      <BackdropTarget.Provider
        value={
          hasStackBackdrop ? parentTarget : needsTarget ? target : undefined
        }
      >
        <Background
          ref={target}
          style={StyleSheet.absoluteFill}
          pointerEvents="none"
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          {hasStackBackdrop ? null : hasNFTBackground ? (
            <>
              <Image
                source={{ uri: theme.backgroundImageUrl }}
                style={styles.backgroundImage}
                contentFit="cover"
                cachePolicy="memory-disk"
                recyclingKey={theme.backgroundImageUrl}
              />

              {/* Color overlay for better readability */}
              <View
                style={[styles.colorOverlay, { backgroundColor: overlayColor }]}
                pointerEvents="none"
              />

              {/* Top vignette gradient (for header area) */}
              {isDark ? (
                <LinearGradient
                  colors={wallpaper.dark.top}
                  style={styles.topGradient}
                  start={{ x: 0.5, y: 0 }}
                  end={{ x: 0.5, y: 1 }}
                  pointerEvents="none"
                />
              ) : (
                <LightWallpaperHeader />
              )}

              {/* Left vignette edge */}
              {showVignette && (
                <LinearGradient
                  colors={[
                    vignetteColors[2],
                    vignetteColors[1],
                    vignetteColors[0],
                  ]}
                  style={styles.leftVignette}
                  start={{ x: 0, y: 0.5 }}
                  end={{ x: 1, y: 0.5 }}
                  pointerEvents="none"
                />
              )}

              {/* Right vignette edge */}
              {showVignette && (
                <LinearGradient
                  colors={[
                    vignetteColors[0],
                    vignetteColors[1],
                    vignetteColors[2],
                  ]}
                  style={styles.rightVignette}
                  start={{ x: 0, y: 0.5 }}
                  end={{ x: 1, y: 0.5 }}
                  pointerEvents="none"
                />
              )}

              {/* Bottom vignette/fade for navigation */}
              <LinearGradient
                colors={bottomFadeColors}
                style={styles.bottomGradient}
                start={{ x: 0.5, y: 0 }}
                end={{ x: 0.5, y: 1 }}
                pointerEvents="none"
              />

              {/* Corner vignettes for extra depth */}
              {showVignette && (
                <>
                  <LinearGradient
                    colors={[vignetteColors[2], wallpaper.clear]}
                    style={styles.topLeftCorner}
                    start={{ x: 0, y: 0 }}
                    end={{ x: 1, y: 1 }}
                    pointerEvents="none"
                  />
                  <LinearGradient
                    colors={[vignetteColors[2], wallpaper.clear]}
                    style={styles.topRightCorner}
                    start={{ x: 1, y: 0 }}
                    end={{ x: 0, y: 1 }}
                    pointerEvents="none"
                  />
                  <LinearGradient
                    colors={[wallpaper.clear, vignetteColors[2]]}
                    style={styles.bottomLeftCorner}
                    start={{ x: 1, y: 0 }}
                    end={{ x: 0, y: 1 }}
                    pointerEvents="none"
                  />
                  <LinearGradient
                    colors={[wallpaper.clear, vignetteColors[2]]}
                    style={styles.bottomRightCorner}
                    start={{ x: 0, y: 0 }}
                    end={{ x: 1, y: 1 }}
                    pointerEvents="none"
                  />
                </>
              )}
            </>
          ) : (
            <CoastBackdrop variant="world" />
          )}
        </Background>
        <WideStackBackdrop.Provider value={behindNavigator && wide}>
          <Content style={styles.content}>{children}</Content>
        </WideStackBackdrop.Provider>
      </BackdropTarget.Provider>
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    position: 'relative',
  },
  backgroundImage: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    width: '100%',
    height: '100%',
  },
  colorOverlay: {
    ...StyleSheet.absoluteFill,
  },
  topGradient: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: 120,
  },
  bottomGradient: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    height: 160,
  },
  leftVignette: {
    position: 'absolute',
    top: 0,
    left: 0,
    bottom: 0,
    width: 80,
  },
  rightVignette: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    width: 80,
  },
  topLeftCorner: {
    position: 'absolute',
    top: 0,
    left: 0,
    width: 150,
    height: 150,
  },
  topRightCorner: {
    position: 'absolute',
    top: 0,
    right: 0,
    width: 150,
    height: 150,
  },
  bottomLeftCorner: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    width: 150,
    height: 150,
  },
  bottomRightCorner: {
    position: 'absolute',
    bottom: 0,
    right: 0,
    width: 150,
    height: 150,
  },
  content: {
    flex: 1,
    position: 'relative',
    zIndex: 1,
  },
});
