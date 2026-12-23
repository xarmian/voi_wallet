import { GlassButton } from '@/components/common/GlassButton';
import { GlassSurface } from '@/components/common/GlassSurface';
import { NoticeSurface } from '@/components/common/NoticeSurface';
import { CoastSafeArea } from '@/components/common/CoastSafeArea';
import React, { useState, useRef, useEffect } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
  Alert,
  Share,
} from 'react-native';

import { Ionicons } from '@/components/common/Ionicons';
import * as Clipboard from 'expo-clipboard';
import BackupFlowHeader from './BackupFlowHeader';
import MnemonicDisplay from './MnemonicDisplay';
import MnemonicVerification from './MnemonicVerification';
import { useTheme } from '@/contexts/ThemeContext';
import { WRAPPED_ROW_ITEM, useEnlargedText } from '@/hooks/useEnlargedText';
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
  /** Open on the word check instead of the phrase. */
  startAtCheck?: boolean;
  /** Shown above the words. */
  notices?: React.ReactNode;
  /** The label of the button that leaves the phrase. */
  continueLabel?: string;
  /** The header title of the word check. */
  checkTitle?: string;
  /**
   * Let the word check go back to the phrase with a "Show it again" button, and
   * say why when too many wrong answers led back there.
   */
  showAgain?: boolean;
  /** False reports a passed check at once, for a host that says so itself. */
  successAlert?: boolean;
  /** Offer Share. Copy, when offered too, moves beside it. */
  showShareOption?: boolean;
  /** False leaves out the warning and the security tips below the words. */
  showTips?: boolean;
  /** How the words are laid out; the grid adapts to the text size. */
  wordLayout?: 'compact' | 'grid';
  /** Extra space below the content, for a host inside the tab bar. */
  bottomInset?: number;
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
  startAtCheck = false,
  notices,
  continueLabel,
  checkTitle,
  showAgain = false,
  successAlert = true,
  showShareOption = false,
  showTips = true,
  wordLayout = 'compact',
  bottomInset = 0,
}: MnemonicBackupFlowProps) {
  const [hasCopied, setHasCopied] = useState(false);
  const [isVerificationStep, setIsVerificationStep] = useState(startAtCheck);
  // Back leaves a check the flow opened on; once the phrase has been shown, it
  // returns there instead.
  const [phraseShown, setPhraseShown] = useState(!startAtCheck);
  const [checkFailed, setCheckFailed] = useState(false);
  const { theme } = useTheme();
  const enlarged = useEnlargedText();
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

  const handleShare = () => {
    Alert.alert(
      'Security Warning',
      'Sharing your recovery phrase through system sharing may not be secure. This could expose your phrase to other apps or cloud services. Are you sure you want to continue?',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Share Anyway',
          style: 'destructive',
          onPress: async () => {
            // The alert can outlive the phrase, for example across a lock.
            if (!mountedRef.current) return;
            try {
              await Share.share({
                message: `Voi Wallet Recovery Phrase:\n\n${mnemonic}\n\nKeep this phrase safe and never share it with anyone you don't trust.`,
                title: 'Voi Wallet Recovery Phrase',
              });
            } catch {
              // A fixed string only: the error could echo the shared message.
              console.error('Failed to share');
            }
          },
        },
      ]
    );
  };

  // A copied phrase does not outlive the step that offers the copy. Chained onto
  // the op-lock, so a copy still running is wiped too, once it has landed.
  const openCheck = () => {
    setIsVerificationStep(true);
    setHasCopied(false);
    clipboardOpLock.current = clipboardOpLock.current
      .catch(() => {})
      .then(async () => {
        await clipboardClearRef.current?.clearNow();
        clipboardClearRef.current = null;
        setHasCopied(false);
      });
  };

  const openPhrase = (failed: boolean) => {
    setCheckFailed(failed);
    setPhraseShown(true);
    setIsVerificationStep(false);
  };

  const handleVerified = () => {
    if (!successAlert) {
      onBackupConfirmed({ verified: true });
      return;
    }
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
      openCheck();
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

  const content = bottomInset
    ? [
        styles.content,
        { paddingBottom: styles.content.paddingBottom + bottomInset },
      ]
    : styles.content;
  // Each step starts at its top, where the line about a failed check is.
  const stepKey = showAgain
    ? isVerificationStep
      ? 'check'
      : 'phrase'
    : undefined;

  if (isVerificationStep) {
    const leavesFlow = !phraseShown && onBack !== undefined;
    // The challenge body lives in MnemonicVerification: one directed question at
    // a time ("which word is #7?") answered from BIP-39 decoys, so a wrong pick
    // is a real failure (TASK-226). DR-12 still holds — a repeated word is
    // answerable at every one of its positions.
    return (
      <CoastSafeArea style={styles.container} edges={['top']}>
        <BackupFlowHeader
          title={checkTitle ?? 'Verify Backup'}
          fitTitle={checkTitle !== undefined}
          onBack={leavesFlow ? onBack : () => openPhrase(false)}
          backLabel={leavesFlow ? 'Go back' : 'Back to recovery phrase'}
          backTestID="backup-verification-back"
        />

        <ScrollView
          key={stepKey}
          contentContainerStyle={content}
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
              // Return to the phrase when the challenge restarts.
              onFailed={() => openPhrase(true)}
              onSkip={
                allowSkipVerification ? handleSkipVerification : undefined
              }
              testIDPrefix="backup-verification"
            />
          </GlassSurface>
          {showAgain && (
            <GlassButton
              variant="secondary"
              label="Show it again"
              onPress={() => openPhrase(false)}
              fullWidth
              style={styles.showAgain}
            />
          )}
        </ScrollView>
      </CoastSafeArea>
    );
  }

  // Main backup flow UI
  return (
    <CoastSafeArea style={styles.container} edges={['top']}>
      <BackupFlowHeader title={title} onBack={onBack} />

      <ScrollView
        key={stepKey}
        contentContainerStyle={content}
        showsVerticalScrollIndicator={false}
      >
        {showAgain && checkFailed && (
          <NoticeSurface tone="error" style={styles.checkFailed}>
            <Text
              accessibilityRole="alert"
              style={[styles.checkFailedText, { color: theme.colors.error }]}
            >
              {"That didn't match. Compare your copy with these words."}
            </Text>
          </NoticeSurface>
        )}
        <Text
          style={[
            styles.subtitle,
            !showTips && styles.closer,
            { color: theme.colors.textSecondary },
          ]}
        >
          {subtitle}
        </Text>
        {notices}

        <MnemonicDisplay
          mnemonic={mnemonic}
          layout={wordLayout}
          showCopyButton={showCopyOption && !showShareOption}
          onCopy={handleCopy}
          hasCopied={hasCopied}
        />

        {showShareOption && (
          <View style={styles.secondaryActions}>
            {showCopyOption && (
              <GlassButton
                variant="secondary"
                size="action"
                icon={hasCopied ? 'checkmark' : 'copy'}
                label={hasCopied ? 'Copied!' : 'Copy'}
                onPress={handleCopy}
                style={enlarged ? WRAPPED_ROW_ITEM : styles.secondaryAction}
              />
            )}
            <GlassButton
              variant="secondary"
              size="action"
              icon="share"
              label="Share"
              onPress={handleShare}
              style={enlarged ? WRAPPED_ROW_ITEM : styles.secondaryAction}
            />
          </View>
        )}

        {showTips && (
          <>
            <View
              style={[
                styles.warningContainer,
                {
                  backgroundColor: theme.colors.warningLight,
                  borderColor: theme.colors.warning,
                },
              ]}
            >
              <Ionicons name="warning" size={24} color={theme.colors.warning} />
              <Text
                style={[styles.warningText, { color: theme.colors.warning }]}
              >
                Write down your recovery phrase and store it in a safe place.
                Never share it with anyone.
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
                style={[
                  styles.securityTip,
                  { color: theme.colors.textSecondary },
                ]}
              >
                • Write down your phrase on paper and store it safely
              </Text>
              <Text
                style={[
                  styles.securityTip,
                  { color: theme.colors.textSecondary },
                ]}
              >
                • Never store it digitally or take screenshots
              </Text>
              <Text
                style={[
                  styles.securityTip,
                  { color: theme.colors.textSecondary },
                ]}
              >
                • Keep multiple copies in separate secure locations
              </Text>
              <Text
                style={[
                  styles.securityTip,
                  { color: theme.colors.textSecondary },
                ]}
              >
                • Never share your phrase with anyone
              </Text>
            </View>
          </>
        )}

        <TouchableOpacity
          testID="backup-continue"
          accessibilityRole="button"
          style={[
            styles.continueButton,
            !showTips && styles.closer,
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
            {continueLabel ??
              (requireVerification
                ? 'Continue to Verification'
                : "I've Saved My Recovery Phrase")}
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
  content: {
    padding: 20,
    paddingBottom: 60,
  },
  checkFailed: {
    padding: 12,
    borderRadius: 16,
    marginBottom: 16,
  },
  checkFailedText: {
    fontSize: 16,
    textAlign: 'center',
    lineHeight: 22,
  },
  showAgain: {
    marginTop: 16,
  },
  // Without the tips, the words and the button fit one screen.
  closer: {
    marginTop: 16,
    marginBottom: 16,
  },
  secondaryActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
    marginTop: 16,
  },
  secondaryAction: {
    flex: 1,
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
    borderWidth: 1,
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
