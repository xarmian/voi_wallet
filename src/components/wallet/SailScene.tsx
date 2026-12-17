import React from 'react';
import { StyleSheet, View } from 'react-native';
import { CoastBackdrop } from '@/components/common/CoastBackdrop';

// The hero crop puts the sails on the right and mist behind the value.
export function SailScene({ subdued = false }: { subdued?: boolean }) {
  return (
    <View
      testID="sail-scene"
      pointerEvents="none"
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
      style={[styles.scene, subdued && styles.subdued]}
    >
      <CoastBackdrop variant="hero" />
    </View>
  );
}

const styles = StyleSheet.create({
  scene: { ...StyleSheet.absoluteFill, margin: 1, overflow: 'hidden' },
  subdued: { opacity: 0.1 },
});
