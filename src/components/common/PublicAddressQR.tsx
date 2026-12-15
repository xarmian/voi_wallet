import React from 'react';
import QRCode from 'react-native-qrcode-svg';

export function PublicAddressQR({ address }: { address: string }) {
  return (
    <QRCode
      value={address}
      size={180}
      quietZone={12}
      backgroundColor="white"
      color="#000000"
    />
  );
}
