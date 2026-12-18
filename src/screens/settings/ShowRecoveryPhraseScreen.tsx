import { useTabBarLayout } from '@/components/navigation/TabBarInsets';
import { GlassSurface } from '@/components/common/GlassSurface';
import { CoastSafeArea } from '@/components/common/CoastSafeArea';
import { useCoverPaused } from '@/hooks/useCoverPaused';
import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ActivityIndicator,
  Alert,
  ScrollView,
  Share,
  AppState,
} from 'react-native';

import { Ionicons } from '@/components/common/Ionicons';
import * as Clipboard from 'expo-clipboard';
import { useNavigation, useRoute } from '@react-navigation/native';
import { SecureKeyManager } from '@/services/secure/keyManager';
import { FreshAuthError, withFreshAuth } from '@/services/secure/freshAuth';
import { AccountType } from '@/types/wallet';
import { useAccounts, useActiveAccount } from '@/store/walletStore';
import { useFreshRekeyCheck } from '@/store/useFreshRekeyCheck';
import { useRekeyDisplayDelegatedAnywhere } from '@/store/rekeyDisplayStatus';
import MnemonicDisplay from '@/components/wallet/MnemonicDisplay';
import { useTheme } from '@/contexts/ThemeContext';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { useSecureScreen } from '@/hooks/useSecureScreen';
import {
  scheduleClipboardClear,
  ClipboardClearHandle,
} from '@/utils/clipboardAutoClear';
import { Theme } from '@/constants/themes';
import { POST_QUANTUM_PHRASE_RESTORE_COPY } from '@/services/secure/falcon/postQuantum';

interface RouteParams {
  accountAddress?: string;
}

export default function ShowRecoveryPhraseScreen() {
  const tabBar = useTabBarLayout();
  const covered = useCoverPaused();
  const navigation = useNavigation();
  const route = useRoute();
  const { accountAddress } = (route.params as RouteParams) ?? {};
  const { theme } = useTheme();
  const styles = useThemedStyles(createStyles);

  // Block OS screenshots / screen recordings while the recovery phrase is on
  // screen (Android FLAG_SECURE; iOS 13+ screenshots / iOS 11+ recordings).
  useSecureScreen();

  const activeAccount = useActiveAccount();
  // TASK-458: pinned for the screen's lifetime, so the phrase shown and the
  // warning decision always describe the same account (a later route or
  // active-account change can't pair one account's phrase with another's
  // warning).
  const [targetAddress] = useState(accountAddress ?? activeAccount?.address);
  const accounts = useAccounts();
  const targetAccount = accounts.find(
    (account) => account.address === targetAddress
  );
  // TASK-458: rekey state is per network and comes from chain. A record can
  // still read STANDARD after a pending rekey lands, so the persisted type
  // alone would hide this warning for a phrase that no longer controls the
  // account on some network. Fail toward the warning (director ruling, see
  // the TASK-458 trail): only fresh reads, issued after this screen opened,
  // that show the account signing for itself on every configured network
  // hide it. The last refresh's display status is a one-way hint: it can
  // show the warning early, never hide it.
  const { allSelf } = useFreshRekeyCheck(targetAccount?.address);
  const hintDelegated = useRekeyDisplayDelegatedAnywhere(
    targetAccount?.address ?? ''
  );
  const rekeyedSomewhere =
    targetAccount?.type === AccountType.REKEYED || hintDelegated || !allSelf;

  const [mnemonic, setMnemonic] = useState<string>('');
  const [isLoading, setIsLoading] = useState(false);
  const [isBlurred, setIsBlurred] = useState(true);
  const [hasCopied, setHasCopied] = useState(false);
  const timeoutRef = useRef<NodeJS.Timeout | undefined>(undefined);
  const clipboardClearRef = useRef<ClipboardClearHandle | null>(null);
  const mountedRef = useRef(true);
  const loadGenerationRef = useRef(0);
  // Aborted on unmount and on background: closes an open fresh-auth prompt and
  // stops a pending reveal from reading the phrase for a gone screen.
  const loadAbortRef = useRef<AbortController | null>(null);
  // Monotonic per-copy token: only the latest tap's continuation may install/keep
  // a clear handle, so a superseded copy can't leak a timer or wipe newer content.
  const copyGenRef = useRef(0);
  // Serializes every clipboard read/write/clear for this screen so native ops
  // can't complete out of order. Each copy chains onto the previous.
  const clipboardOpLock = useRef<Promise<void>>(Promise.resolve());

  const loadMnemonic = useCallback(async () => {
    const generation = ++loadGenerationRef.current;
    loadAbortRef.current?.abort();
    const abort = new AbortController();
    loadAbortRef.current = abort;
    if (!targetAddress) {
      Alert.alert('Error', 'No account selected');
      navigation.goBack();
      return;
    }

    setIsLoading(true);
    try {
      const recoveredMnemonic = await withFreshAuth(
        'reveal_recovery_phrase',
        (cap) => SecureKeyManager.revealMnemonic(targetAddress, cap),
        { signal: abort.signal }
      );
      if (generation !== loadGenerationRef.current) return;
      setMnemonic(recoveredMnemonic);
    } catch (error) {
      if (generation !== loadGenerationRef.current) return;
      setMnemonic('');
      if (error instanceof FreshAuthError) {
        // A cancel shows nothing; other auth failures say so without detail.
        if (['unavailable', 'failed', 'timeout', 'busy'].includes(error.code)) {
          Alert.alert(
            'Authentication Error',
            'Could not authenticate to show the recovery phrase.'
          );
        }
        navigation.goBack();
        return;
      }

      // Non-auth failure (e.g. the account has no recovery phrase). Log a fixed
      // string only: the error object can echo key-store internals.
      console.error('Failed to load mnemonic');
      let errorMessage =
        'Failed to retrieve recovery phrase. Please try again.';
      const errorStr = error instanceof Error ? error.message : String(error);
      if (
        errorStr.includes('not found') ||
        errorStr.includes('Account not found')
      ) {
        errorMessage = 'Account not found. Please select a valid account.';
      } else if (errorStr.includes('No active account')) {
        errorMessage =
          'No active account found. Please select an account first.';
      } else if (errorStr.includes('not have a recovery phrase')) {
        errorMessage = 'This account type does not have a recovery phrase.';
      }
      Alert.alert('Error', errorMessage, [
        { text: 'OK', onPress: () => navigation.goBack() },
      ]);
    } finally {
      if (generation === loadGenerationRef.current) setIsLoading(false);
    }
  }, [targetAddress, navigation]);

  // Load mnemonic immediately when component mounts but keep it blurred
  useEffect(() => {
    loadMnemonic();
  }, [loadMnemonic]);

  const clearRevealedPhrase = useCallback(() => {
    loadGenerationRef.current += 1;
    loadAbortRef.current?.abort();
    setMnemonic('');
    setIsBlurred(true);
    setIsLoading(false);
    navigation.goBack();
  }, [navigation]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- A lock must clear revealed secrets and abort pending fresh authentication.
    if (covered) clearRevealedPhrase();
  }, [covered, clearRevealedPhrase]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      // Face ID can make iOS inactive; only background aborts its own prompt.
      if (state === 'background') clearRevealedPhrase();
    });
    return () => subscription?.remove?.();
  }, [clearRevealedPhrase]);

  const handleCopy = useCallback(async () => {
    if (!mnemonic) return;

    // Assign this tap's generation synchronously (before the serialized body
    // runs) so rapid taps are ordered and a superseded tap bails without ever
    // touching the clipboard or showing duplicate UI.
    const gen = ++copyGenRef.current;

    // Chain the whole copy onto the op-lock so clipboard writes for this screen
    // are strictly serialized (no out-of-order native writes).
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
          if (timeoutRef.current) {
            clearTimeout(timeoutRef.current);
          }
          setHasCopied(true);
          Alert.alert('Copied!', 'Recovery phrase copied to clipboard');

          // Auto-clear from the OS clipboard after 60s unless the user copied
          // something else. The generation token guarantees this is the only
          // live handle.
          clipboardClearRef.current = scheduleClipboardClear(mnemonic);

          // Reset the copied state after 3 seconds
          timeoutRef.current = setTimeout(() => setHasCopied(false), 3000);
        } catch {
          Alert.alert('Error', 'Failed to copy to clipboard');
        }
      });

    // Await this copy's turn (the body handles its own errors, so this never
    // rejects).
    await clipboardOpLock.current;
  }, [mnemonic]);

  const handleShare = useCallback(async () => {
    if (!mnemonic) return;

    Alert.alert(
      'Security Warning',
      'Sharing your recovery phrase through system sharing may not be secure. This could expose your phrase to other apps or cloud services. Are you sure you want to continue?',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Share Anyway',
          style: 'destructive',
          onPress: async () => {
            try {
              await Share.share({
                message: `Voi Wallet Recovery Phrase:\n\n${mnemonic}\n\nKeep this phrase safe and never share it with anyone you don't trust.`,
                title: 'Voi Wallet Recovery Phrase',
              });
            } catch (error) {
              console.error('Failed to share:', error);
            }
          },
        },
      ]
    );
  }, [mnemonic]);

  const toggleReveal = useCallback(() => {
    setIsBlurred(!isBlurred);
  }, [isBlurred]);

  // Cleanup sensitive data and timeouts when component unmounts
  useEffect(() => {
    return () => {
      // Mark unmounted so an in-flight handleCopy wipes the clipboard itself
      // instead of scheduling a timer that would outlive this component.
      mountedRef.current = false;
      // Invalidate and cancel any load still waiting on the prompt, so a late
      // authentication cannot read the phrase into a screen that is gone.
      loadGenerationRef.current += 1;
      loadAbortRef.current?.abort();

      // Clear sensitive data when component unmounts
      setMnemonic('');

      // If the recovery phrase is still sitting in the clipboard, wipe it now
      // rather than waiting out the 60s timer (and cancel that timer).
      clipboardClearRef.current?.clearNow();
      clipboardClearRef.current = null;

      // Clear any pending timeouts
      if (timeoutRef.current) {
        clearTimeout(timeoutRef.current);
      }
    };
  }, []);

  return (
    <CoastSafeArea style={styles.container} edges={['top']}>
      <View style={styles.header}>
        <TouchableOpacity
          style={styles.backButton}
          onPress={() => navigation.goBack()}
          accessibilityRole="button"
          accessibilityLabel="Go back"
        >
          <Ionicons
            name="arrow-back"
            size={24}
            color={theme.colors.primaryDark}
          />
        </TouchableOpacity>
        <Text style={styles.headerTitle}>Recovery Phrase</Text>
        <View style={styles.placeholder} />
      </View>

      <ScrollView contentContainerStyle={tabBar.content(styles.content)}>
        <GlassSurface level={2} style={styles.warningContainer}>
          <Ionicons name="warning" size={24} color={theme.colors.warning} />
          <Text style={styles.warningText}>
            Your recovery phrase is the master key to your wallet. Never share
            it with anyone.
          </Text>
        </GlassSurface>

        {targetAccount?.type === AccountType.FALCON && (
          <GlassSurface level={2} style={styles.warningContainer}>
            <Text style={styles.warningText}>
              {POST_QUANTUM_PHRASE_RESTORE_COPY}
            </Text>
          </GlassSurface>
        )}

        {rekeyedSomewhere && (
          <GlassSurface level={2} style={styles.warningContainer}>
            <Text style={styles.warningText}>
              {
                "This phrase restores this account's original key. It does not recover the current signing authority on networks where the account is rekeyed."
              }
            </Text>
          </GlassSurface>
        )}

        {isLoading ? (
          <View style={styles.loadingContainer}>
            <ActivityIndicator size="large" color={theme.colors.primaryDark} />
            <Text style={styles.loadingText}>Loading recovery phrase...</Text>
          </View>
        ) : (
          <>
            <View style={styles.mnemonicContainer}>
              <MnemonicDisplay
                mnemonic={mnemonic}
                isBlurred={isBlurred}
                onToggleReveal={toggleReveal}
                showRevealButton={true}
                layout="grid"
              />
            </View>

            {!isBlurred && (
              <View style={styles.actionContainer}>
                <TouchableOpacity
                  style={[
                    styles.actionButton,
                    hasCopied && styles.copiedButton,
                  ]}
                  onPress={handleCopy}
                >
                  <Ionicons
                    name={hasCopied ? 'checkmark' : 'copy'}
                    size={20}
                    color={
                      hasCopied
                        ? theme.colors.onSuccess
                        : theme.colors.buttonText
                    }
                  />
                  <Text
                    style={[
                      styles.actionButtonText,
                      hasCopied && styles.copiedButtonText,
                    ]}
                  >
                    {hasCopied ? 'Copied!' : 'Copy to Clipboard'}
                  </Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={[styles.actionButton, styles.shareButton]}
                  onPress={handleShare}
                >
                  <Ionicons
                    name="share"
                    size={20}
                    color={theme.colors.primaryDark}
                  />
                  <Text
                    style={[styles.actionButtonText, styles.shareButtonText]}
                  >
                    Share
                  </Text>
                </TouchableOpacity>
              </View>
            )}

            <GlassSurface level={2} style={styles.securityTipsContainer}>
              <Text style={styles.securityTipsTitle}>Security Tips:</Text>
              <Text style={styles.securityTip}>
                • Write down your phrase on paper and store it safely
              </Text>
              <Text style={styles.securityTip}>
                • Never store it digitally or take screenshots
              </Text>
              <Text style={styles.securityTip}>
                • Keep multiple copies in separate secure locations
              </Text>
              <Text style={styles.securityTip}>
                • Never share your phrase with anyone
              </Text>
            </GlassSurface>
          </>
        )}
      </ScrollView>
    </CoastSafeArea>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: {
      flex: 1,
    },
    header: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      paddingHorizontal: theme.spacing.lg,
      paddingVertical: theme.spacing.md,
      backgroundColor: theme.glassLevels[2].fill,
      borderBottomWidth: 1,
      borderBottomColor: theme.colors.borderLight,
    },
    backButton: {
      minWidth: 44,
      minHeight: 44,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: theme.borderRadius.pill,
      backgroundColor: theme.glassLevels[1].fill,
      padding: theme.spacing.sm,
    },
    headerTitle: {
      fontSize: 18,
      fontWeight: '600',
      color: theme.colors.text,
    },
    placeholder: {
      width: 44,
    },
    content: {
      padding: theme.spacing.lg,
    },
    warningContainer: {
      flexDirection: 'row',
      alignItems: 'center',

      padding: theme.spacing.md,
      borderRadius: theme.borderRadius.lg,
      marginBottom: theme.spacing.lg,
      borderWidth: 1,
      borderColor: theme.colors.warning,
    },
    warningText: {
      flex: 1,
      marginLeft: theme.spacing.sm,
      fontSize: 14,
      color: theme.colors.warning,
      fontWeight: '500',
    },
    loadingContainer: {
      alignItems: 'center',
      paddingVertical: theme.spacing.xxl,
    },
    loadingText: {
      marginTop: theme.spacing.sm,
      fontSize: 16,
      color: theme.colors.textMuted,
    },
    mnemonicContainer: {
      paddingBottom: theme.spacing.lg,
    },
    actionContainer: {
      flexDirection: 'row',
      gap: theme.spacing.md,
      marginBottom: theme.spacing.lg,
    },
    actionButton: {
      minHeight: 52,
      paddingHorizontal: theme.spacing.sm,
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.colors.primary,
      paddingVertical: theme.spacing.md,
      borderRadius: theme.borderRadius.lg,
    },
    copiedButton: {
      backgroundColor: theme.colors.success,
    },
    copiedButtonText: {
      color: theme.colors.onSuccess,
    },
    shareButton: {
      backgroundColor: theme.glassLevels[2].fill,
      borderWidth: 1,
      borderColor: theme.colors.primary,
    },
    actionButtonText: {
      flexShrink: 1,
      textAlign: 'center',
      marginLeft: theme.spacing.sm,
      fontSize: 16,
      fontWeight: '600',
      color: theme.colors.buttonText,
    },
    shareButtonText: {
      color: theme.colors.primaryDark,
    },
    securityTipsContainer: {
      borderRadius: theme.borderRadius.xl,
      padding: theme.spacing.lg,
    },
    securityTipsTitle: {
      fontSize: 16,
      fontWeight: '600',
      color: theme.colors.text,
      marginBottom: theme.spacing.sm,
    },
    securityTip: {
      fontSize: 14,
      color: theme.colors.textMuted,
      marginBottom: 6,
      lineHeight: 20,
    },
  });
