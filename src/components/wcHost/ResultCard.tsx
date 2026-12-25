import { NFTBackground } from '@/components/common/NFTBackground';
import { GlassSurface } from '@/components/common/GlassSurface';
import React, { useEffect, useRef, useState } from 'react';
import {
  Alert,
  Linking,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@/components/common/Ionicons';
import { useTheme } from '@/contexts/ThemeContext';
import type { Theme } from '@/constants/themes';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import {
  useAppSwitcherProtection,
  useSecureScreen,
} from '@/hooks/useSecureScreen';
import type { QueueResult } from '@/services/walletconnect/requestQueue';
import type {
  ReturnOutcome,
  ReturnPlan,
} from '@/services/walletconnect/returnToDapp';
import { copyToClipboard } from '@/utils/clipboard';
import {
  HOST_DONE_LABEL,
  resultActionLabel,
  returnFailedLine,
  returnHint,
  returnLabel,
  signedCardCopy,
  waitingLine,
} from './hostCopy';

/** A signed card names transaction ids: kept out of captures like the review. */
function SignedPrivacyGuard(): null {
  useSecureScreen();
  useAppSwitcherProtection();
  return null;
}

const TONE_ICON = {
  success: 'checkmark-circle',
  declined: 'close-circle',
  ended: 'alert-circle',
} as const;

/** The one result shown after a WalletConnect request ends. */
export default function ResultCard({
  result,
  waiting,
  onDismiss,
  plan = null,
  onReturn,
}: {
  result: QueueResult;
  /** Requests waiting behind this result. */
  waiting: number;
  onDismiss: () => void;
  /** The return to the dApp the host offers now; recomputed every render. */
  plan?: ReturnPlan | null;
  onReturn?: () => Promise<ReturnOutcome>;
}) {
  const { theme } = useTheme();
  const styles = useThemedStyles(createStyles);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // Only on the person's tap; after a failed open the card offers Done only.
  const offersReturn =
    !!onReturn &&
    !failed &&
    (plan?.kind === 'background' || plan?.kind === 'open');
  const returnLine = failed
    ? returnFailedLine(result.dapp)
    : plan?.kind === 'hint'
      ? returnHint(result.dapp)
      : null;
  const onReturnPress = async () => {
    if (busy || !onReturn) return;
    setBusy(true);
    try {
      const outcome = await onReturn();
      if (outcome === 'failed' && mounted.current) setFailed(true);
    } finally {
      if (mounted.current) setBusy(false);
    }
  };
  const tone = result.tone ?? 'ended';
  const signed = result.signed
    ? signedCardCopy(result.signed, result.dapp)
    : null;
  const more = signed ? waitingLine(waiting) : null;
  const toneColor =
    tone === 'success'
      ? theme.colors.success
      : tone === 'declined'
        ? theme.colors.warning
        : theme.colors.error;
  return (
    <NFTBackground>
      <SafeAreaView edges={['top', 'bottom']} style={styles.card}>
        {result.signed && <SignedPrivacyGuard />}
        <ScrollView contentContainerStyle={styles.body}>
          <GlassSurface level={2} style={styles.summary}>
            <View style={[styles.icon, { backgroundColor: toneColor + '20' }]}>
              <Ionicons name={TONE_ICON[tone]} size={48} color={toneColor} />
            </View>
            <Text style={styles.title}>{result.title}</Text>
            {result.message && (
              <Text style={styles.message}>{result.message}</Text>
            )}
            {signed && (
              <>
                <Text style={styles.message}>{signed.sentLine}</Text>
                {signed.partialLine && (
                  <Text style={styles.message}>{signed.partialLine}</Text>
                )}
                {signed.rows.map((row, index) => (
                  <View key={index} style={styles.row}>
                    <Text style={styles.rowLabel}>{row.label}</Text>
                    {row.txId ? (
                      <TouchableOpacity
                        style={styles.target}
                        accessibilityRole="button"
                        accessibilityHint="Copies the transaction ID"
                        onPress={() =>
                          void copyToClipboard(
                            row.txId!,
                            'Transaction ID copied to clipboard'
                          )
                        }
                      >
                        <Text style={styles.rowId}>{row.idLine}</Text>
                      </TouchableOpacity>
                    ) : (
                      <Text style={styles.rowId}>{row.idLine}</Text>
                    )}
                    {row.explorerUrl && (
                      <TouchableOpacity
                        style={styles.target}
                        accessibilityRole="link"
                        onPress={() => {
                          Linking.openURL(row.explorerUrl!).catch(() =>
                            Alert.alert(
                              'Error',
                              'Unable to open explorer link.'
                            )
                          );
                        }}
                      >
                        <Text style={styles.link}>View in explorer</Text>
                      </TouchableOpacity>
                    )}
                  </View>
                ))}
                {signed.note && <Text style={styles.note}>{signed.note}</Text>}
                {more && <Text style={styles.note}>{more}</Text>}
              </>
            )}
            {returnLine && <Text style={styles.note}>{returnLine}</Text>}
          </GlassSurface>
        </ScrollView>
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityState={{ disabled: busy }}
          disabled={busy}
          style={[styles.button, busy && styles.buttonBusy]}
          onPress={offersReturn ? () => void onReturnPress() : onDismiss}
        >
          <Text style={styles.buttonText}>
            {offersReturn
              ? returnLabel(result.dapp)
              : resultActionLabel(waiting)}
          </Text>
        </TouchableOpacity>
        {offersReturn && (
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityState={{ disabled: busy }}
            disabled={busy}
            style={[styles.secondaryButton, busy && styles.buttonBusy]}
            onPress={onDismiss}
          >
            <Text style={styles.secondaryButtonText}>{HOST_DONE_LABEL}</Text>
          </TouchableOpacity>
        )}
      </SafeAreaView>
    </NFTBackground>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    card: { flex: 1, padding: 16 },
    body: { alignItems: 'center', gap: 12, paddingVertical: 24 },
    summary: {
      alignSelf: 'stretch',
      alignItems: 'center',
      borderRadius: theme.borderRadius.xl,
      padding: 16,
      gap: 12,
    },
    icon: { padding: 12, borderRadius: theme.borderRadius.xl },
    target: { minHeight: 44, justifyContent: 'center' },
    title: {
      color: theme.colors.text,
      fontSize: 22,
      fontWeight: '700',
      textAlign: 'center',
    },
    message: {
      color: theme.colors.textSecondary,
      fontSize: theme.typography.body.fontSize,
      textAlign: 'center',
    },
    row: {
      alignSelf: 'stretch',
      gap: 4,
      borderTopColor: theme.colors.border,
      borderTopWidth: StyleSheet.hairlineWidth,
      paddingTop: 10,
    },
    rowLabel: {
      color: theme.colors.text,
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
    },
    rowId: {
      color: theme.colors.textSecondary,
      fontSize: theme.typography.body.fontSize,
      fontFamily: 'monospace',
    },
    link: {
      color: theme.colors.primaryDark,
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
    },
    note: {
      color: theme.colors.textSecondary,
      fontSize: theme.typography.body.fontSize,
      textAlign: 'center',
    },
    button: {
      backgroundColor: theme.colors.primary,
      borderRadius: theme.borderRadius.lg,
      paddingVertical: 14,
      alignItems: 'center',
      minHeight: 48,
      borderWidth: 1,
      borderColor: theme.colors.glassBorder,
    },
    buttonText: {
      color: theme.colors.buttonText,
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      textAlign: 'center',
      paddingHorizontal: 12,
    },
    buttonBusy: { opacity: 0.5 },
    secondaryButton: {
      borderRadius: theme.borderRadius.lg,
      paddingVertical: 14,
      marginTop: 8,
      alignItems: 'center',
      backgroundColor: theme.glassLevels[2].fill,
    },
    secondaryButtonText: {
      color: theme.colors.primaryDark,
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
    },
  });
