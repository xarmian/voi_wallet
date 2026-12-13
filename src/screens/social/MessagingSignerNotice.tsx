import React from 'react';
import { Text, View } from 'react-native';
import { GlassButton } from '@/components/common/GlassButton';
import { useTheme } from '@/contexts/ThemeContext';
import { POST_QUANTUM_UNAVAILABLE_COPY } from '@/services/secure/falcon/postQuantum';
import { useMessagingSigner } from './useMessagingSigner';

export function MessagingSignerNotice({
  signer,
}: {
  signer: ReturnType<typeof useMessagingSigner>;
}) {
  const { theme } = useTheme();
  if (signer.status === 'loading' || signer.canUseMessaging) return null;
  return (
    <View style={{ padding: theme.spacing.md }}>
      <Text style={{ color: theme.colors.text }}>
        {signer.status === 'error'
          ? 'Unable to verify messaging signer. Please try again.'
          : signer.isLedgerBacked
            ? 'Encrypted messaging is not available for Ledger accounts. Please switch to a standard account.'
            : signer.isPostQuantumUnavailable
              ? POST_QUANTUM_UNAVAILABLE_COPY
              : "Encrypted messaging needs the key that signs for this account on Voi, and that key isn't in this wallet."}
      </Text>
      {signer.status === 'error' && (
        <GlassButton label="Retry" onPress={signer.retry} />
      )}
    </View>
  );
}
