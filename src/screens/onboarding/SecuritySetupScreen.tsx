import { GlassSurface } from '@/components/common/GlassSurface';
import { LockTile } from '@/components/common/LockTile';
import { useHeaderFrost } from '@/hooks/useHeaderFrost';
import { useWalletStore } from '@/store/walletStore';
import React, { useRef, useState } from 'react';
import { View, Text, StyleSheet, Pressable, Alert } from 'react-native';
import { ThemedSwitch } from '@/components/common/ThemedSwitch';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { RouteProp } from '@react-navigation/native';
import { Ionicons } from '@/components/common/Ionicons';
import * as LocalAuthentication from 'expo-local-authentication';
import { RootStackParamList } from '@/navigation/AppNavigator';
import { MultiAccountWalletService } from '@/services/wallet';
import { watchEntryAlreadyRemoved } from '@/services/wallet/upgradeWatchDelete';
import { AccountSecureStorage } from '@/services/secure';
import {
  FoundKeyNeedsPinError,
  PinRemovalRefusedError,
} from '@/services/secure/AccountSecureStorage';
import {
  clearOrphanPin,
  foundAccountsNeedExistingPin,
  ORPHAN_PIN_UNVERIFIABLE_MESSAGE,
  removePinKeptForFoundAccounts,
  withStrictReadTimeout,
} from '@/services/secure/orphanPin';
import {
  AccountDeletionPreconditionError,
  AccountType,
  ImportAccountRequest,
  AddWatchAccountRequest,
  backupVerifiedAtImport,
} from '@/types/wallet';
import { getAccountSecret, clearAccountSecret } from '@/utils/accountQRParser';
import { nextNumberedAccountLabel } from '@/utils/accountLabel';
import { pinUnreadableText, pinUnreadableTitle } from '@/utils/pinUnreadable';
import { useTheme } from '@/contexts/ThemeContext';
import { useAuth } from '@/contexts/AuthContext';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { Theme } from '@/constants/themes';
import KeyboardAwareScrollView from '@/components/common/KeyboardAwareScrollView';
import UniversalHeader from '@/components/common/UniversalHeader';
import { NFTBackground } from '@/components/common/NFTBackground';
import { GlassCard } from '@/components/common/GlassCard';
import { GlassButton } from '@/components/common/GlassButton';
import { GlassInput } from '@/components/common/GlassInput';
import { PassphraseStrengthMeter } from '@/components/common/PassphraseStrengthMeter';
import {
  SessionKeyVault,
  type SecretSource,
} from '@/services/secure/SessionKeyVault';
import { redactAddress, redactError } from '@/utils/logRedaction';
import {
  dropPhraseResolution,
  importResolvedPhrase,
  peekPhraseResolution,
} from '@/services/wallet/postQuantumRestore';
import { phrasePartialImportCopy } from '@/services/secure/falcon/postQuantum';
import { completeCreateCommit } from '@/utils/createAccountHandoff';
import { AppLockSignal } from '@/services/secure/appLockState';
import { reportUserActivity } from '@/services/secure/userActivity';

const PASSPHRASE_MIN = AccountSecureStorage.PASSPHRASE_MIN_LENGTH;

type SecuritySetupScreenNavigationProp = NativeStackNavigationProp<
  RootStackParamList,
  'SecuritySetup'
>;

const QR_SECRETS_UNAVAILABLE_MESSAGE =
  'Your account data is no longer available. Please go back and scan the QR code again.';

const MNEMONIC_UNAVAILABLE_MESSAGE =
  'Your recovery phrase is no longer available. Please go back and try again.';

const PIN_ALREADY_SET_MESSAGE =
  'A PIN is already set. Go back and add the account again.';

const ADDING_ACCOUNT_SUBTITLE =
  'Set a PIN to protect this wallet. Your account is added as soon as the PIN is set.';

const BIOMETRIC_NOT_ON_MESSAGE =
  "Biometric unlock wasn't turned on. You can turn it on in Settings.";

const secretNoun = (source: SecretSource) =>
  source === 'passphrase' ? 'passphrase' : 'PIN';

const existingSecretMessage = (source: SecretSource) =>
  `This device already has a ${secretNoun(source)}, and accounts found on this device can only be opened with it. Enter it to continue. Your new account will use the same ${secretNoun(source)}.`;

const unknownSecretMessage = (source: SecretSource) => {
  const noun = secretNoun(source);
  return `Accounts found on this device can only be opened with this device's current ${noun}. If you set a new ${noun}, they won't open in this app, even if you remember the old ${noun} later. Recover them from their recovery phrase or a backup instead.`;
};

// The removal was refused for a reason a retry cannot change.
const secretNotRemovableMessage = (source: SecretSource) => {
  const noun = secretNoun(source);
  return `Nothing was changed. The ${noun} can't be removed on this device. Enter the existing ${noun} to continue, or recover the accounts from their recovery phrase or a backup.`;
};

// The kind of the stored credential, to show the right field. A failed read
// shows the PIN field; checkPin checks against the stored kind either way.
async function readExistingSecretSource(): Promise<SecretSource> {
  try {
    return (await AccountSecureStorage.getCredentialSource()) ?? 'pin';
  } catch {
    return 'pin';
  }
}

type SecuritySetupScreenRouteProp = RouteProp<
  RootStackParamList,
  'SecuritySetup'
>;

interface Props {
  navigation: SecuritySetupScreenNavigationProp;
  route: SecuritySetupScreenRouteProp;
}

export default function SecuritySetupScreen({ navigation, route }: Props) {
  const { theme } = useTheme();
  // TASK-213: set the PIN through AuthContext (not AccountSecureStorage directly)
  // so authState.hasPin flips to true on success. Otherwise a wallet set up in this
  // session — including the cold-restore RESUME path (pinSetupResume) — would keep
  // hasPin=false in context, and lock()/inactivity/background auto-lock would no-op
  // until the NEXT launch. AuthContext.setupPin delegates to the same atomic
  // AccountSecureStorage.setupPin and then updates hasPin.
  const {
    setupPin: authSetupPin,
    unlock,
    noteBiometricsStored,
    recheckAuthState,
  } = useAuth();
  const styles = useThemedStyles(createStyles);
  const { scrollY } = useHeaderFrost();
  const [mode, setMode] = useState<SecretSource>('pin');
  const [pin, setPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [biometricAvailable, setBiometricAvailable] = useState(false);
  const [biometricEnabled, setBiometricEnabled] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [setupStep, setSetupStep] = useState('');
  // Set when this device's existing PIN must be used instead of a new one: a
  // quarantined key is wrapped under it and opens only with it. Holds the
  // stored credential's kind.
  const [existingSecretSource, setExistingSecretSource] =
    useState<SecretSource | null>(null);
  const {
    // TASK-224: opaque id into the in-memory secret store — never the phrase.
    mnemonicSecretId,
    accounts,
    source = 'create',
    accountLabel: initialAccountLabel,
    // Creation requires an explicit passed-quiz result. Missing or false
    // results are refused before PIN setup or account storage.
    backupVerified: backupVerifiedParam,
    // TASK-556, for 'mnemonic': only an explicit `true` (typed in on this
    // device, no paste or autofill detected) counts; absent or any other
    // value fails closed as a pasted phrase.
    phraseTyped: phraseTypedParam,
    // TASK-522: adding an account to a wallet with no PIN (not onboarding).
    addingAccount = false,
    // Which of the phrase's accounts to import (absent on a signer device).
    postQuantumPlan,
  } = route.params;
  const [accountLabel, setAccountLabel] = useState(initialAccountLabel ?? '');
  // Synchronous in-flight guard. `submitting` is state, so a second tap can land
  // before the re-render; this ref is checked and set in the same tick.
  const submittingRef = useRef(false);
  const mountedRef = useRef(true);
  const submitButtonRef = useRef<React.ComponentRef<typeof View>>(null);
  const lockedDuringSetupRef = useRef(false);
  const createCommitted = useRef(false);
  const createFinished = useRef(false);
  // Set once authSetupPin has committed in THIS screen session, so a retry after
  // an import failure does not run first-secret setup a second time over the
  // credential it just created (see handleComplete). Holds the same PIN the
  // `pin` state already holds; dropped on success, on unmount and once a
  // removal of the existing secret was attempted.
  const committedSecretRef = useRef<{
    secret: string;
    mode: SecretSource;
  } | null>(null);
  const vaultEpochAtCommitRef = useRef<number | null>(null);
  // Set when switching biometrics on failed, until the user has been told. A
  // ref, so a retry after a failed import still tells it at the end.
  const biometricNotOnRef = useRef(false);
  // Set once the existing secret was removed here; the screen then only sets
  // a new one.
  const secretRemovedRef = useRef(false);

  React.useEffect(() => {
    checkBiometricAvailability();
  }, []);

  const enterExistingSecretStep = (source: SecretSource) => {
    setExistingSecretSource(source);
    setMode(source);
    setPin('');
    setConfirmPin('');
  };

  // Onboarding only: an added account's wallet already has its accounts.
  React.useEffect(() => {
    if (addingAccount) return;
    let cancelled = false;
    (async () => {
      if (!(await foundAccountsNeedExistingPin())) return;
      const source = await readExistingSecretSource();
      if (
        cancelled ||
        submittingRef.current ||
        committedSecretRef.current ||
        secretRemovedRef.current
      ) {
        return;
      }
      enterExistingSecretStep(source);
    })();
    return () => {
      cancelled = true;
    };
  }, [addingAccount]);

  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      committedSecretRef.current = null;
      vaultEpochAtCommitRef.current = null;
    };
  }, []);

  // While a submit is in flight, leaving would strand a half-done setup (e.g. a
  // PIN committed with no account). Block every pop path: header back is hidden,
  // the iOS swipe gesture is disabled, and beforeRemove (hardware back, any
  // programmatic pop) is prevented.
  React.useEffect(() => {
    navigation.setOptions({ gestureEnabled: !submitting });
  }, [navigation, submitting]);

  React.useEffect(() => {
    return navigation.addListener('beforeRemove', (e) => {
      if (submittingRef.current) {
        e.preventDefault();
      }
    });
  }, [navigation]);

  React.useEffect(() => {
    return () => {
      // TASK-422: the QR preview owns account secrets and releases them on unmount.
      // TASK-224: unmount (back, swipe-dismiss, hardware back, completion)
      // releases the recovery phrase. The source screen stores a fresh id
      // on every navigate, so returning and continuing again still works.
      // Skipped while a submit is in flight: that submit's own finally releases
      // it once the import has run (it checks mountedRef).
      if (!submittingRef.current) {
        clearAccountSecret(mnemonicSecretId);
        dropPhraseResolution(mnemonicSecretId);
      }
    };
  }, [accounts, mnemonicSecretId]);

  // The user does not know the existing secret: after a confirm, remove only
  // the credential and continue to new-secret setup here. Cancel does nothing.
  const removeUnknownSecret = async (existing: SecretSource) => {
    if (submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    try {
      let removed = true;
      let refused = false;
      try {
        await removePinKeptForFoundAccounts();
      } catch (error) {
        refused = error instanceof PinRemovalRefusedError;
        // A removal that failed part way may still have removed it.
        removed = await withStrictReadTimeout(
          AccountSecureStorage.hasPinStrict()
        ).then(
          (hasPin) => hasPin === false,
          () => false
        );
      }
      // A secret verified earlier in this session may be gone with the
      // credential, even when the outcome is unknown: drop it, so the next
      // Continue checks the secret again, which fails closed without one.
      committedSecretRef.current = null;
      vaultEpochAtCommitRef.current = null;
      if (mountedRef.current) {
        setPin('');
        setConfirmPin('');
      }
      if (!removed) {
        Alert.alert(
          'Error',
          refused
            ? secretNotRemovableMessage(existing)
            : `The ${secretNoun(existing)} was not removed. Try again.`
        );
        return;
      }
      secretRemovedRef.current = true;
      if (mountedRef.current) setExistingSecretSource(null);
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  // A found key needs this device's existing secret: ask for it instead of
  // setting a new one.
  const askForExistingSecret = async () => {
    const source = await readExistingSecretSource();
    if (mountedRef.current) enterExistingSecretStep(source);
    Alert.alert(
      `Existing ${secretNoun(source)} needed`,
      existingSecretMessage(source)
    );
  };

  const confirmUnknownSecret = (existing: SecretSource) => {
    if (submittingRef.current) return;
    const noun = secretNoun(existing);
    Alert.alert(`Set a new ${noun}?`, unknownSecretMessage(existing), [
      { text: 'Cancel', style: 'cancel' },
      {
        text: `Set a new ${noun}`,
        style: 'destructive',
        onPress: () => removeUnknownSecret(existing),
      },
    ]);
  };

  const isPhraseSource = source === 'create' || source === 'mnemonic';
  // Presence check only — the copy returned by getAccountSecret is dropped
  // immediately. Used to fail BEFORE any PIN is set when the phrase is gone
  // (e.g. TASK-213 cold-boot: params rehydrate, the in-memory store does not).
  const hasStoredMnemonic = (): boolean =>
    !!mnemonicSecretId && !!getAccountSecret(mnemonicSecretId)?.mnemonic;

  const checkBiometricAvailability = async () => {
    const available = await LocalAuthentication.hasHardwareAsync();
    const enrolled = await LocalAuthentication.isEnrolledAsync();
    setBiometricAvailable(available && enrolled);
  };

  const isPassphrase = mode === 'passphrase';
  const secretLabel = isPassphrase ? 'passphrase' : 'PIN';

  // Store the secret first — atomic first-secret setup (DOC-137 §5.4). Re-wraps
  // any pre-existing device-key accounts under the new secret before committing
  // the credential (verify-before-delete), so onboarding never strands keys.
  const setUpSecretAndBiometrics = async () => {
    setSetupStep(`Setting up ${secretLabel}...`);
    await authSetupPin(pin, mode);
    committedSecretRef.current = { secret: pin, mode };
    vaultEpochAtCommitRef.current = SessionKeyVault.currentEpoch();

    // Store biometric preference. When the user opts into biometrics at
    // onboarding, capture the just-set PIN behind the write-time auth gate
    // (DOC-137 §3.3) so the biometric-convenience item exists on first launch
    // and biometric unlock can populate the session vault — otherwise the very
    // first biometric unlock would find no item and fall back to PIN. The
    // convenience write is best-effort: if it fails (e.g. the OS auth is
    // cancelled at write), biometrics is left disabled and onboarding proceeds.
    setSetupStep('Configuring security...');
    biometricNotOnRef.current = false;
    if (biometricEnabled) {
      try {
        await AccountSecureStorage.setBiometricSecret(
          pin,
          mode,
          'Enable biometric unlock'
        );
        await AccountSecureStorage.setBiometricEnabled(true);
      } catch {
        console.warn('Failed to enable biometric convenience during setup');
        biometricNotOnRef.current = true;
        await AccountSecureStorage.setBiometricEnabled(false);
      }
    } else {
      await AccountSecureStorage.setBiometricEnabled(false);
    }
    // The unlock that follows keeps the session's flag as it is, so without
    // this the lock screen would offer no biometrics until a restart.
    noteBiometricsStored(biometricEnabled && !biometricNotOnRef.current);
  };

  React.useEffect(() => {
    if (source !== 'create') return;
    let wasUnlocked = AppLockSignal.isUnlocked();
    return AppLockSignal.subscribe(() => {
      const unlocked = AppLockSignal.isUnlocked();
      if (wasUnlocked && !unlocked && !createCommitted.current) {
        clearAccountSecret(mnemonicSecretId);
        committedSecretRef.current = null;
        vaultEpochAtCommitRef.current = null;
        setPin('');
        setConfirmPin('');
        if (!submittingRef.current) navigation.goBack();
      }
      wasUnlocked = unlocked;
    });
  }, [source, mnemonicSecretId, navigation]);

  React.useEffect(() => {
    let wasUnlocked = AppLockSignal.isUnlocked();
    return AppLockSignal.subscribe(() => {
      const unlocked = AppLockSignal.isUnlocked();
      if (wasUnlocked && !unlocked) lockedDuringSetupRef.current = true;
      wasUnlocked = unlocked;
    });
  }, []);

  const lockedSinceCommit = () =>
    lockedDuringSetupRef.current ||
    vaultEpochAtCommitRef.current === null ||
    SessionKeyVault.currentEpoch() !== vaultEpochAtCommitRef.current;

  // Skip or refuse the unlock and recheck auth if a lock lands after the
  // secret is committed (lock signal transition or vault epoch change) or
  // the screen loses focus during verification.
  const startSessionFromSetup = async () => {
    const isCurrent = () =>
      mountedRef.current && !lockedSinceCommit() && navigation.isFocused();
    try {
      if (
        committedSecretRef.current &&
        !lockedSinceCommit() &&
        (await unlock(committedSecretRef.current.secret, isCurrent))
      ) {
        return;
      }
    } catch {
      // A rejected unlock needs the same lock check as a refused unlock.
    } finally {
      committedSecretRef.current = null;
      vaultEpochAtCommitRef.current = null;
      setPin('');
      setConfirmPin('');
    }

    try {
      await recheckAuthState();
    } catch {
      console.warn('Failed to recheck authentication after security setup');
    }
  };

  // `message`, plus the line about biometrics if that is still to be told. In
  // one alert: on Android a second alert replaces the first.
  const withBiometricNotice = (message: string): string => {
    if (!biometricNotOnRef.current) return message;
    biometricNotOnRef.current = false;
    return `${message}\n\n${BIOMETRIC_NOT_ON_MESSAGE}`;
  };

  const showSetupDone = (successMessage: string | null) => {
    if (successMessage) {
      Alert.alert('Success', withBiometricNotice(successMessage));
    } else if (biometricNotOnRef.current) {
      biometricNotOnRef.current = false;
      Alert.alert('Biometric Unlock', BIOMETRIC_NOT_ON_MESSAGE);
    }
  };

  const finishCreate = async () => {
    setSetupStep('Finalizing...');
    await useWalletStore.getState().refresh();
    clearAccountSecret(mnemonicSecretId);
    await startSessionFromSetup();
    createFinished.current = true;
    submittingRef.current = false;
    if (addingAccount) {
      navigation.reset({
        index: 0,
        routes: [{ name: 'Main', params: { screen: 'Home' } }],
      });
      showSetupDone('New account created successfully!');
    } else {
      // Reset, not navigate: a pushed Main would leave CreateWallet, still
      // holding the phrase, under Home where back could reach it.
      navigation.reset({ index: 0, routes: [{ name: 'Main' }] });
      showSetupDone(null);
    }
  };

  const showCreateRetry = (retry: () => Promise<void>, error?: unknown) => {
    if (!createCommitted.current && !hasStoredMnemonic()) {
      Alert.alert('Error', MNEMONIC_UNAVAILABLE_MESSAGE);
      return;
    }
    const message =
      error instanceof Error &&
      error.message === ORPHAN_PIN_UNVERIFIABLE_MESSAGE
        ? 'Failed to setup wallet security: ' + ORPHAN_PIN_UNVERIFIABLE_MESSAGE
        : createCommitted.current
          ? 'Your account is saved. Finishing setup failed.'
          : addingAccount && committedSecretRef.current
            ? 'Your PIN is set, but the account was not added. Your recovery phrase is still available.'
            : 'Failed to create new account. Your recovery phrase is still available.';
    Alert.alert('Error', message, [
      { text: 'Keep', style: 'cancel' },
      {
        text: 'Retry',
        onPress: () => {
          void retry();
        },
      },
    ]);
  };

  const handleComplete = async () => {
    if (submittingRef.current || createFinished.current) return;
    if (source === 'create' && createCommitted.current) {
      submittingRef.current = true;
      setSubmitting(true);
      try {
        await finishCreate();
      } catch {
        showCreateRetry(handleComplete);
      } finally {
        submittingRef.current = false;
        setSubmitting(false);
        setSetupStep('');
      }
      return;
    }
    if (source === 'create' && backupVerifiedParam !== true) {
      Alert.alert(
        'Error',
        'Pass the recovery phrase quiz before creating this account.'
      );
      return;
    }
    if (isPassphrase) {
      if (pin.length < PASSPHRASE_MIN) {
        Alert.alert(
          'Error',
          `Passphrase must be at least ${PASSPHRASE_MIN} characters`
        );
        return;
      }
    } else if (!pin || pin.length !== 6) {
      Alert.alert('Error', 'PIN must be 6 digits');
      return;
    }

    if (!existingSecretSource && pin !== confirmPin) {
      Alert.alert(
        'Error',
        isPassphrase ? 'Passphrases do not match' : 'PINs do not match'
      );
      return;
    }

    if (isPhraseSource && !hasStoredMnemonic()) {
      Alert.alert('Error', MNEMONIC_UNAVAILABLE_MESSAGE);
      return;
    }

    if (
      source === 'qr' &&
      accounts?.some((account) => {
        if (account.type !== 'standard') return false;
        // Presence only: drop the returned copy before any async setup work.
        const secret = account.secretId
          ? getAccountSecret(account.secretId)
          : undefined;
        return !secret || (!secret.mnemonic && !secret.privateKey);
      })
    ) {
      Alert.alert('Error', QR_SECRETS_UNAVAILABLE_MESSAGE);
      return;
    }

    // Retry after an import failure: the credential was already committed by
    // this screen. AccountSecureStorage.setupPin is FIRST-secret setup (it
    // rewraps with no current secret and overwrites the credential without
    // verifying the old one), so it must not run again. Require the same
    // secret so the user can't believe a different PIN took effect.
    const committed = committedSecretRef.current;
    if (committed && (committed.secret !== pin || committed.mode !== mode)) {
      const committedLabel =
        committed.mode === 'passphrase' ? 'passphrase' : 'PIN';
      Alert.alert(
        'Error',
        `Your ${committedLabel} is already set. Enter the same ${committedLabel} to continue.`
      );
      return;
    }

    // TASK-522: whether this submit added the account (or any scanned one),
    // so a failure after the PIN is committed can say what is true.
    let accountAdded = false;
    submittingRef.current = true;
    try {
      setSubmitting(true);

      if (!committed && existingSecretSource) {
        // Use the existing credential: verify it through the throttled check
        // and store nothing. The import below then runs unchanged.
        setSetupStep(`Checking ${secretLabel}...`);
        const check = await AccountSecureStorage.checkPin(pin);
        if (check === 'unreadable') {
          // Before the throttle read: that read may fail too, and it would then
          // report a lockout.
          setPin('');
          Alert.alert(
            pinUnreadableTitle(secretLabel),
            pinUnreadableText(secretLabel)
          );
          return;
        }
        if (check !== 'verified') {
          let lockedOut = false;
          try {
            const throttle = await AccountSecureStorage.getPinThrottleState();
            lockedOut =
              throttle.lockedUntil !== null &&
              // This reads the clock only in the submit event after PIN verification.
              // eslint-disable-next-line react-hooks/purity
              Date.now() < throttle.lockedUntil;
          } catch {
            // Fall through to the wrong-PIN message.
          }
          setPin('');
          if (lockedOut) {
            Alert.alert(
              'Too Many Attempts',
              'Too many failed attempts. Please try again later.'
            );
          } else {
            Alert.alert(
              `Incorrect ${secretLabel}`,
              `That isn't this device's ${secretLabel}. Try again.`
            );
          }
          return;
        }
        committedSecretRef.current = { secret: pin, mode };
        vaultEpochAtCommitRef.current = SessionKeyVault.currentEpoch();
      } else if (!committed) {
        if (addingAccount) {
          // TASK-522: this wallet already holds accounts, so a PIN found now
          // is never an orphan to heal: it appeared after the source screen
          // checked. Refuse and store nothing; the source screen imports
          // directly once a PIN exists.
          let pinExists: boolean;
          try {
            pinExists = await withStrictReadTimeout(
              AccountSecureStorage.hasPinStrict()
            );
          } catch {
            throw new Error(ORPHAN_PIN_UNVERIFIABLE_MESSAGE);
          }
          if (pinExists) {
            Alert.alert('Error', PIN_ALREADY_SET_MESSAGE);
            return;
          }
        } else {
          // TASK-413 DR-1 / #195: re-entry after an abandoned import may leave
          // a PIN with no keys. Strict reads must fail closed before
          // first-secret setup; same-session retries keep their already
          // committed credential.
          let foundKeyNeedsPin = false;
          try {
            if (
              await withStrictReadTimeout(AccountSecureStorage.hasPinStrict())
            )
              await clearOrphanPin();
          } catch (error) {
            if (!(error instanceof FoundKeyNeedsPinError)) {
              throw new Error(ORPHAN_PIN_UNVERIFIABLE_MESSAGE);
            }
            foundKeyNeedsPin = true;
          }
          // The PIN was kept because a found key needs it.
          if (foundKeyNeedsPin) {
            await askForExistingSecret();
            return;
          }
        }
        try {
          await setUpSecretAndBiometrics();
        } catch (error) {
          // The setup itself found a PIN a found key needs (one that
          // appeared after the check above). Onboarding only: adding an
          // account never uses the existing-PIN step.
          if (addingAccount || !(error instanceof FoundKeyNeedsPinError)) {
            throw error;
          }
          await askForExistingSecret();
          return;
        }
      }

      let successMessage: string | null = null;

      // Handle different onboarding sources
      if (isPhraseSource) {
        // Standard wallet creation flow
        setSetupStep('Creating wallet...');
        const normalizedLabel = accountLabel.trim();
        let imported = false;
        try {
          // TASK-224: read the phrase from the in-memory holder at import time.
          // Re-checked here (not just in the pre-check above) because the entry
          // can be cleared while setupPin is awaited. Never import with an
          // empty phrase.
          const mnemonic = mnemonicSecretId
            ? getAccountSecret(mnemonicSecretId)?.mnemonic
            : undefined;
          if (!mnemonic) {
            throw new Error(MNEMONIC_UNAVAILABLE_MESSAGE);
          }
          // TASK-522: an added account keeps its source screen's default label.
          const defaultLabel = !addingAccount
            ? 'Main Account'
            : source === 'create'
              ? nextNumberedAccountLabel(
                  (useWalletStore.getState().wallet?.accounts ?? []).map(
                    (a) => a.label
                  )
                )
              : `Imported Account ${new Date().toLocaleDateString()}`;
          const request: ImportAccountRequest = {
            type: AccountType.STANDARD,
            mnemonic,
            label: normalizedLabel || defaultLabel,
            // TASK-45 / DR-11, amended by TASK-556. isPhraseSource admits
            // only 'create' and 'mnemonic'. 'create' counts only when the
            // verification quiz was passed; 'mnemonic' counts only when
            // MnemonicImport reports the phrase typed in, and otherwise is a
            // pasted phrase.
            backupVerified:
              source === 'create'
                ? backupVerifiedAtImport('quiz', true)
                : backupVerifiedAtImport(
                    phraseTypedParam === true ? 'entered-phrase' : 'pasted'
                  ),
          };
          if (source === 'mnemonic' && postQuantumPlan) {
            // The phrase was resolved on the import screen; import the plan
            // now that the PIN is set (a post-quantum key needs one).
            const result = await importResolvedPhrase({
              plan: postQuantumPlan,
              mnemonic,
              // A post-quantum account alone keeps its numbered default.
              label:
                normalizedLabel ||
                (postQuantumPlan === 'post-quantum' ? undefined : defaultLabel),
              backupVerified: request.backupVerified === true,
              resolution: peekPhraseResolution(mnemonicSecretId),
              importers: addingAccount
                ? {
                    importStandard: (r) =>
                      useWalletStore.getState().importAccount(r),
                    importPostQuantum: (r) =>
                      useWalletStore.getState().importFalconAccount(r),
                  }
                : {
                    importStandard: (r) =>
                      MultiAccountWalletService.importStandardAccount(r),
                    importPostQuantum: (r) =>
                      MultiAccountWalletService.importFalconAccountFromMnemonic(
                        r
                      ),
                  },
            });
            imported = true;
            accountAdded = true;
            if (result.postQuantumFailed) {
              Alert.alert(
                'Account partly added',
                withBiometricNotice(
                  phrasePartialImportCopy(result.postQuantumFailed)
                )
              );
            } else if (addingAccount) {
              successMessage = 'Account imported successfully!';
            }
          } else {
            // TASK-522: an added account goes through the wallet store, as the
            // source screens' direct import does (account state, notification
            // and realtime subscribe).
            const importedAccount = addingAccount
              ? await useWalletStore.getState().importAccount(request)
              : await MultiAccountWalletService.importStandardAccount(request);
            imported = true;
            accountAdded = true;
            if (source === 'create') {
              createCommitted.current = true;
              completeCreateCommit(mnemonicSecretId);
            } else {
              console.log(
                'Successfully created account:',
                importedAccount.address
              );
            }
            if (addingAccount) {
              successMessage =
                source === 'create'
                  ? 'New account created successfully!'
                  : 'Account imported successfully!';
              if (source === 'create') {
                // As CreateAccount does. Best-effort: the account is stored.
                try {
                  await useWalletStore
                    .getState()
                    .setActiveAccount(importedAccount.id);
                } catch (error) {
                  console.warn(
                    'Failed to set the new account active:',
                    redactError(error)
                  );
                }
              }
            }
          }
        } finally {
          // Import errors retain the phrase for retry. Creates also retain it
          // until finalization succeeds; other imports release it on success.
          // A submit that outlived the screen must release it here, since the
          // unmount cleanup deferred to this operation.
          if ((imported && source !== 'create') || !mountedRef.current) {
            clearAccountSecret(mnemonicSecretId);
            dropPhraseResolution(mnemonicSecretId);
          }
        }
      } else if ((source === 'qr' || source === 'watch') && accounts) {
        // QR import or watch account flow - import the scanned accounts
        setSetupStep(
          source === 'qr' ? 'Importing accounts...' : 'Adding watch account...'
        );
        let successCount = 0;
        let failedCount = 0;

        for (const account of accounts) {
          try {
            if (account.type === 'standard') {
              const secret = account.secretId
                ? getAccountSecret(account.secretId)
                : undefined;

              if (!secret || (!secret.mnemonic && !secret.privateKey)) {
                throw new Error('Secure account data unavailable for import');
              }

              // As AccountImportPreview does: upgrading a watch account deletes
              // the watch entry first, so the import does not meet it as a
              // duplicate.
              if (account.isUpgrade && account.existingAccountId) {
                try {
                  await MultiAccountWalletService.deleteAccount(
                    account.existingAccountId,
                    {
                      address: account.address,
                      type: AccountType.WATCH,
                      keyless: true,
                    }
                  );
                } catch (error) {
                  // TASK-875: a retry after a completed delete and a failed import meets
                  // the precondition error forever unless the record is confirmed gone.
                  if (
                    !(error instanceof AccountDeletionPreconditionError) ||
                    !(await watchEntryAlreadyRemoved(
                      account.existingAccountId,
                      account.address
                    ))
                  ) {
                    throw error;
                  }
                }
              }

              const request: ImportAccountRequest = {
                type: AccountType.STANDARD,
                label:
                  account.name ||
                  `Imported Account ${new Date().toLocaleDateString()}`,
              };
              if (secret.mnemonic) {
                request.mnemonic = secret.mnemonic;
              } else if (secret.privateKey) {
                request.privateKey = secret.privateKey;
              }
              await MultiAccountWalletService.importStandardAccount(request);
              clearAccountSecret(account.secretId);
            } else {
              const request: AddWatchAccountRequest = {
                type: AccountType.WATCH,
                address: account.address,
                label:
                  account.name ||
                  `Watch Account ${new Date().toLocaleDateString()}`,
              };
              await MultiAccountWalletService.addWatchAccount(request);
            }
            successCount++;
          } catch (error) {
            console.error(
              `Failed to import account ${redactAddress(account.address)}:`,
              redactError(error)
            );
            failedCount++;
          }
        }

        if (successCount === 0 && failedCount > 0) {
          throw new Error('No accounts were imported');
        }
        if (successCount > 0) accountAdded = true;
        if (failedCount > 0) {
          Alert.alert(
            'Import Warning',
            withBiometricNotice(
              `${successCount} accounts imported successfully. ${failedCount} accounts failed to import.`
            )
          );
        }
      } else if (source === 'ledger') {
        // Ledger accounts are already imported prior to security setup
        setSetupStep('Saving security preferences...');
      }

      if (source === 'create') {
        await finishCreate();
        return;
      }
      setSetupStep('Finalizing...');
      await useWalletStore.getState().refresh();
      await startSessionFromSetup();
      // Done: drop the in-flight guard before leaving so beforeRemove can't
      // block this navigation.
      submittingRef.current = false;
      if (addingAccount) {
        // TASK-522: a reset, not a navigate. Navigating to Main would return
        // to the source screen still on its backup step, phrase on screen.
        navigation.reset({
          index: 0,
          routes: [{ name: 'Main', params: { screen: 'Home' } }],
        });
      } else {
        // TASK-800: a reset, not a navigate, as finishCreate does. A pushed
        // Main keeps the onboarding import screen mounted under Home, and
        // its useSecureScreen (FLAG_SECURE on Android) then blocks every
        // screenshot until the app restarts.
        navigation.reset({ index: 0, routes: [{ name: 'Main' }] });
      }
      showSetupDone(successMessage);
    } catch (error) {
      if (source === 'create') {
        showCreateRetry(handleComplete, error);
        return;
      }
      console.error('Security setup error:', error);
      const reason = error instanceof Error ? error.message : 'Unknown error';
      // TASK-522: adding an account, once the PIN is committed the failure is
      // the account's, not the security setup's. The screen stays, and the
      // committed-PIN retry above adds the account without a second setup.
      Alert.alert(
        'Error',
        addingAccount && committedSecretRef.current && !accountAdded
          ? `Your PIN is set, but the account was not added: ${reason}`
          : 'Failed to setup wallet security: ' + reason
      );
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
      setSetupStep('');
    }
  };

  return (
    <NFTBackground>
      <SafeAreaView
        style={styles.container}
        edges={['top', 'bottom']}
        onTouchStart={reportUserActivity}
      >
        <UniversalHeader
          scrollY={scrollY}
          title="Security Setup"
          largeTitle
          showBackButton={!submitting}
          onBackPress={() => {
            if (!submittingRef.current) navigation.goBack();
          }}
          showAccountSelector={false}
          onAccountSelectorPress={() => {}}
        />
        <KeyboardAwareScrollView
          scrollEventThrottle={16}
          onScroll={(event) => scrollY.set(event.nativeEvent.contentOffset.y)}
          style={styles.scrollView}
          contentContainerStyle={styles.content}
          keepVisibleRef={submitButtonRef}
        >
          <LockTile />
          <Text
            style={[styles.subtitle, { color: theme.colors.textSecondary }]}
          >
            {existingSecretSource
              ? existingSecretMessage(existingSecretSource)
              : addingAccount
                ? ADDING_ACCOUNT_SUBTITLE
                : source === 'qr'
                  ? 'Secure your imported accounts with a PIN and optional biometric authentication'
                  : source === 'watch'
                    ? 'Secure your watch account with a PIN and optional biometric authentication'
                    : source === 'ledger'
                      ? 'Secure access to your Ledger accounts with a PIN and optional biometric authentication'
                      : 'Secure your wallet with a PIN and optional biometric authentication'}
          </Text>

          <GlassCard variant="medium" padding="md" style={styles.formCard}>
            {(source === 'create' || source === 'mnemonic') && (
              <GlassInput
                label="Account Name (optional)"
                placeholder="Wallet account name"
                value={accountLabel}
                onChangeText={setAccountLabel}
                returnKeyType="done"
                autoCapitalize="words"
                autoCorrect={false}
                leftIcon="person-outline"
              />
            )}

            {existingSecretSource ? (
              existingSecretSource === 'passphrase' ? (
                <GlassInput
                  label="Existing passphrase"
                  placeholder="Enter passphrase"
                  value={pin}
                  onChangeText={setPin}
                  autoCapitalize="none"
                  autoCorrect={false}
                  secureTextEntry
                  leftIcon="key-outline"
                />
              ) : (
                <GlassInput
                  label="Existing PIN"
                  placeholder="Enter PIN"
                  value={pin}
                  onChangeText={setPin}
                  keyboardType="numeric"
                  maxLength={6}
                  secureTextEntry
                  leftIcon="lock-closed-outline"
                />
              )
            ) : (
              <>
                {/* PIN vs passphrase mode toggle. Switching clears the fields so a
                half-typed PIN can't leak into a passphrase submit (or vice-versa). */}
                <View style={styles.modeToggle}>
                  {(['pin', 'passphrase'] as const).map((m) => {
                    const active = mode === m;
                    return (
                      <Pressable
                        key={m}
                        onPress={() => {
                          if (mode === m) return;
                          setMode(m);
                          setPin('');
                          setConfirmPin('');
                        }}
                        style={[
                          styles.modeOption,
                          active && {
                            backgroundColor: theme.colors.primary,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.modeOptionText,
                            {
                              color: active
                                ? theme.colors.buttonText
                                : theme.colors.text,
                            },
                          ]}
                        >
                          {m === 'pin' ? '6-digit PIN' : 'Passphrase'}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>

                {isPassphrase ? (
                  <>
                    {/* Only oneTimeCode keeps iOS from covering the keyboard with its strong password sheet. */}
                    <GlassInput
                      label={`Create passphrase (min ${PASSPHRASE_MIN} chars)`}
                      placeholder="Enter passphrase"
                      value={pin}
                      onChangeText={setPin}
                      autoCapitalize="none"
                      autoCorrect={false}
                      textContentType="oneTimeCode"
                      secureTextEntry
                      leftIcon="key-outline"
                    />
                    <PassphraseStrengthMeter
                      secret={pin}
                      minLength={PASSPHRASE_MIN}
                    />
                    <GlassInput
                      label="Confirm passphrase"
                      placeholder="Confirm passphrase"
                      value={confirmPin}
                      onChangeText={setConfirmPin}
                      autoCapitalize="none"
                      autoCorrect={false}
                      textContentType="oneTimeCode"
                      secureTextEntry
                      leftIcon="key-outline"
                    />
                  </>
                ) : (
                  <>
                    <GlassInput
                      label="Create 6-digit PIN"
                      placeholder="Enter PIN"
                      value={pin}
                      onChangeText={setPin}
                      keyboardType="numeric"
                      maxLength={6}
                      secureTextEntry
                      leftIcon="lock-closed-outline"
                    />
                    <GlassInput
                      label="Confirm PIN"
                      placeholder="Confirm PIN"
                      value={confirmPin}
                      onChangeText={setConfirmPin}
                      keyboardType="numeric"
                      maxLength={6}
                      secureTextEntry
                      leftIcon="lock-closed-outline"
                    />
                  </>
                )}

                {biometricAvailable && (
                  <GlassSurface level={2} style={styles.biometricContainer}>
                    <View style={styles.biometricLeft}>
                      <View
                        style={[
                          styles.biometricIcon,
                          { backgroundColor: `${theme.colors.primary}15` },
                        ]}
                      >
                        <Ionicons
                          name="finger-print"
                          size={20}
                          color={theme.colors.primaryDark}
                        />
                      </View>
                      <Text
                        style={[
                          styles.biometricLabel,
                          { color: theme.colors.text },
                        ]}
                      >
                        Enable Biometric Authentication
                      </Text>
                    </View>
                    <ThemedSwitch
                      hitSlop={8}
                      value={biometricEnabled}
                      onValueChange={setBiometricEnabled}
                    />
                  </GlassSurface>
                )}
              </>
            )}
          </GlassCard>

          <View ref={submitButtonRef} collapsable={false}>
            <GlassButton
              variant="primary"
              label={
                submitting
                  ? setupStep || 'Setting up...'
                  : existingSecretSource
                    ? 'Continue'
                    : 'Complete Setup'
              }
              icon={submitting ? undefined : 'checkmark-circle'}
              loading={submitting}
              disabled={
                !pin || (!existingSecretSource && !confirmPin) || submitting
              }
              onPress={handleComplete}
              fullWidth
              glow
              size="lg"
            />
          </View>

          {existingSecretSource && (
            <Pressable
              onPress={() => {
                if (!submittingRef.current)
                  navigation.navigate('RestoreWallet', { isOnboarding: true });
              }}
              disabled={submitting}
              style={styles.forgotButton}
            >
              <Text
                style={[styles.forgotText, { color: theme.colors.primaryDark }]}
              >
                Forgot it? You can restore from a backup file instead.
              </Text>
            </Pressable>
          )}

          {existingSecretSource && (
            <Pressable
              onPress={() => confirmUnknownSecret(existingSecretSource)}
              disabled={submitting}
              style={styles.forgotButton}
            >
              <Text
                style={[styles.forgotText, { color: theme.colors.primaryDark }]}
              >
                I don&apos;t know it
              </Text>
            </Pressable>
          )}
        </KeyboardAwareScrollView>
      </SafeAreaView>
    </NFTBackground>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: {
      flex: 1,
    },
    scrollView: {
      flex: 1,
    },
    content: {
      flexGrow: 1,
      paddingHorizontal: theme.spacing.lg,
      paddingVertical: theme.spacing.lg,
    },
    subtitle: {
      marginTop: theme.spacing.md,
      fontSize: theme.typography.body.fontSize,
      marginBottom: theme.spacing.lg,
      textAlign: 'center',
      lineHeight: 22,
    },
    formCard: {
      borderRadius: theme.borderRadius.xxl,
      marginBottom: theme.spacing.lg,
      gap: theme.spacing.md,
    },
    modeToggle: {
      flexDirection: 'row',
      gap: theme.spacing.xs,
      backgroundColor: theme.glassLevels[1].fill,
      borderWidth: 1,
      borderColor: theme.glassLevels[1].border,
      borderRadius: theme.borderRadius.lg,
      padding: theme.spacing.xs,
    },
    modeOption: {
      minHeight: 44,
      justifyContent: 'center',
      flex: 1,
      paddingVertical: theme.spacing.sm,
      borderRadius: theme.borderRadius.md,
      alignItems: 'center',
    },
    modeOptionText: {
      textAlign: 'center',
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
    },
    biometricContainer: {
      flexDirection: 'row',
      alignItems: 'center',
      minHeight: 60,
      borderRadius: theme.borderRadius.lg,
      paddingHorizontal: theme.spacing.sm,
      paddingVertical: theme.spacing.sm,
    },
    biometricLeft: {
      flexDirection: 'row',
      alignItems: 'center',
      flex: 1,
    },
    biometricIcon: {
      width: 36,
      height: 36,
      borderRadius: theme.borderRadius.md,
      alignItems: 'center',
      justifyContent: 'center',
      marginRight: theme.spacing.sm,
    },
    biometricLabel: {
      fontSize: theme.typography.bodySmall.fontSize,
      fontWeight: '500',
      flex: 1,
    },
    forgotButton: {
      paddingVertical: theme.spacing.md,
    },
    forgotText: {
      textAlign: 'center',
      fontSize: theme.typography.bodySmall.fontSize,
      fontWeight: '500',
    },
  });
