import React from 'react';
import { View, StyleSheet, ViewStyle } from 'react-native';
import { useTheme } from '@/contexts/ThemeContext';
import { GlassSurface, glassLevelByVariant } from './GlassSurface';

export type BlurVariant = 'light' | 'medium' | 'heavy' | 'chromatic';

interface BlurredContainerProps {
  children: React.ReactNode;
  /** Glass intensity variant - uses theme presets */
  variant?: BlurVariant;
  /** Custom intensity (overrides variant) */
  intensity?: number;
  style?: any;
  borderRadius?: number;
  /** Deprecated - use variant instead */
  opacity?: number;
  tint?: 'light' | 'dark' | 'default';
  /** Show top highlight gradient for glass depth effect */
  showHighlight?: boolean;
  /** Show inner border for glass edge effect */
  showInnerBorder?: boolean;
  /** Custom background color (overrides glass effect) */
  backgroundColor?: string;
  /** Disable blur (use inside FlatList/VirtualizedList to avoid Android crashes) */
  disableBlur?: boolean;
}

export const BlurredContainer: React.FC<BlurredContainerProps> = ({
  children,
  variant = 'medium',
  intensity,
  style,
  borderRadius,
  tint = 'default',
  showHighlight = true,
  showInnerBorder = false,
  backgroundColor,
  disableBlur = false,
}) => {
  const { theme } = useTheme();
  const level = glassLevelByVariant[variant];
  const layout: ViewStyle = StyleSheet.flatten(style) ?? {};
  const radius = borderRadius ?? layout.borderRadius ?? 0;

  return (
    <GlassSurface
      level={level}
      noBlur={disableBlur}
      intensity={intensity}
      tint={tint}
      fill={backgroundColor}
      highlight={showHighlight}
      style={[style, { borderRadius: radius, backgroundColor: 'transparent' }]}
    >
      {showInnerBorder && (
        <View
          pointerEvents="none"
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={[
            StyleSheet.absoluteFill,
            {
              borderRadius: radius,
              borderColor: theme.glassLevels[level].highlight,
              borderWidth: 1,
            },
          ]}
        />
      )}
      <View
        style={[
          styles.content,
          {
            flexDirection: layout.flexDirection,
            justifyContent: layout.justifyContent,
            alignItems: layout.alignItems,
            alignSelf: layout.alignSelf,
            flexWrap: layout.flexWrap,
            gap: layout.gap,
          },
        ]}
      >
        {children}
      </View>
    </GlassSurface>
  );
};

const styles = StyleSheet.create({
  content: {
    position: 'relative',
    zIndex: 1,
    width: '100%',
  },
});
