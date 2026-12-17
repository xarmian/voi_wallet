import React from 'react';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons } from '@/components/common/Ionicons';
import { useTheme } from '@/contexts/ThemeContext';

export function GroupAvatar({
  address,
  size = 48,
}: {
  address: string;
  size?: number;
}) {
  const {
    theme: { colors },
  } = useTheme();
  const palette = [
    colors.primaryLight,
    colors.infoLight,
    colors.successLight,
    colors.warningLight,
    colors.errorLight,
  ];
  const hash = Array.from(address).reduce(
    (n, c) => (n * 31 + c.charCodeAt(0)) >>> 0,
    0
  );
  return (
    <LinearGradient
      colors={[colors.buttonText + '35', colors.buttonText + '00']}
      start={{ x: 0, y: 0 }}
      end={{ x: 1, y: 1 }}
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        backgroundColor: palette[hash % palette.length],
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <Ionicons name="people" size={size / 2} color={colors.text} />
    </LinearGradient>
  );
}
