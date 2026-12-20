import React, { useState, useEffect } from 'react';
import { View, StyleSheet, Text, StyleProp, ViewStyle } from 'react-native';
import { Image } from 'expo-image';
import Svg, { Circle, Rect, Polygon } from 'react-native-svg';
import { Ionicons } from '@/components/common/Ionicons';
import { getActiveNameProvider } from '@/services/names';
import { AccountMetadata } from '@/types/wallet';
import { useThemedStyles, useThemeColors } from '@/hooks/useThemedStyles';
import { Theme } from '@/constants/themes';
import { useCurrentNetwork } from '@/store/networkStore';
import { useRekeyState, useWalletStore } from '@/store/walletStore';
import {
  displayOverridesLoaded,
  useRekeyDisplayStatus,
} from '@/store/rekeyDisplayStatus';

// Matches the account list's label for the same state.
const REKEY_UNKNOWN_LABEL = 'Rekey status unknown';

// Shared cache for avatar URLs across all AccountAvatar instances
const avatarUrlCache = new Map<string, string | null>();
const avatarLoadingState = new Map<string, boolean>();
const avatarCallbacks = new Map<string, Set<(url: string | null) => void>>();

interface AccountAvatarProps {
  address: string;
  size?: number;
  showActiveIndicator?: boolean;
  useEnvoiAvatar?: boolean;
  fallbackToGenerated?: boolean;
  account?: AccountMetadata; // Optional account metadata for rekey indicators
  showRekeyIndicator?: boolean;
  style?: StyleProp<ViewStyle>; // Optional style applied to the root container
}

// Generate deterministic colors from address
const generateColors = (safeAddress: string): string[] => {
  // Ensure we have a valid string and normalize it
  const normalizedAddress = safeAddress || 'default';
  const hash = normalizedAddress.toLowerCase().replace(/[^a-f0-9]/g, '0');

  // Pad hash if too short
  const paddedHash = (hash + '0'.repeat(24)).slice(0, 24);
  const colors = [];

  for (let i = 0; i < 3; i++) {
    const start = i * 8;
    const end = start + 8;
    const hexChunk = paddedHash.slice(start, end);
    const value = parseInt(hexChunk, 16);

    // Ensure we have valid numbers
    const safeValue = isNaN(value)
      ? Math.floor(Math.random() * 0xffffff)
      : value;

    // Generate pleasing colors by constraining HSL values
    const hue = safeValue % 360;
    const saturation = 65 + (safeValue % 25); // 65-90%
    const lightness = 45 + (safeValue % 20); // 45-65%

    colors.push(`hsl(${hue}, ${saturation}%, ${lightness}%)`);
  }

  return colors;
};

// Generate geometric pattern based on address
const generatePattern = (safeAddress: string, size: number) => {
  const hash = safeAddress.toLowerCase().replace(/[^a-f0-9]/g, '0');
  const paddedHash = (hash + '0'.repeat(12)).slice(0, 12);
  const colors = generateColors(safeAddress);
  const patterns = [];

  // Create deterministic pattern based on address hash
  for (let i = 0; i < 6; i++) {
    const charValue = parseInt(paddedHash[i] || '0', 16);
    const patternType = charValue % 3;
    const colorIndex = charValue % 3;
    const x = (charValue % 4) * (size / 4);
    const y = (Math.floor(charValue / 4) % 4) * (size / 4);
    const elementSize = size / 8;

    switch (patternType) {
      case 0: // Circle
        patterns.push(
          <Circle
            key={`circle-${i}`}
            cx={x + elementSize}
            cy={y + elementSize}
            r={elementSize / 2}
            fill={colors[colorIndex]}
          />
        );
        break;
      case 1: // Rectangle
        patterns.push(
          <Rect
            key={`rect-${i}`}
            x={x}
            y={y}
            width={elementSize}
            height={elementSize}
            fill={colors[colorIndex]}
          />
        );
        break;
      case 2: // Triangle
        const points = `${x},${y + elementSize} ${x + elementSize / 2},${y} ${x + elementSize},${y + elementSize}`;
        patterns.push(
          <Polygon
            key={`triangle-${i}`}
            points={points}
            fill={colors[colorIndex]}
          />
        );
        break;
    }
  }

  return patterns;
};

// The initials contrast with the address-based colors in both modes.
const ACCOUNT_INK = { dark: '#111827', light: '#FFFFFF' };
const getReadableTextColor = (color: string): string => {
  const hslMatch = color.match(
    /hsl\(\s*(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)%,\s*(-?\d+(?:\.\d+)?)%\s*\)/i
  );

  if (hslMatch) {
    const lightness = parseFloat(hslMatch[3]);
    if (!Number.isNaN(lightness)) {
      return lightness >= 58 ? ACCOUNT_INK.dark : ACCOUNT_INK.light;
    }
  }

  return ACCOUNT_INK.light;
};

export default function AccountAvatar({
  address,
  size = 32,
  showActiveIndicator = false,
  useEnvoiAvatar = true,
  fallbackToGenerated = true,
  account,
  showRekeyIndicator = true,
  style,
}: AccountAvatarProps) {
  const styles = useThemedStyles(createStyles);
  const themeColors = useThemeColors();
  const currentNetwork = useCurrentNetwork();
  const rekeyState = useRekeyState(address, currentNetwork);
  // TASK-458: display-only status from the last refresh, used while chain
  // state loads.
  const displayRekey = useRekeyDisplayStatus(address, currentNetwork);
  const [envoiAvatarUrl, setEnvoiAvatarUrl] = useState<string | null>(null);
  const [avatarError, setAvatarError] = useState<boolean>(false);

  const safeAddress = address || 'default';
  const colors = generateColors(safeAddress);
  const initialsColor = getReadableTextColor(colors[0]);
  const patterns = generatePattern(safeAddress, size);

  // Fallback to initials if SVG fails
  const initials = address?.slice(0, 2).toUpperCase() || '??';

  // Load Envoi avatar if enabled
  useEffect(() => {
    if (!useEnvoiAvatar || !address) {
      return;
    }

    const cacheKey = `${currentNetwork}:${address}`;
    let initialUrl: string | null = null;

    if (account?.avatarUrl) {
      initialUrl = account.avatarUrl;
      setEnvoiAvatarUrl(account.avatarUrl);
      setAvatarError(false);
      avatarUrlCache.set(cacheKey, account.avatarUrl);
    }

    // Check if store already has avatar data for this address (don't use as dependency to avoid loops)
    const store = useWalletStore.getState();
    const storeAccount = store.wallet?.accounts.find(
      (candidate) => candidate.address === address
    );

    const persistedAvatar =
      storeAccount?.avatarUrl ??
      (storeAccount
        ? store.accountStates[storeAccount.id]?.envoiName?.avatar
        : null);

    if (persistedAvatar && persistedAvatar !== initialUrl) {
      initialUrl = persistedAvatar;
      setEnvoiAvatarUrl(persistedAvatar);
      setAvatarError(false);
      avatarUrlCache.set(cacheKey, persistedAvatar);
    } else if (avatarUrlCache.has(cacheKey)) {
      const cachedUrl = avatarUrlCache.get(cacheKey);
      initialUrl = cachedUrl || null;
      setEnvoiAvatarUrl(initialUrl);
      if (cachedUrl) {
        setAvatarError(false);
      }
    }

    // Register callback for this instance
    const updateCallback = (url: string | null) => {
      setEnvoiAvatarUrl(url);
      if (url) {
        setAvatarError(false);
      }
    };

    if (!avatarCallbacks.has(cacheKey)) {
      avatarCallbacks.set(cacheKey, new Set());
    }
    avatarCallbacks.get(cacheKey)!.add(updateCallback);

    if (initialUrl) {
      return () => {
        avatarCallbacks.get(cacheKey)?.delete(updateCallback);
      };
    }

    // Check if already loading
    if (avatarLoadingState.get(cacheKey)) {
      return () => {
        avatarCallbacks.get(cacheKey)?.delete(updateCallback);
      };
    }

    // Start loading
    avatarLoadingState.set(cacheKey, true);

    const loadEnvoiAvatar = async () => {
      try {
        const nameProvider = getActiveNameProvider();
        const avatarUrl =
          (await nameProvider?.getAvatarUrl(address, size > 64)) ?? null;

        // expo-image handles memory + disk caching of the avatar URL directly
        // (via cachePolicy="memory-disk" on the <Image> below), so we no longer
        // pre-download/index avatars ourselves — just hand off the raw URL.
        const finalUrl: string | null = avatarUrl || null;

        // Update shared cache
        avatarUrlCache.set(cacheKey, finalUrl);
        avatarLoadingState.set(cacheKey, false);

        // Notify all instances
        const callbacks = avatarCallbacks.get(cacheKey);
        if (callbacks) {
          callbacks.forEach((callback) => callback(finalUrl));
        }
      } catch (error) {
        console.warn('Failed to load Envoi avatar:', error);

        // Update shared cache with null
        avatarUrlCache.set(cacheKey, null);
        avatarLoadingState.set(cacheKey, false);

        // Notify all instances
        const callbacks = avatarCallbacks.get(cacheKey);
        if (callbacks) {
          callbacks.forEach((callback) => callback(null));
        }
      }
    };

    loadEnvoiAvatar();

    return () => {
      avatarCallbacks.get(cacheKey)?.delete(updateCallback);
    };
    // account?.avatarUrl is read to seed the avatar; include it so a prop-level
    // avatar change re-seeds instead of showing the previous account's avatar.
    // (The store lookup at getState() stays intentionally non-reactive per the
    // note above — it would loop.)
  }, [currentNetwork, address, useEnvoiAvatar, size, account?.avatarUrl]);

  const handleAvatarError = () => {
    setAvatarError(true);
  };

  // Determine what to show
  const shouldShowEnvoiAvatar =
    useEnvoiAvatar && envoiAvatarUrl && !avatarError;
  const shouldShowGenerated =
    fallbackToGenerated && (!useEnvoiAvatar || !envoiAvatarUrl || avatarError);

  // Determine rekey indicator
  const getRekeyIndicator = () => {
    if (!showRekeyIndicator || !account) return null;
    if (
      rekeyState.status !== 'loaded' ||
      displayOverridesLoaded(displayRekey, rekeyState)
    ) {
      // The last refresh saw it signing for itself: no badge. Otherwise stay
      // neutral; a key icon would claim custody chain state hasn't confirmed.
      if (displayRekey?.status === 'self') return null;
      // The last refresh couldn't read the status at all.
      if (displayRekey?.status === 'unknown' && rekeyState.status !== 'loaded')
        return {
          iconName: 'help-circle',
          color: themeColors.textMuted,
          accessibilityLabel: REKEY_UNKNOWN_LABEL,
        };
      return { iconName: 'lock-closed', color: themeColors.textMuted };
    }
    if (!rekeyState.isRekeyed) return null;
    // Neutral, as while loading: neither a key nor a missing one is confirmed.
    if (rekeyState.custodyUnconfirmed)
      return { iconName: 'lock-closed', color: themeColors.textMuted };
    return {
      iconName: rekeyState.canSign ? 'key' : 'lock-closed',
      color: rekeyState.canSign ? themeColors.success : themeColors.warning,
      ink: rekeyState.canSign ? themeColors.onSuccess : themeColors.onWarning,
    };
  };

  const rekeyIndicator = getRekeyIndicator();

  return (
    <View style={[styles.container, { width: size, height: size }, style]}>
      <View
        style={[
          styles.avatar,
          { width: size, height: size, borderRadius: size / 2 },
        ]}
      >
        {shouldShowEnvoiAvatar ? (
          <Image
            source={{ uri: envoiAvatarUrl! }}
            style={[
              styles.envoiAvatar,
              { width: size, height: size, borderRadius: size / 2 },
            ]}
            onError={handleAvatarError}
            contentFit="cover"
            cachePolicy="memory-disk"
            recyclingKey={envoiAvatarUrl}
          />
        ) : shouldShowGenerated ? (
          <>
            <Svg width={size} height={size} style={{ borderRadius: size / 2 }}>
              {/* Background gradient */}
              <Circle
                cx={size / 2}
                cy={size / 2}
                r={size / 2}
                fill={colors[0]}
              />

              {/* Geometric patterns */}
              {patterns}
            </Svg>

            {/* Fallback initials (hidden behind SVG normally) */}
            <View
              style={[
                styles.fallback,
                {
                  width: size,
                  height: size,
                  borderRadius: size / 2,
                },
              ]}
            >
              <Text
                // Sized from the circle, which doesn't grow with the text.
                maxFontSizeMultiplier={1}
                style={[
                  styles.initials,
                  { fontSize: size * 0.4, color: initialsColor },
                ]}
              >
                {initials}
              </Text>
            </View>
          </>
        ) : (
          <View
            style={[
              styles.placeholder,
              {
                width: size,
                height: size,
                borderRadius: size / 2,
                backgroundColor: colors[0],
              },
            ]}
          >
            <Text
              // Sized from the circle, which doesn't grow with the text.
              maxFontSizeMultiplier={1}
              style={[
                styles.initials,
                { fontSize: size * 0.4, color: initialsColor },
              ]}
            >
              {initials}
            </Text>
          </View>
        )}
      </View>

      {/* Active account indicator */}
      {showActiveIndicator && (
        <View
          style={[
            styles.activeIndicator,
            {
              width: size * 0.3,
              height: size * 0.3,
              borderRadius: size * 0.15,
              bottom: -2,
              right: -2,
            },
          ]}
        >
          <Text style={[styles.checkmark, { fontSize: size * 0.2 }]}>✓</Text>
        </View>
      )}

      {/* Rekey indicator, kept to the identicon's top-right grid cell (see
          generatePattern: marks sit on a 4x4 grid of size/4 cells). That cell
          lies mostly outside the circle, so the badge never half-covers a mark
          in the cells beside it. */}
      {rekeyIndicator && (
        <View
          accessible={'accessibilityLabel' in rekeyIndicator}
          accessibilityLabel={
            'accessibilityLabel' in rekeyIndicator
              ? rekeyIndicator.accessibilityLabel
              : undefined
          }
          style={[
            styles.rekeyIndicator,
            {
              width: size * 0.35,
              height: size * 0.35,
              borderRadius: size * 0.175,
              top: -size * 0.1,
              right: -size * 0.1,
              backgroundColor: rekeyIndicator.color,
            },
          ]}
        >
          {/* The glyph sits on the semantic badge fill, not on a theme
              surface, so buttonText is the wrong ink: each coloured fill
              brings its own, and the neutral grey fill takes white. */}
          <Ionicons
            name={rekeyIndicator.iconName as any}
            size={size * 0.2}
            color={rekeyIndicator.ink ?? themeColors.buttonText}
          />
        </View>
      )}
    </View>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: {
      position: 'relative',
    },
    avatar: {
      position: 'relative',
      overflow: 'hidden',
    },
    fallback: {
      position: 'absolute',
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      justifyContent: 'center',
      alignItems: 'center',
      pointerEvents: 'none',
    },
    initials: {
      fontWeight: '600',
      textAlign: 'center',
      textShadowColor: theme.colors.shadow + '59',
      textShadowOffset: { width: 0, height: 1 },
      textShadowRadius: 2,
    },
    activeIndicator: {
      position: 'absolute',
      backgroundColor: theme.colors.primary,
      justifyContent: 'center',
      alignItems: 'center',
      borderWidth: 2,
      borderColor: theme.colors.card,
    },
    checkmark: {
      color: theme.colors.buttonText,
      fontWeight: 'bold',
    },
    rekeyIndicator: {
      position: 'absolute',
      justifyContent: 'center',
      alignItems: 'center',
      borderWidth: 2,
      borderColor: theme.colors.card,
      ...theme.shadows.sm,
    },
    envoiAvatar: {
      position: 'absolute',
      top: 0,
      left: 0,
    },
    placeholder: {
      position: 'absolute',
      top: 0,
      left: 0,
      justifyContent: 'center',
      alignItems: 'center',
    },
  });
