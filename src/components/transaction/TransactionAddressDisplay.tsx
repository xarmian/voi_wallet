import React, { useState, useEffect } from 'react';
import { Text, StyleSheet } from 'react-native';
import WholeWordText from '@/components/common/WholeWordText';
import { getActiveNameProvider, type NameInfo } from '@/services/names';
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
  const [nameInfo, setNameInfo] = useState<NameInfo | null>(null);

  useEffect(() => {
    let mounted = true;

    const loadName = async () => {
      if (!address) return;

      try {
        const nameProvider = getActiveNameProvider();
        const result = (await nameProvider?.getName(address)) ?? null;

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
          <Text style={nameStyle}>{nameInfo.name}</Text>
          {addressStyle && (
            <Text style={[styles.address, addressStyle]}>
              {' '}
              ({formatAddress(address)})
            </Text>
          )}
        </>
      ) : (
        <Text style={[styles.address, addressStyle]}>
          {formatted.displayText}
        </Text>
      )}
    </WholeWordText>
  );
}

const styles = StyleSheet.create({
  line: { flexShrink: 1 },
  address: { fontVariant: ['tabular-nums'] },
});
