import React from 'react';
import {
  StyleSheet,
  View,
  type ImageStyle,
  type StyleProp,
} from 'react-native';
import { Image } from 'expo-image';
import { Ionicons } from '@/components/common/Ionicons';
import { Theme } from '@/constants/themes';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import type { NetworkConfiguration } from '@/types/network';
import { nativeTokenImage } from '@/utils/nativeTokenImage';

interface NativeTokenIconProps {
  config: Pick<NetworkConfiguration, 'nativeTokenImage'>;
  style?: StyleProp<ImageStyle>;
}

/**
 * A network's native token image, or a generic token mark for a network with
 * none (a custom network): the mark an asset without an image shows.
 */
export default function NativeTokenIcon({
  config,
  style,
}: NativeTokenIconProps) {
  const styles = useThemedStyles(createStyles);
  if (config.nativeTokenImage)
    return (
      <Image source={nativeTokenImage(config.nativeTokenImage)} style={style} />
    );
  const width = StyleSheet.flatten(style)?.width;
  const size = typeof width === 'number' ? Math.round(width / 2) : 24;
  return (
    <View testID="native-token-generic-icon" style={[style, styles.generic]}>
      <Ionicons name="disc" size={size} color={styles.generic.color} />
    </View>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    generic: {
      justifyContent: 'center',
      alignItems: 'center',
      backgroundColor: theme.colors.surface,
      color: theme.colors.primary,
    },
  });
