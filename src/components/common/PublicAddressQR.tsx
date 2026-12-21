import React from 'react';
import QRCode from 'react-native-qrcode-svg';

export function PublicAddressQR({ value }: { value: string }) {
  return (
    <QRCode
      value={value}
      ecl="M"
      size={180}
      quietZone={12}
      backgroundColor="white"
      color="#000000"
    />
  );
}
