import { requireOptionalNativeModule } from 'expo';
import { createElement, useEffect, useState } from 'react';
import {
  AccessibilityInfo,
  Platform,
  type ColorValue,
  type ViewProps,
} from 'react-native';

function loadGlass(): typeof import('expo-glass-effect') {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- Importing the view before the module check breaks older binaries.
  return require('expo-glass-effect');
}

let available: boolean | undefined;
// The last reduce-transparency value read, so surfaces mounted later start
// with it instead of flashing the fallback until their own read resolves.
let lastReduceTransparency: boolean | undefined;

export function canUseNativeGlass(): boolean {
  if (available !== undefined) return available;
  try {
    available =
      Platform.OS === 'ios' &&
      !!requireOptionalNativeModule('ExpoGlassEffect') &&
      loadGlass().isGlassEffectAPIAvailable() &&
      loadGlass().isLiquidGlassAvailable();
  } catch {
    available = false;
  }
  return available;
}

export function useNativeGlass(): boolean {
  const supported = canUseNativeGlass();
  const [reduced, setReduced] = useState(() => lastReduceTransparency ?? true);

  useEffect(() => {
    if (!supported) return;
    // A newer preference change takes precedence over the pending initial read.
    let pending = true;
    const subscription = AccessibilityInfo.addEventListener(
      'reduceTransparencyChanged',
      (enabled) => {
        pending = false;
        lastReduceTransparency = enabled;
        setReduced(enabled);
      }
    );
    AccessibilityInfo.isReduceTransparencyEnabled()
      .then((enabled) => {
        if (!pending) return;
        lastReduceTransparency = enabled;
        setReduced(enabled);
      })
      .catch(() => {
        // Keep the fallback if the preference is unavailable.
      });
    return () => {
      pending = false;
      subscription.remove();
    };
  }, [supported]);

  return supported && !reduced;
}

interface NativeGlassProps extends ViewProps {
  glassEffectStyle?: 'regular' | 'clear';
  tintColor?: ColorValue;
  isInteractive?: boolean;
  colorScheme: 'light' | 'dark';
}

export function NativeGlassView(props: NativeGlassProps) {
  return canUseNativeGlass()
    ? createElement(loadGlass().GlassView, props)
    : null;
}
