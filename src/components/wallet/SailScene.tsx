import React from 'react';
import { StyleSheet, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { useTheme } from '@/contexts/ThemeContext';
import { CoastBackdrop } from '@/components/common/CoastBackdrop';

// The hero crop puts the sails on the right and mist behind the value.
export function SailScene({ subdued = false }: { subdued?: boolean }) {
  const { theme } = useTheme();
  const { mist } = theme.backdrop;
  const veil = `${mist}DC`;
  return (
    <View
      testID="sail-scene"
      pointerEvents="none"
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
      style={styles.scene}
    >
      <CoastBackdrop variant="hero" />
      <LinearGradient
        colors={[veil, veil, subdued ? veil : `${mist}00`]}
        locations={[0, 0.52, 0.62]}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 0 }}
        style={StyleSheet.absoluteFill}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  scene: { ...StyleSheet.absoluteFill, margin: 1, overflow: 'hidden' },
});
