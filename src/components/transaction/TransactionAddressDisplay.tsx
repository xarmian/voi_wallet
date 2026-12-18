import React, { useState, useEffect } from 'react';
import { StyleSheet } from 'react-native';
import WholeWordText from '@/components/common/WholeWordText';
import { getEnvoi, EnvoiNameInfo } from '@/services/envoi';
import { formatAddressSync, formatAddress } from '@/utils/address';

interface TransactionAddressDisplayProps {
  address: string;
  isOutgoing: boolean;
  style?: any;
  addressStyle?: any;
  nameStyle?: any;
  showDirection?: boolean;
}

export default function TransactionAddressDisplay({
  address,
  isOutgoing,
  style,
  addressStyle,
  nameStyle,
  showDirection = true,
}: TransactionAddressDisplayProps) {
  const [nameInfo, setNameInfo] = useState<EnvoiNameInfo | null>(null);

  useEffect(() => {
    let mounted = true;

    const loadName = async () => {
      if (!address) return;

      try {
        const envoiService = getEnvoi();
        const result = (await envoiService?.getName(address)) ?? null;

        if (mounted) {
          setNameInfo(result);
        }
      } catch (error) {
        console.warn('Failed to load Envoi name:', error);
        if (mounted) {
          setNameInfo(null);
        }
      }
    };

    loadName();

    return () => {
      mounted = false;
    };
  }, [address]);

  const getFormattedAddress = () => {
    return formatAddressSync(address, nameInfo, {
      prefixLength: 6,
      suffixLength: 4,
    });
  };

  const formatted = getFormattedAddress();
  const direction = showDirection ? (isOutgoing ? 'To: ' : 'From: ') : '';

  return (
    <WholeWordText style={[styles.line, style]}>
      {direction}
      {nameInfo?.name ? (
        <>
          <WholeWordText style={nameStyle}>{nameInfo.name}</WholeWordText>
          {addressStyle && (
            <WholeWordText style={[styles.address, addressStyle]}>
              {' '}
              ({formatAddress(address)})
            </WholeWordText>
          )}
        </>
      ) : (
        <WholeWordText style={[styles.address, addressStyle]}>
          {formatted.displayText}
        </WholeWordText>
      )}
    </WholeWordText>
  );
}

const styles = StyleSheet.create({
  line: { flexShrink: 1 },
  address: { fontVariant: ['tabular-nums'] },
});
