import React, { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Image } from 'expo-image';
import { Theme } from '@/constants/themes';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import type { SwapToken } from '@/services/swap/types';
import type { NetworkId } from '@/types/network';
import {
  getTokenImageSource,
  type TokenImageSource,
} from '@/utils/tokenImages';

interface SwapTokenIconProps {
  token?: SwapToken;
  networkId?: NetworkId;
  /** The icon's width and height. */
  size: number;
  /** The letter's size, the theme's body size by default. */
  fontSize?: number;
  /** Gives the letter when the token is missing or has no symbol. */
  fallbackSymbol?: string;
  /** Wins over the token's own image. */
  logoUrl?: string;
}

/** A swap token's round image, or its first letter when no image can be shown. */
export function SwapTokenIcon({
  token,
  networkId,
  size,
  fontSize,
  fallbackSymbol,
  logoUrl,
}: SwapTokenIconProps) {
  const styles = useThemedStyles(createStyles);
  let source: TokenImageSource = null;
  if (logoUrl) source = { type: 'uri', uri: logoUrl };
  else if (token) source = getTokenImageSource(token, networkId);

  // The link that failed, not a flag: a list reuses its rows for other tokens.
  const uri = source?.type === 'uri' ? source.uri : undefined;
  const [failedUri, setFailedUri] = useState<string>();
  if (failedUri && failedUri !== uri) setFailedUri(undefined);

  const round = { width: size, height: size, borderRadius: size / 2 };

  if (source?.type === 'local')
    return <Image source={source.source} style={round} />;
  if (uri && uri !== failedUri)
    return (
      <Image
        source={{ uri }}
        style={round}
        contentFit="cover"
        cachePolicy="memory-disk"
        recyclingKey={uri}
        placeholder={require('../../../assets/icon.png')}
        onError={() => setFailedUri(uri)}
      />
    );
  return (
    <View style={[styles.circle, round]}>
      <Text style={[styles.letter, fontSize !== undefined && { fontSize }]}>
        {(token?.symbol || fallbackSymbol)?.[0]}
      </Text>
    </View>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    circle: {
      backgroundColor: theme.colors.primary + '20',
      alignItems: 'center',
      justifyContent: 'center',
    },
    letter: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '700',
      color: theme.colors.primaryDark,
    },
  });
