import { GlassSurface } from '@/components/common/GlassSurface';
import React, { useState } from 'react';
import { Alert, Text } from 'react-native';
import { GlassButton } from '@/components/common/GlassButton';
import { useTheme } from '@/contexts/ThemeContext';
import { POST_QUANTUM_UNAVAILABLE_COPY } from '@/services/secure/falcon/postQuantum';
import { isSigningCanceled } from '@/services/auth/userRejection';
import { LedgerAccountError } from '@/types/wallet';
import { MessagingKeyUnavailableError } from '@/services/messaging/keyRegistry';
import {
  LedgerChatKeyLockedError,
  LedgerChatKeyMismatchError,
  LedgerNotDeterministicError,
} from '@/services/messaging/ledgerChatKey';
import type { useMessagingSigner } from './useMessagingSigner';

function unlockMessage(error: unknown) {
  if (
    error instanceof LedgerAccountError ||
    error instanceof LedgerChatKeyLockedError ||
    error instanceof LedgerChatKeyMismatchError ||
    error instanceof LedgerNotDeterministicError
  )
    return error.message;
  if (error instanceof MessagingKeyUnavailableError)
    return "Couldn't check your chat key. Check your connection and try again.";
  return 'Check your Ledger and try again.';
}

export function MessagingSignerNotice({
  signer,
}: {
  signer: ReturnType<typeof useMessagingSigner>;
}) {
  const { theme } = useTheme();
  const [busy, setBusy] = useState(false);
  async function unlock() {
    setBusy(true);
    try {
      await signer.unlock();
    } catch (error) {
      if (!isSigningCanceled(error))
        Alert.alert('Ledger', unlockMessage(error));
    } finally {
      setBusy(false);
    }
  }
  if (signer.status === 'loading' || signer.canUseMessaging) return null;
  return (
    <GlassSurface
      level={2}
      style={{
        margin: theme.spacing.md,
        borderRadius: theme.borderRadius.lg,
        gap: theme.spacing.sm,
        padding: theme.spacing.md,
      }}
    >
      <Text style={{ color: theme.colors.text }}>
        {signer.status === 'error'
          ? 'Unable to verify messaging signer. Please try again.'
          : signer.isLedgerLocked
            ? 'Your chat key comes from your Ledger. Approve its request on the device to read and send messages on this phone. The first time, your Ledger asks twice for the same request. Approve a chat key request only when Voi Wallet asks for it.'
            : signer.isPostQuantumUnavailable
              ? POST_QUANTUM_UNAVAILABLE_COPY
              : "Encrypted messaging needs the key that signs for this account on Voi, and that key isn't in this wallet."}
      </Text>
      {signer.isLedgerLocked && (
        <GlassButton
          label="Unlock with Ledger"
          onPress={unlock}
          disabled={busy}
        />
      )}
      {signer.status === 'error' && (
        <GlassButton label="Retry" onPress={signer.retry} />
      )}
    </GlassSurface>
  );
}
