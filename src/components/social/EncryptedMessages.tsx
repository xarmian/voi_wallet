import React from 'react';
import { Text, View } from 'react-native';
import { Ionicons } from '@/components/common/Ionicons';
import { useTheme } from '@/contexts/ThemeContext';

export function EncryptedMessages() {
  const { theme } = useTheme();
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 7,
        paddingVertical: 8,
      }}
    >
      <Ionicons
        name="lock-closed-outline"
        size={14}
        color={theme.colors.text}
      />
      <Text style={[theme.typography.caption, { color: theme.colors.text }]}>
        Encrypted messages
      </Text>
    </View>
  );
}
