import React, { useState, useEffect } from 'react';
import { Text, StyleSheet } from 'react-native';
import WholeWordText from '@/components/common/WholeWordText';
import { getNameProvider, type NameInfo } from '@/services/names';
import { useCurrentNetwork } from '@/store/networkStore';
import { formatAddressSync, formatAddress } from '@/utils/address';

interface TransactionAddressDisplayProps {
  address: string;
  names?: ReadonlyMap<string, NameInfo | null>;
  isOutgoing: boolean;
  style?: any;
  addressStyle?: any;
  nameStyle?: any;
  showDirection?: boolean;
}

export default function TransactionAddressDisplay({
  names,
  ...props
}: TransactionAddressDisplayProps) {
  if (names) {
    return (
      <AddressText {...props} nameInfo={names.get(props.address) ?? null} />
    );
  }
  return <AddressLookup {...props} />;
}

function AddressLookup(props: TransactionAddressDisplayProps) {
  const { address } = props;
  const currentNetwork = useCurrentNetwork();
  // The last finished lookup, tagged with the network and address it was made
  // for; shown only while both still match, so a network switch never shows
  // the previous network's name.
  const [lookup, setLookup] = useState<{
    key: string;
    nameInfo: NameInfo | null;
  } | null>(null);
  const lookupKey = `${currentNetwork}:${address}`;
  const nameInfo = lookup?.key === lookupKey ? lookup.nameInfo : null;

  useEffect(() => {
    if (!address) return;
    let mounted = true;
    (async () => {
      let result: NameInfo | null = null;
      try {
        const nameProvider = getNameProvider(currentNetwork);
        result = (await nameProvider?.getName(address)) ?? null;
      } catch {
        console.warn('Failed to load the address name');
      }
      if (mounted) setLookup({ key: lookupKey, nameInfo: result });
    })();
    return () => {
      mounted = false;
    };
  }, [address, currentNetwork, lookupKey]);

  return <AddressText {...props} nameInfo={nameInfo} />;
}

function AddressText({
  address,
  isOutgoing,
  style,
  addressStyle,
  nameStyle,
  showDirection = true,
  nameInfo,
}: TransactionAddressDisplayProps & { nameInfo: NameInfo | null }) {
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
