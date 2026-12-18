import React from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { useThemeColors } from '@/hooks/useThemedStyles';

/**
 * Marks a balance that is out of date while it is read again. It takes no
 * height, so the line it sits in keeps its height as it comes and goes.
 */
export function BalanceRefreshIndicator() {
  const colors = useThemeColors();
  return (
    <View style={styles.container}>
      <ActivityIndicator
        size="small"
        color={colors.primaryDark}
        accessible
        accessibilityLabel="Updating balance"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    height: 0,
    justifyContent: 'center',
  },
});
