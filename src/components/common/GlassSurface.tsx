import React from 'react';
import { Platform, StyleSheet, View, type ViewProps } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { blurIntensity } from '@/constants/themes';
import { useTheme } from '@/contexts/ThemeContext';
import { SafeBlurView, useBlurMounted } from './SafeBlurView';

export const glassLevelByVariant = {
  light: 1,
  medium: 2,
  heavy: 3,
  chromatic: 2,
} as const;

interface GlassSurfaceProps extends ViewProps {
  level: 1 | 2 | 3;
  /** Enable native blur on Android 12 and later for large, non-recycled surfaces. */
  blur?: boolean;
  /** Never mount a native blur view, on any platform (recycled list rows). */
  noBlur?: boolean;
  intensity?: number;
  tint?: 'light' | 'dark' | 'default';
  fill?: string;
  edgeColor?: string;
}

/** Copy just the shape to absolute paint layers, never layout or padding. */
export function glassCorners(style: ViewProps['style']) {
  const {
    borderRadius,
    borderTopLeftRadius,
    borderTopRightRadius,
    borderBottomLeftRadius,
    borderBottomRightRadius,
  } = StyleSheet.flatten(style) ?? {};
  return {
    borderRadius,
    borderTopLeftRadius,
    borderTopRightRadius,
    borderBottomLeftRadius,
    borderBottomRightRadius,
  };
}

export function GlassSurface({
  level,
  blur = false,
  noBlur = false,
  intensity,
  tint,
  fill,
  edgeColor,
  style,
  children,
  ...props
}: GlassSurfaceProps) {
  const { theme } = useTheme();
  const material = theme.glassLevels[level];
  const blurMounted = useBlurMounted({ blur, disabled: noBlur });
  const defaultFill =
    Platform.OS === 'android' && !blurMounted
      ? material.solidFill
      : material.fill;
  const layout = StyleSheet.flatten(style);
  // A semantic outline supplied by the caller already surrounds the fill.
  const edge =
    edgeColor ?? (layout?.borderWidth ? 'transparent' : material.border);
  return (
    <View {...props} style={[styles.surface, style]}>
      <SafeBlurView
        blur={blur}
        disabled={noBlur}
        intensity={intensity ?? blurIntensity(material)}
        tint={tint && tint !== 'default' ? tint : theme.mode}
        style={StyleSheet.absoluteFill}
        pointerEvents="none"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        <LinearGradient
          colors={[
            material.specular,
            'transparent',
            'transparent',
            material.specular,
          ]}
          locations={[0, 0.45, 0.86, 1]}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
          style={[
            StyleSheet.absoluteFill,
            {
              backgroundColor: fill ?? defaultFill,
              ...glassCorners(layout),
              borderWidth: 1,
              borderColor: edge,
            },
          ]}
        />
      </SafeBlurView>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({ surface: { overflow: 'hidden' } });
