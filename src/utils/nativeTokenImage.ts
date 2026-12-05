import type { ImageSourcePropType, ImageURISource } from 'react-native';

/** expo-image accepts mutable source arrays; RN's public image type is readonly. */
export function nativeTokenImage(
  source: ImageSourcePropType | undefined
): number | ImageURISource | ImageURISource[] | undefined {
  return Array.isArray(source)
    ? [...source]
    : (source as number | ImageURISource | undefined);
}
