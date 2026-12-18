import React from 'react';
import { SafeAreaView } from 'react-native-safe-area-context';
import { NFTBackground } from './NFTBackground';

export function CoastSafeArea(
  props: React.ComponentProps<typeof SafeAreaView>
) {
  return (
    <NFTBackground>
      <SafeAreaView {...props} />
    </NFTBackground>
  );
}
