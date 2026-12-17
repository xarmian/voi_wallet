import { GlassSurface } from '@/components/common/GlassSurface';
import { CoastSafeArea } from '@/components/common/CoastSafeArea';
import React, { useState, useRef, useEffect } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
  Alert,
  useWindowDimensions,
} from 'react-native';

import { Ionicons } from '@/components/common/Ionicons';
import * as Clipboard from 'expo-clipboard';
import MnemonicDisplay from './MnemonicDisplay';
import MnemonicVerification from './MnemonicVerification';
import { useTheme } from '@/contexts/ThemeContext';
import { useEnlargedText, wordFitMultiplier } from '@/hooks/useEnlargedText';
import { useSecureScreen } from '@/hooks/useSecureScreen';
import {
  scheduleClipboardClear,
  ClipboardClearHandle,
} from '@/utils/clipboardAutoClear';

/**
 * Outcome of the backup step, handed to the host so it can persist
 * `backupVerified` correctly (DR-11).
 *
 * `verified` is true ONLY when the user completed the word quiz. Skipping, or
 * a plain "I've saved it" acknowledgement, reports false — the host must then
 * persist the account as un-backed-up and surface the Home warning banner.
 */
export interface MnemonicBackupResult {
  verified: boolean;
}

interface MnemonicBackupFlowProps {
  mnemonic: string;
  onBackupConfirmed: (result: MnemonicBackupResult) => void;
  title?: string;
  subtitle?: string;
  showCopyOption?: boolean;
  requireVerification?: boolean;
  /**
   * When verification is required, also offer a "Skip for now" escape (DR-2).
   * Skipping still completes the flow, but reports `verified: false`.
   */
  allowSkipVerification?: boolean;
  onBack?: () => void;
}

export default function MnemonicBackupFlow({
  mnemonic,
  onBackupConfirmed,
  title = 'Your Recovery Phrase',
  subtitle = 'Your recovery phrase is the key to your wallet. Keep it safe and secure.',
  showCopyOption = false,
  requireVerification = false,
  allowSkipVerification = true,
  onBack,
}: MnemonicBackupFlowProps) {
  const [hasCopied, setHasCopied] = useState(false);
  const [isVerificationStep, setIsVerificationStep] = useState(false);
  const { theme } = useTheme();
  const enlarged = useEnlargedText();
  const { width } = useWindowDimensions();
  const clipboardClearRef = useRef<ClipboardClearHandle | null>(null);
  const mountedRef = useRef(true);
  // Monotonic per-copy token: only the latest tap's continuation is allowed to
  // install/keep a clear handle, so a superseded copy can't leak a timer.
  const copyGenRef = useRef(0);
  // Id of the ~3s "Copied!" UI reset timer, so we can clear it on unmount.
  const hasCopiedTimeoutRef = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined
  );
  // Serializes every clipboard read/write/clear for this component so native
  // ops can't complete out of order. Each copy chains onto the previous.
  const clipboardOpLock = useRef<Promise<void>>(Promise.resolve());

  // Block OS screenshots / screen recordings for as long as the recovery phrase
  // is displayed. This component-level guard covers every host screen that
  // renders the backup flow; it is idempotent with any guard the host also
  // applies (each guard uses a unique key — see useSecureScreen).
  useSecureScreen();

  // On unmount, wipe the recovery phrase from the clipboard if it's still there
  // (and cancel the pending auto-clear timer).
  useEffect(() => {
    return () => {
      // Mark unmounted so an in-flight handleCopy wipes the clipboard itself
      // instead of scheduling a timer that would outlive this component.
      mountedRef.current = false;
      clipboardClearRef.current?.clearNow();
      clipboardClearRef.current = null;
      // Clear the pending "Copied!" UI reset timer so it can't fire after unmount.
      if (hasCopiedTimeoutRef.current) {
        clearTimeout(hasCopiedTimeoutRef.current);
      }
    };
  }, []);

  const handleCopy = async () => {
    // Assign this tap's generation synchronously (before the serialized body
    // runs) so rapid taps are ordered and a superseded tap bails without ever
    // touching the clipboard or showing duplicate UI.
    const gen = ++copyGenRef.current;

    // Chain the whole copy onto the op-lock so clipboard writes for this
    // component are strictly serialized (no out-of-order native writes).
    clipboardOpLock.current = clipboardOpLock.current
      .catch(() => {}) // a prior op's failure must not break the chain
      .then(async () => {
        // Superseded by a newer tap before we got our turn → do nothing.
        if (gen !== copyGenRef.current) return;

        // Cancel any previously scheduled clear before we overwrite the
        // clipboard, so a stale handle can never wipe the fresh content.
        clipboardClearRef.current?.cancel();
        clipboardClearRef.current = null;

        try {
          await Clipboard.setStringAsync(mnemonic);

          // A newer copy superseded this one while we awaited → do nothing (the
          // newer tap owns the clipboard + its clear handle; bailing avoids a
          // double-schedule / leaked timer).
          if (gen !== copyGenRef.current) return;

          if (!mountedRef.current) {
            // Unmounted mid-copy: the phrase is on the clipboard but our unmount
            // cleanup already ran. Wipe it now (check-then-clear) and don't
            // schedule a timer that would outlive this component.
            void scheduleClipboardClear(mnemonic, 0).clearNow();
            return;
          }

          // Keep only ONE "Copied!" UI timer pending at a time.
          if (hasCopiedTimeoutRef.current) {
            clearTimeout(hasCopiedTimeoutRef.current);
          }
          setHasCopied(true);
          Alert.alert('Copied!', 'Recovery phrase copied to clipboard');

          // Auto-clear from the OS clipboard after 60s unless the user copied
          // something else. The generation token guarantees this is the only
          // live handle.
          clipboardClearRef.current = scheduleClipboardClear(mnemonic);

          hasCopiedTimeoutRef.current = setTimeout(
            () => setHasCopied(false),
            3000
          );
        } catch {
          Alert.alert('Error', 'Failed to copy to clipboard');
        }
      });

    // Await this copy's turn (the body handles its own errors, so this never
    // rejects).
    await clipboardOpLock.current;
  };

  const handleVerified = () => {
    Alert.alert(
      'Verification Successful!',
      'You have successfully backed up your recovery phrase.',
      [
        {
          text: 'Continue',
          onPress: () => onBackupConfirmed({ verified: true }),
        },
      ]
    );
  };

  const handleSkipVerification = () => {
    Alert.alert(
      'Skip verification?',
      'Your account will be marked as not backed up until you confirm your recovery phrase. Anyone who loses this device without the phrase written down loses the funds in this account.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Skip for now',
          style: 'destructive',
          onPress: () => onBackupConfirmed({ verified: false }),
        },
      ]
    );
  };

  const handleContinue = () => {
    if (requireVerification) {
      setIsVerificationStep(true);
    } else {
      Alert.alert(
        'Backup Confirmation',
        'Have you safely written down your recovery phrase? You will need it to recover your wallet if you lose access to this device.',
        [
          { text: 'Not Yet', style: 'cancel' },
          {
            text: "Yes, I've Saved It",
            // Self-attestation is NOT verification (DR-11).
            onPress: () => onBackupConfirmed({ verified: false }),
          },
        ]
      );
    }
  };

  if (isVerificationStep) {
    // The challenge body lives in MnemonicVerification: one directed question at
    // a time ("which word is #7?") answered from BIP-39 decoys, so a wrong pick
    // is a real failure (TASK-226). DR-12 still holds — a repeated word is
    // answerable at every one of its positions.
    return (
      <CoastSafeArea style={styles.container} edges={['top']}>
        <View
          style={[
            styles.header,
            {
              backgroundColor: theme.glassLevels[2].fill,
              borderBottomColor: theme.colors.border,
            },
          ]}
        >
          <TouchableOpacity
            style={[
              styles.backButton,
              {
                backgroundColor: theme.glassLevels[1].fill,
                borderRadius: theme.borderRadius.pill,
              },
            ]}
            hitSlop={4}
            accessibilityRole="button"
            accessibilityLabel="Back to recovery phrase"
            testID="backup-verification-back"
            onPress={() => setIsVerificationStep(false)}
          >
            <Ionicons
              name="arrow-back"
              size={24}
              color={theme.colors.primaryDark}
            />
          </TouchableOpacity>
          <Text style={[styles.headerTitle, { color: theme.colors.text }]}>
            Verify Backup
          </Text>
          <View style={styles.placeholder} />
        </View>

        <ScrollView
          contentContainerStyle={styles.content}
          showsVerticalScrollIndicator={false}
        >
          <GlassSurface
            level={2}
            style={{
              padding: theme.spacing.md,
              borderRadius: theme.borderRadius.xl,
            }}
          >
            <MnemonicVerification
              mnemonic={mnemonic}
              onVerified={handleVerified}
              // TASK-226: too many wrong answers restarts the challenge; send the
              // user back to the phrase instead of letting them grind guesses.
              onFailed={() => setIsVerificationStep(false)}
              onSkip={
                allowSkipVerification ? handleSkipVerification : undefined
              }
              testIDPrefix="backup-verification"
            />
          </GlassSurface>
        </ScrollView>
      </CoastSafeArea>
    );
  }

  // Main backup flow UI
  const titleWidth =
    width -
    2 * styles.header.paddingHorizontal -
    styles.placeholder.width -
    (onBack ? 24 + 2 * styles.backButton.padding : 0);
  return (
    <CoastSafeArea style={styles.container} edges={['top']}>
      <View
        style={[
          styles.header,
          {
            backgroundColor: theme.glassLevels[2].fill,
            borderBottomColor: theme.colors.border,
          },
        ]}
      >
        {onBack && (
          <TouchableOpacity
            style={[
              styles.backButton,
              {
                backgroundColor: theme.glassLevels[1].fill,
                borderRadius: theme.borderRadius.pill,
              },
            ]}
            hitSlop={4}
            onPress={onBack}
            accessibilityRole="button"
            accessibilityLabel="Go back"
          >
            <Ionicons
              name="arrow-back"
              size={24}
              color={theme.colors.primaryDark}
            />
          </TouchableOpacity>
        )}
        <Text
          style={[
            enlarged
              ? [styles.headerTitle, styles.shrinkTitle]
              : styles.headerTitle,
            { color: theme.colors.text },
          ]}
          maxFontSizeMultiplier={
            enlarged
              ? wordFitMultiplier(
                  title,
                  styles.headerTitle.fontSize,
                  titleWidth
                )
              : undefined
          }
        >
          {title}
        </Text>
        <View style={styles.placeholder} />
      </View>

      <ScrollView
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
      >
        <Text style={[styles.subtitle, { color: theme.colors.textSecondary }]}>
          {subtitle}
        </Text>

        <MnemonicDisplay
          mnemonic={mnemonic}
          layout="compact"
          showCopyButton={showCopyOption}
          onCopy={handleCopy}
          hasCopied={hasCopied}
        />

        <View
          style={[
            styles.warningContainer,
            {
              backgroundColor: theme.colors.warningLight,
              borderLeftColor: theme.colors.warning,
            },
          ]}
        >
          <Ionicons name="warning" size={24} color={theme.colors.warning} />
          <Text style={[styles.warningText, { color: theme.colors.warning }]}>
            Write down your recovery phrase and store it in a safe place. Never
            share it with anyone.
          </Text>
        </View>

        <View
          style={[
            styles.securityTipsContainer,
            { backgroundColor: theme.glassLevels[2].fill },
          ]}
        >
          <Text
            style={[styles.securityTipsTitle, { color: theme.colors.text }]}
          >
            Security Tips:
          </Text>
          <Text
            style={[styles.securityTip, { color: theme.colors.textSecondary }]}
          >
            • Write down your phrase on paper and store it safely
          </Text>
          <Text
            style={[styles.securityTip, { color: theme.colors.textSecondary }]}
          >
            • Never store it digitally or take screenshots
          </Text>
          <Text
            style={[styles.securityTip, { color: theme.colors.textSecondary }]}
          >
            • Keep multiple copies in separate secure locations
          </Text>
          <Text
            style={[styles.securityTip, { color: theme.colors.textSecondary }]}
          >
            • Never share your phrase with anyone
          </Text>
        </View>

        <TouchableOpacity
          testID="backup-continue"
          accessibilityRole="button"
          style={[
            styles.continueButton,
            { backgroundColor: theme.colors.primary, ...theme.glowShadows.md },
          ]}
          onPress={handleContinue}
        >
          <Text
            style={[
              styles.continueButtonText,
              { color: theme.colors.buttonText },
            ]}
          >
            {requireVerification
              ? 'Continue to Verification'
              : "I've Saved My Recovery Phrase"}
          </Text>
        </TouchableOpacity>
      </ScrollView>
    </CoastSafeArea>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 20,
    paddingVertical: 15,
    borderBottomWidth: 1,
  },
  backButton: {
    padding: 8,
  },
  headerTitle: {
    fontSize: 18,
    fontWeight: '600',
  },
  shrinkTitle: {
    flexShrink: 1,
  },
  placeholder: {
    width: 40,
  },
  content: {
    padding: 20,
    paddingBottom: 60,
  },
  subtitle: {
    fontSize: 16,
    marginBottom: 30,
    textAlign: 'center',
    lineHeight: 22,
  },
  warningContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 15,
    borderRadius: 18,
    marginTop: 20,
    marginBottom: 20,
    borderLeftWidth: 4,
  },
  warningText: {
    flex: 1,
    marginLeft: 10,
    fontSize: 14,
    fontWeight: '500',
  },
  securityTipsContainer: {
    borderRadius: 26,
    padding: 20,
    marginBottom: 30,
  },
  securityTipsTitle: {
    fontSize: 16,
    fontWeight: '600',
    marginBottom: 10,
  },
  securityTip: {
    fontSize: 14,
    marginBottom: 6,
    lineHeight: 20,
  },
  continueButton: {
    paddingVertical: 15,
    paddingHorizontal: 30,
    borderRadius: 18,
    marginTop: 30,
  },
  continueButtonText: {
    fontSize: 18,
    fontWeight: '600',
    textAlign: 'center',
  },
});
