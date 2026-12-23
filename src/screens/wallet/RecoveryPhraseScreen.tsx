/**
 * RecoveryPhraseScreen: shows an account's recovery phrase and checks the
 * person's written copy, clearing the Home reminder once the check passes.
 *
 * ## Key handling
 *
 * The route carries only the account ADDRESS. The screen reads the phrase itself
 * through the fresh-auth gate, once per visit, and holds it in component state
 * while the person moves between the phrase and the check. It never reaches
 * navigation, a store, storage, a log or an error. It is part of the step that
 * needs it, so no other step can hold it. It is dropped on a lock, when the app
 * goes to the background, on leaving (switching tabs included), and once the
 * check has passed.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  AppState,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import { CoastSafeArea } from '@/components/common/CoastSafeArea';
import { GlassButton } from '@/components/common/GlassButton';
import { GlassSurface } from '@/components/common/GlassSurface';
import { Ionicons } from '@/components/common/Ionicons';
import { NoticeSurface } from '@/components/common/NoticeSurface';
import { useTabBarLayout } from '@/components/navigation/TabBarInsets';
import BackupFlowHeader from '@/components/wallet/BackupFlowHeader';
import MnemonicBackupFlow from '@/components/wallet/MnemonicBackupFlow';
import { Theme } from '@/constants/themes';
import { useCoverPaused } from '@/hooks/useCoverPaused';
import { useSecureScreen } from '@/hooks/useSecureScreen';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { POST_QUANTUM_PHRASE_RESTORE_COPY } from '@/services/secure/falcon/postQuantum';
import { withFreshAuth } from '@/services/secure/freshAuth';
import { SecureKeyManager } from '@/services/secure/keyManager';
import { useRekeyDisplayDelegatedAnywhere } from '@/store/rekeyDisplayStatus';
import { useFreshRekeyCheck } from '@/store/useFreshRekeyCheck';
import { useActiveAccount, useWalletStore } from '@/store/walletStore';
import { AccountMetadata, AccountType } from '@/types/wallet';
import { formatAddress } from '@/utils/address';
import { isCovered } from '@/utils/lockCover';

interface RouteParams {
  /** Address of the account to back up. NEVER a phrase or key. */
  accountAddress?: string;
}

type Step =
  { name: 'choose' | 'done' } | { name: 'phrase' | 'check'; mnemonic: string };

const CHOOSE: Step = { name: 'choose' };

const REKEYED_COPY =
  "This phrase restores this account's original key. It does not recover the current signing authority on networks where the account is rekeyed.";

/** A post-quantum account has a phrase too: it encodes its 32 bytes of entropy. */
const hasPhrase = (type: AccountType | undefined) =>
  type === AccountType.STANDARD ||
  type === AccountType.REKEYED ||
  type === AccountType.FALCON;

/**
 * The account this screen is about, resolved on the FIRST render where it can be
 * and then pinned for the lifetime of the screen. The address param is
 * preferred; the active account is only the entry default.
 */
function usePinnedTarget(
  accountAddress: string | undefined,
  accounts: AccountMetadata[] | undefined,
  activeAccount: AccountMetadata | null
): { id: string; address: string } | null {
  const targetRef = useRef<{ id: string; address: string } | null>(null);
  if (targetRef.current === null) {
    const resolved = accountAddress
      ? accounts?.find(
          (account) =>
            account.address === accountAddress && hasPhrase(account.type)
        )
      : hasPhrase(activeAccount?.type)
        ? activeAccount
        : undefined;
    if (resolved) {
      targetRef.current = { id: resolved.id, address: resolved.address };
    }
  }
  // eslint-disable-next-line react-hooks/refs -- Deliberate write-then-read latch. The target is resolved on the FIRST render where resolution is possible and then PINNED for the screen's lifetime. The store is live: a dynamically-resolved target would let an active-account change midway mark account B as backed up using account A's displayed phrase. Reading targetRef.current here is the pin. The naive "correct" refactor is actively dangerous and is guarded by a real test (RecoveryPhraseScreen.test.tsx). NOT to be rewritten.
  return targetRef.current;
}

/** Blocks screenshots and recordings of the whole app while it is mounted. */
function ScreenshotBlock() {
  useSecureScreen();
  return null;
}

export default function RecoveryPhraseScreen() {
  const tabBar = useTabBarLayout();
  const covered = useCoverPaused();
  const navigation = useNavigation();
  const route = useRoute();
  const { accountAddress } = (route.params as RouteParams | undefined) ?? {};
  const styles = useThemedStyles(createStyles);

  const activeAccount = useActiveAccount();
  const markBackupVerified = useWalletStore(
    (state) => state.markBackupVerified
  );
  // `undefined` means the wallet is not in the store yet, not "no such account".
  const accounts = useWalletStore((state) => state.wallet?.accounts);

  const target = usePinnedTarget(accountAddress, accounts, activeAccount);
  // The label and type can change while the screen is open; the pin cannot.
  const account = [...(accounts ?? []), activeAccount].find(
    (candidate) =>
      candidate?.id === target?.id && candidate?.address === target?.address
  );

  // Rekey state is per network and comes from chain. A record can still read
  // STANDARD after a rekey lands, so the stored type alone would hide this
  // warning for a phrase that no longer controls the account somewhere. Fail
  // toward the warning: only fresh reads, issued for this unlock, that show the
  // account signing for itself on every network hide it. The last refresh's
  // display status can show the warning early, never hide it.
  const [visit, setVisit] = useState(0);
  const { allSelf } = useFreshRekeyCheck(
    visit > 0 ? target?.address : undefined,
    visit
  );
  const hintDelegated = useRekeyDisplayDelegatedAnywhere(target?.address ?? '');
  const rekeyedSomewhere =
    account?.type === AccountType.REKEYED || hintDelegated || !allSelf;

  const [step, setStep] = useState<Step>(CHOOSE);
  const [unlocking, setUnlocking] = useState<'phrase' | 'check' | null>(null);
  const [unlockFailed, setUnlockFailed] = useState(false);

  // One visit runs from an unlock until the phrase is dropped. Aborting it
  // closes an open prompt and makes every result still pending for it stale.
  const visitRef = useRef<AbortController | null>(null);
  const savingRef = useRef(false);

  const endVisit = useCallback(() => {
    visitRef.current?.abort();
    visitRef.current = null;
    setUnlocking(null);
    setUnlockFailed(false);
    // The last step holds no secret, so it can stay.
    setStep((current) => (current.name === 'done' ? current : CHOOSE));
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- A lock must drop the phrase and abort a pending unlock.
    if (covered) endVisit();
  }, [covered, endVisit]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      // 'background' only: the Face ID sheet itself makes the app 'inactive'.
      if (state === 'background') endVisit();
    });
    return () => subscription?.remove?.();
  }, [endVisit]);

  // Another tab keeps this screen mounted, with the phrase one tap away.
  useEffect(
    () => navigation.addListener('blur', endVisit),
    [navigation, endVisit]
  );

  useEffect(() => endVisit, [endVisit]);

  const unlock = async (next: 'phrase' | 'check') => {
    // The ref, not state, so a double tap in one frame starts one request.
    if (!target || visitRef.current) return;
    const current = new AbortController();
    visitRef.current = current;
    setVisit((count) => count + 1);
    setUnlocking(next);
    setUnlockFailed(false);
    const reason =
      next === 'phrase' ? 'reveal_recovery_phrase' : 'verify_backup';
    try {
      const phrase = await withFreshAuth(
        reason,
        (cap) => SecureKeyManager.revealMnemonic(target.address, cap, reason),
        { signal: current.signal }
      );
      if (current.signal.aborted) return;
      // The cover can be up before its effect above has run.
      if (isCovered()) {
        endVisit();
        return;
      }
      setStep({ name: next, mnemonic: phrase });
    } catch (error) {
      if (current.signal.aborted) return;
      visitRef.current = null;
      // A cancel shows nothing. Any other failure says only that it failed: the
      // error can echo key-store internals, so it is neither shown nor logged.
      setUnlockFailed(
        (error as { code?: string } | null)?.code !== 'cancelled'
      );
    }
    setUnlocking(null);
  };

  const handleChecked = async () => {
    const current = visitRef.current;
    if (!target || !current || savingRef.current) return;
    savingRef.current = true;
    // The service re-checks, inside its serialized write, that this exact
    // account still exists at the same address and holds its own key. A deleted
    // account or a wallet reset fails closed instead of marking something else.
    try {
      await markBackupVerified(target.id, target.address);
      if (current.signal.aborted) return;
      setStep({ name: 'done' });
      endVisit();
    } catch {
      if (current.signal.aborted) return;
      Alert.alert(
        'Could not save',
        'We could not record the confirmation. Please try again.'
      );
    } finally {
      savingRef.current = false;
    }
  };

  const leave = () => navigation.goBack();

  // On from the unlock, so before the words are drawn, until the visit ends. The
  // screen can stay mounted under another tab, which must not be blocked. It
  // keeps its place beside every step, so the block never lapses between two.
  const withBlock = (content: React.ReactElement) => (
    <>
      {unlocking !== null || 'mnemonic' in step ? <ScreenshotBlock /> : null}
      {content}
    </>
  );

  if ('mnemonic' in step) {
    return withBlock(
      <MnemonicBackupFlow
        mnemonic={step.mnemonic}
        onBackupConfirmed={handleChecked}
        onBack={leave}
        title="Your recovery phrase"
        subtitle="Write these down in order and keep them somewhere safe."
        continueLabel="I've written it down"
        checkTitle="Quick check"
        notices={
          <>
            {account?.type === AccountType.FALCON && (
              <NoticeSurface tone="warning" style={styles.notice}>
                <Text style={styles.noticeText}>
                  {POST_QUANTUM_PHRASE_RESTORE_COPY}
                </Text>
              </NoticeSurface>
            )}
            {rekeyedSomewhere && (
              <NoticeSurface tone="warning" style={styles.notice}>
                <Text style={styles.noticeText}>{REKEYED_COPY}</Text>
              </NoticeSurface>
            )}
          </>
        }
        startAtCheck={step.name === 'check'}
        requireVerification
        allowSkipVerification={false}
        showAgain
        successAlert={false}
        showCopyOption
        showShareOption
        showTips={false}
        wordLayout="grid"
        bottomInset={tabBar.inset}
      />
    );
  }

  const renderContent = () => {
    if (step.name === 'done') {
      return (
        <>
          <GlassSurface level={2} style={styles.card}>
            <Ionicons
              name="checkmark-circle"
              size={56}
              color={styles.doneIcon.color}
            />
            <Text
              style={styles.heading}
              accessibilityRole="header"
              accessibilityLiveRegion="polite"
            >
              {"You're all set"}
            </Text>
            <Text style={styles.body}>
              Your recovery phrase is backed up. Keep your copy somewhere safe.
            </Text>
          </GlassSurface>
          <GlassButton label="Done" onPress={leave} fullWidth />
        </>
      );
    }
    if (!target) {
      // Still loading: wait, rather than say the account has no phrase.
      return accounts === undefined ? (
        <View style={styles.loading} testID="recovery-phrase-loading">
          <ActivityIndicator size="large" color={styles.spinner.color} />
        </View>
      ) : (
        <GlassSurface level={2} style={styles.card}>
          <Text style={styles.body} accessibilityRole="alert">
            This account has no recovery phrase.
          </Text>
        </GlassSurface>
      );
    }
    const label = account?.label?.trim();
    return (
      <>
        <GlassSurface level={2} style={styles.card}>
          <Text style={styles.heading} accessibilityRole="header">
            Back up your recovery phrase
          </Text>
          <View style={styles.account}>
            {label ? <Text style={styles.accountLabel}>{label}</Text> : null}
            <Text style={styles.accountAddress}>
              {formatAddress(target.address)}
            </Text>
          </View>
          <Text style={styles.body}>
            Your recovery phrase is 25 words that can bring this account back if
            you lose your phone. Anyone who has them can use the account too, so
            find a private spot first.
          </Text>
        </GlassSurface>
        {unlockFailed && (
          <NoticeSurface tone="error" style={styles.notice}>
            <Text style={styles.errorText} accessibilityRole="alert">
              {"We couldn't open your recovery phrase. Please try again."}
            </Text>
          </NoticeSurface>
        )}
        <GlassButton
          label="Show my phrase"
          onPress={() => void unlock('phrase')}
          loading={unlocking === 'phrase'}
          disabled={unlocking !== null}
          fullWidth
        />
        <GlassButton
          variant="secondary"
          label="I already have it written down"
          onPress={() => void unlock('check')}
          loading={unlocking === 'check'}
          disabled={unlocking !== null}
          fullWidth
          style={styles.secondButton}
        />
      </>
    );
  };

  return withBlock(
    <CoastSafeArea style={styles.container} edges={['top']}>
      <BackupFlowHeader title="Recovery Phrase" onBack={leave} />
      <ScrollView
        contentContainerStyle={tabBar.content(styles.content)}
        showsVerticalScrollIndicator={false}
      >
        {renderContent()}
      </ScrollView>
    </CoastSafeArea>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: {
      flex: 1,
    },
    content: {
      padding: theme.spacing.lg,
      paddingBottom: theme.spacing.xl,
    },
    card: {
      alignItems: 'center',
      padding: theme.spacing.lg,
      borderRadius: theme.borderRadius.xl,
      marginBottom: theme.spacing.lg,
      gap: theme.spacing.md,
    },
    heading: {
      ...theme.typography.heading2,
      color: theme.colors.text,
      textAlign: 'center',
    },
    body: {
      ...theme.typography.body,
      color: theme.colors.textSecondary,
      textAlign: 'center',
    },
    account: {
      alignItems: 'center',
    },
    accountLabel: {
      ...theme.typography.body,
      fontWeight: '600',
      color: theme.colors.text,
      textAlign: 'center',
    },
    accountAddress: {
      ...theme.typography.bodySmall,
      color: theme.colors.textSecondary,
      textAlign: 'center',
    },
    notice: {
      padding: theme.spacing.md,
      borderRadius: theme.borderRadius.lg,
      marginBottom: theme.spacing.lg,
    },
    noticeText: {
      ...theme.typography.bodySmall,
      color: theme.colors.text,
    },
    errorText: {
      ...theme.typography.body,
      color: theme.colors.error,
      textAlign: 'center',
    },
    secondButton: {
      marginTop: theme.spacing.md,
    },
    loading: {
      paddingVertical: theme.spacing.xxl,
      alignItems: 'center',
    },
    spinner: {
      color: theme.colors.primaryDark,
    },
    doneIcon: {
      color: theme.colors.success,
    },
  });
