import { useTabBarLayout } from '@/components/navigation/TabBarInsets';
import { GlassBanner } from '@/components/common/GlassBanner';
import { GlassButton } from '@/components/common/GlassButton';
import { CoastSafeArea } from '@/components/common/CoastSafeArea';
import KeyboardAwareScrollView from '@/components/common/KeyboardAwareScrollView';
import { useCoverPaused } from '@/hooks/useCoverPaused';
import React, { useState, useCallback, useEffect, useRef } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  Alert,
  AppState,
} from 'react-native';

import {
  useNavigation,
  useRoute,
  CommonActions,
} from '@react-navigation/native';
import { Ionicons } from '@/components/common/Ionicons';
import * as DocumentPicker from 'expo-document-picker';
import * as Updates from 'expo-updates';
import { useTheme } from '@/contexts/ThemeContext';
import { useAuth } from '@/contexts/AuthContext';
import { useWalletStore } from '@/store/walletStore';
import { useNetworkStore } from '@/store/networkStore';
import {
  readStoredAppMode,
  useRemoteSignerStore,
} from '@/store/remoteSignerStore';
import { useThemedStyles, useThemeColors } from '@/hooks/useThemedStyles';
import { useFullWidthBar } from '@/hooks/useContentWidth';
import { useWallpaperLabelStyle } from '@/hooks/useWallpaperLabelStyle';
import { Theme } from '@/constants/themes';
import { GlassCard } from '@/components/common/GlassCard';
import PasswordInputModal from '@/components/backup/PasswordInputModal';
import BackupProgressModal from '@/components/backup/BackupProgressModal';
import RestoreConfirmationModal from '@/components/backup/RestoreConfirmationModal';
import OldPinStep from '@/components/backup/OldPinStep';
import ForgottenPinConsent from '@/components/backup/ForgottenPinConsent';
import { AccountSecureStorage } from '@/services/secure/AccountSecureStorage';
import { ENTER_PIN_INSTEAD_TEXT } from '@/services/backup/forgottenPinCopy';
import {
  ORPHAN_PIN_UNVERIFIABLE_MESSAGE,
  withStrictReadTimeout,
} from '@/services/secure/orphanPin';
import { reportUserActivity } from '@/services/secure/userActivity';
import { useFalconReadyState } from '@/hooks/useFalconReadyState';
import { MultiAccountWalletService } from '@/services/wallet';
import {
  BackupService,
  RestoreProgress,
  BackupInfo,
  BackupError,
} from '@/services/backup';
import {
  buildRestoreReport,
  formatRestoreReport,
  RESTORE_ADDS_TEXT,
  SETTINGS_STAY_TEXT,
} from '@/services/backup/restoreReport';
import { errorKind } from '@/utils/logRedaction';

// How long a verified old PIN keeps the session vault filled on this screen.
const OLD_PIN_SESSION_MS = 5 * 60 * 1000;

const PASSWORD_SUBTITLE =
  'Enter the password you used when creating this backup.';
// Shown while the file check waits for the Falcon self-test, which a file
// holding post-quantum accounts needs before anything is read from it.
const FALCON_CHECK_SUBTITLE =
  'Checking that this device can use post-quantum accounts…';
const POST_QUANTUM_REFUSED_TITLE = "Can't restore on this device";
// A fresh restore whose app mode differs from the running one restarts in it.
const RESTART_IN_SIGNER_MODE_TEXT =
  'This backup is from a device in Signer Mode. The app restarts now in Signer Mode; then set your PIN.';
const RESTART_IN_WALLET_MODE_TEXT =
  'This backup is from a device in Wallet Mode. The app restarts now in Wallet Mode; then set your PIN.';

/** Post-quantum accounts the file adds with their keys (absent: none). */
const postQuantumCount = (info: BackupInfo): number =>
  info.accountTypes?.postQuantum ?? 0;

const isPostQuantumRefusal = (error: unknown): error is BackupError =>
  error instanceof BackupError &&
  (error as { code?: string }).code === 'POST_QUANTUM_UNAVAILABLE';

export default function RestoreWalletScreen() {
  const tabBar = useTabBarLayout();
  const covered = useCoverPaused();
  const navigation = useNavigation();
  const route = useRoute();
  const isOnboarding = (route.params as { isOnboarding?: boolean } | undefined)
    ?.isOnboarding;
  const {
    recheckAuthState,
    unlockForRestore,
    canOfferBiometricForRestore,
    unlockForRestoreWithBiometrics,
    clearRestoreVault,
  } = useAuth();
  // One selector, one primitive (a derived object would loop the store).
  const deviceAccountCount = useWalletStore(
    (state) => state.wallet?.accounts.length ?? 0
  );
  const { reloadTheme, theme } = useTheme();
  const falconState = useFalconReadyState();
  const styles = useThemedStyles(createStyles);
  const fullWidthBar = useFullWidthBar(theme.spacing.lg);
  const labelStyle = useWallpaperLabelStyle();
  const colors = useThemeColors();

  // State
  const [selectedFile, setSelectedFile] = useState<{
    uri: string;
    name: string;
  } | null>(null);
  // The latest selected file, for callbacks that run after a render has passed
  // (the Restore Failed alert's OK).
  const selectedFileRef = useRef(selectedFile);
  useEffect(() => {
    selectedFileRef.current = selectedFile;
  }, [selectedFile]);
  const [showPasswordModal, setShowPasswordModal] = useState(false);
  const [showProgressModal, setShowProgressModal] = useState(false);
  const [showConfirmationModal, setShowConfirmationModal] = useState(false);
  const [progress, setProgress] = useState<RestoreProgress | null>(null);
  const [backupInfo, setBackupInfo] = useState<BackupInfo | null>(null);
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | undefined>();
  const [isValidating, setIsValidating] = useState(false);
  // The old-PIN step (DOC-507 section 3): on an onboarding restore where the
  // device still holds a PIN credential, the PIN is verified BEFORE a file is
  // chosen. 'needed' blocks the file chooser; 'verified' carries the vault epoch
  // the verify produced.
  const [oldPin, setOldPin] = useState<
    'checking' | 'none' | 'needed' | 'verified' | 'forgotten'
  >(isOnboarding ? 'checking' : 'none');
  const [showForgottenConsent, setShowForgottenConsent] = useState(false);
  // On the forgotten step: whether a found key on this phone opens only with
  // the old PIN. null until the read settles; the consent waits for it.
  const [foundAccounts, setFoundAccounts] = useState<boolean | null>(null);
  const oldPinEpoch = useRef<number | null>(null);
  const restoreInFlight = useRef(false);
  const validationGeneration = useRef(0);
  useEffect(() => {
    if (covered) {
      validationGeneration.current += 1;
      // eslint-disable-next-line react-hooks/set-state-in-effect -- A lock must discard the parent password and return confirmation to password entry.
      setPassword('');
      setIsValidating(false);
      setBackupInfo(null);
      setShowConfirmationModal(false);
      setShowForgottenConsent(false);
      setShowPasswordModal(!!selectedFile && !restoreInFlight.current);
    }
  }, [covered, selectedFile]);
  // Bumped whenever the screen is left, a lock comes or the app leaves the
  // foreground, except for 'inactive' while the step's biometric check runs and
  // for any change while this screen's file picker is open (the OS prompt and
  // the picker cause those themselves; see the AppState listener). A PIN check
  // that started before the bump must not fill the vault when it ends.
  const oldPinGeneration = useRef(0);
  // True while the old-PIN step's biometric check runs (its OS prompt is up).
  const biometricPromptActive = useRef(false);
  // The file picker calls not yet settled. A count: the picker module refuses a
  // second call while one is open, and that must not read as the first closing.
  const openPickers = useRef(0);
  const oldPinStepRef = useRef<React.ComponentRef<typeof View>>(null);
  const sessionTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const endOldPinSession = useCallback(
    (backTo: 'needed' | null) => {
      // Every way out of the step (background, leaving, the forgotten link,
      // cancel, finishing, the timer) invalidates a PIN check that is still
      // running, so it cannot fill the vault or arm a session when it ends.
      oldPinGeneration.current += 1;
      if (sessionTimer.current) clearTimeout(sessionTimer.current);
      sessionTimer.current = null;
      // Only a verified session has anything to end. A background event on a
      // screen with no session (Settings, or before the PIN) only cancels a
      // pending old-PIN check; it leaves a backup validation running.
      if (oldPinEpoch.current === null) return;
      validationGeneration.current += 1;
      setIsValidating(false);
      oldPinEpoch.current = null;
      clearRestoreVault();
      if (backTo) {
        setSelectedFile(null);
        setBackupInfo(null);
        setPassword('');
        setShowPasswordModal(false);
        setShowConfirmationModal(false);
        setOldPin(backTo);
      }
    },
    [clearRestoreVault]
  );

  // A lock ends the verified old PIN as leaving the foreground does: it has
  // emptied the vault, so the epoch is dead, and a timer left armed would later
  // empty the vault of the session unlocked from the cover. After the cover
  // effect above, so no password step reopens for the file dropped here.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- A lock must end the old-PIN session and return its step.
    if (covered) endOldPinSession('needed');
  }, [covered, endOldPinSession]);

  useEffect(() => {
    if (!isOnboarding) return;
    let cancelled = false;
    AccountSecureStorage.hasPinStrict()
      .then((hasPin) => {
        if (!cancelled) setOldPin(hasPin ? 'needed' : 'none');
      })
      .catch(() => {
        // A credential that cannot be read is not shown as absent: the restore
        // itself reads strictly and stops.
        if (!cancelled) setOldPin('none');
      });
    return () => {
      cancelled = true;
    };
  }, [isOnboarding]);

  // Each entry to the forgotten step reads afresh; leaving drops the answer. A
  // read that fails or times out shows the warning.
  const inForgottenStep = oldPin === 'forgotten';
  useEffect(() => {
    if (!inForgottenStep) return;
    let cancelled = false;
    withStrictReadTimeout(
      AccountSecureStorage.hasPinWrappedQuarantinedKeyStrict()
    )
      .then((found) => {
        if (!cancelled) setFoundAccounts(found !== false);
      })
      .catch(() => {
        if (!cancelled) setFoundAccounts(true);
      });
    return () => {
      cancelled = true;
      setFoundAccounts(null);
    };
  }, [inForgottenStep]);

  // The vault is cleared when the user leaves, the app leaves the foreground,
  // or the session times out; the step returns. Two exceptions. The OS
  // biometric prompt moves iOS to 'inactive' while it is up, so 'inactive'
  // during the step's own biometric check does not end the session (that would
  // cancel the check the person is authenticating); 'background' does. And the
  // file picker is another activity on Android, which reports 'background' for
  // every pick, so no change ends the session while this screen's picker is
  // open. The session timer and the lock still do; on Android their timers stop
  // while the app is paused, so they act on return, when AuthContext also locks
  // an app that was in the background for more than its grace period.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') return;
      if (state === 'inactive' && biometricPromptActive.current) return;
      if (openPickers.current > 0) return;
      endOldPinSession('needed');
    });
    return () => {
      sub.remove();
      endOldPinSession(null);
    };
  }, [endOldPinSession]);

  const handleOldPinVerified = useCallback(
    (epoch: number) => {
      oldPinEpoch.current = epoch;
      setOldPin('verified');
      if (sessionTimer.current) clearTimeout(sessionTimer.current);
      sessionTimer.current = setTimeout(
        () => endOldPinSession('needed'),
        OLD_PIN_SESSION_MS
      );
    },
    [endOldPinSession]
  );

  const readLockedUntil = useCallback(
    async () => (await AccountSecureStorage.getPinThrottleState()).lockedUntil,
    []
  );

  // Set up progress callback
  useEffect(() => {
    BackupService.setProgressCallback((p) => {
      setProgress(p as RestoreProgress);
    });

    return () => {
      BackupService.clearProgressCallback();
    };
  }, []);

  const handleSelectFile = useCallback(async () => {
    const epoch = oldPinEpoch.current;
    openPickers.current += 1;
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: '*/*',
        copyToCacheDirectory: true,
      });

      // The old-PIN session the picker was opened in has ended: the PIN step is
      // back, and a file must not open its password step over it.
      if (oldPinEpoch.current !== epoch) return;

      if (result.canceled || !result.assets || result.assets.length === 0) {
        return;
      }

      const file = result.assets[0];

      // Validate file extension
      if (!file.name.endsWith('.voibackup')) {
        Alert.alert(
          'Invalid File',
          'Please select a valid Voi Wallet backup file (.voibackup)',
          [{ text: 'OK' }]
        );
        return;
      }

      setSelectedFile({
        uri: file.uri,
        name: file.name,
      });
      setError(undefined);
      setBackupInfo(null);

      // Show password modal to decrypt and validate
      setShowPasswordModal(true);
    } catch {
      Alert.alert('Error', 'Failed to select file. Please try again.', [
        { text: 'OK' },
      ]);
    } finally {
      openPickers.current -= 1;
    }
  }, []);

  const handlePasswordConfirm = useCallback(
    async (enteredPassword: string) => {
      if (!selectedFile) return;
      const generation = validationGeneration.current;

      setPassword(enteredPassword);
      setIsValidating(true);
      setError(undefined);

      try {
        // Validate the backup file
        const info = await BackupService.validateBackupFile(
          selectedFile.uri,
          enteredPassword
        );

        if (generation !== validationGeneration.current) return;
        setBackupInfo(info);
        setShowPasswordModal(false);
        // The forgotten-PIN step has its own consent screen (DOC-507 5.3).
        if (oldPin === 'forgotten') setShowForgottenConsent(true);
        else setShowConfirmationModal(true);
      } catch (err) {
        if (generation !== validationGeneration.current) return;
        if (isPostQuantumRefusal(err)) {
          // Not a password problem: the file is intact, this device can't
          // use its post-quantum accounts. Nothing was changed.
          setShowPasswordModal(false);
          setSelectedFile(null);
          setPassword('');
          Alert.alert(POST_QUANTUM_REFUSED_TITLE, err.message, [
            { text: 'OK' },
          ]);
        } else if (err instanceof BackupError) {
          if (err.code === 'INTEGRITY_CHECK_FAILED') {
            setError('Incorrect password or corrupted file');
          } else {
            setError(err.message);
          }
        } else {
          setError('Failed to validate backup file');
        }
      } finally {
        if (generation === validationGeneration.current) setIsValidating(false);
      }
    },
    [selectedFile, oldPin]
  );

  const handleConfirmRestore = useCallback(async () => {
    if (!selectedFile || !password) return;
    // A second tap before the first restore ends starts nothing.
    if (restoreInFlight.current) return;
    restoreInFlight.current = true;

    setShowConfirmationModal(false);
    setShowForgottenConsent(false);
    setShowProgressModal(true);

    try {
      const result = await BackupService.restoreBackup(
        selectedFile.uri,
        password,
        oldPin === 'forgotten'
          ? { removeOldPin: true }
          : oldPinEpoch.current !== null
            ? { oldPinSession: { epoch: oldPinEpoch.current } }
            : {}
      );
      setShowProgressModal(false);
      // The file is restored: drop it, so a later lock cover does not ask for
      // its password again. The report below uses only the result.
      setSelectedFile(null);
      setBackupInfo(null);

      // Reload theme to reflect restored settings
      await reloadTheme();
      // A fresh device also took the file's network, which the running store
      // read only at launch. It may be saved even when another setting was not;
      // if it was not saved, nothing changes. It never fails or holds up the
      // restore.
      if (result.freshDevice) {
        void useNetworkStore.getState().applySavedNetwork();
      }

      // Report what happened to each record. The words are product's and are
      // built (and tested) in restoreReport.
      const report = buildRestoreReport(result);

      Alert.alert(report.title, formatRestoreReport(report), [
        {
          text: 'OK',
          onPress: async () => {
            // Restore is add-only and never clears a PIN, so SecuritySetup is
            // right ONLY for a fresh device (no PIN, no accounts before it),
            // where the restored keys still have no PIN. Anything else keeps
            // the PIN it has: from Settings the session simply carries on, and
            // from onboarding the auth state is re-read and the person lands on
            // Home, under the lock cover if there is a PIN and they have not
            // just unlocked (DOC-507 3.6).
            if (result.freshDevice) {
              const toSecuritySetup = () =>
                navigation.dispatch(
                  CommonActions.reset({
                    index: 0,
                    routes: [
                      {
                        name: 'SecuritySetup',
                        params: { source: 'restore' },
                      },
                    ],
                  })
                );
              // The file's app mode is read only at launch. When it differs
              // from the mode running now, the app restarts in it; boot then
              // finds the pending-PIN marker the restore set and asks for the
              // PIN there.
              const storedMode = await readStoredAppMode();
              if (storedMode === useRemoteSignerStore.getState().appMode) {
                toSecuritySetup();
                return;
              }
              Alert.alert(
                'Restart Required',
                storedMode === 'signer'
                  ? RESTART_IN_SIGNER_MODE_TEXT
                  : RESTART_IN_WALLET_MODE_TEXT,
                [
                  {
                    text: 'Restart',
                    onPress: async () => {
                      if (__DEV__) {
                        Alert.alert(
                          'Development Mode',
                          'Please manually restart the app for changes to take effect.'
                        );
                        toSecuritySetup();
                        return;
                      }
                      try {
                        await Updates.reloadAsync();
                      } catch (error) {
                        console.warn(
                          '[RestoreWalletScreen] restart failed:',
                          errorKind(error)
                        );
                        toSecuritySetup();
                      }
                    },
                  },
                ]
              );
            } else if (isOnboarding) {
              // The old-PIN vault is cleared first: the normal unlock fills it
              // again (and runs the sweep that upgrades the restored keys). It
              // must not stay open while the store refreshes.
              endOldPinSession(null);
              // The accounts are committed; the store was hydrated empty at boot
              // and must see them before Home mounts (TASK-514).
              await useWalletStore.getState().refresh();
              // Home must not be drawn before the recheck has ruled.
              await recheckAuthState();
              // Stay put with no account (setup), a key-bearing account with no
              // PIN (the pending-PIN resume) or a read that fails (the recovery
              // screen). Accounts that hold no key need no PIN.
              if (!useWalletStore.getState().wallet?.accounts.length) return;
              try {
                const needsPin =
                  !(await AccountSecureStorage.hasPinStrict()) &&
                  (await MultiAccountWalletService.hasKeyBearingAccountStrict());
                if (needsPin) return;
              } catch {
                return;
              }
              navigation.dispatch(
                CommonActions.reset({
                  index: 0,
                  routes: [{ name: 'Main', params: { screen: 'Home' } }],
                })
              );
            } else {
              await useWalletStore.getState().refresh();
              // TASK-522: a wallet with no PIN (its accounts all keyless)
              // that now holds a key sets a PIN before going on. A failed PIN
              // read goes back: the restore left the pending-PIN marker, so
              // the next launch asks for the PIN.
              let pinSet = true;
              try {
                pinSet = await AccountSecureStorage.hasPin();
              } catch {
                Alert.alert('Error', ORPHAN_PIN_UNVERIFIABLE_MESSAGE);
              }
              // A restore can add no key (watch, Ledger or remote-signer
              // records only, or every record already here), and then no PIN
              // is needed. The same strict probe boot routing uses decides,
              // so this landing agrees with the next launch. A failed probe
              // counts as key-bearing: it fails toward PIN setup.
              let needsPin = false;
              if (!pinSet) {
                try {
                  needsPin =
                    await MultiAccountWalletService.hasKeyBearingAccountStrict();
                } catch {
                  needsPin = true;
                }
              }
              if (!needsPin) {
                navigation.goBack();
              } else {
                navigation.dispatch(
                  CommonActions.reset({
                    index: 0,
                    routes: [
                      {
                        name: 'SecuritySetup',
                        params: { source: 'restore' },
                      },
                    ],
                  })
                );
              }
            }
          },
        },
      ]);
    } catch (err) {
      setShowProgressModal(false);
      // The file card would show a count for a restore that did not happen.
      setBackupInfo(null);
      const message =
        err instanceof BackupError
          ? err.message
          : 'Failed to restore backup. Please try again.';
      const failedFile = selectedFile;
      // A file this device can't use would fail the same way again: drop it
      // rather than reopen its password step.
      const refused = isPostQuantumRefusal(err);
      if (refused) setSelectedFile(null);
      Alert.alert(
        refused ? POST_QUANTUM_REFUSED_TITLE : 'Restore Failed',
        message,
        [
          {
            text: 'OK',
            onPress: () => {
              // Back to the password step for the same file, unless the file was
              // dropped while the alert was up (the old-PIN session ended).
              if (refused || selectedFileRef.current !== failedFile) return;
              setError(undefined);
              setShowPasswordModal(true);
            },
          },
        ]
      );
      if (oldPin === 'forgotten') {
        // The step may have removed the PIN before it failed: show what is true.
        AccountSecureStorage.hasPinStrict()
          .then((hasPin) => setOldPin(hasPin ? 'forgotten' : 'none'))
          .catch(() => {});
      }
    } finally {
      restoreInFlight.current = false;
      setPassword('');
    }
  }, [
    selectedFile,
    password,
    navigation,
    reloadTheme,
    isOnboarding,
    recheckAuthState,
    endOldPinSession,
    oldPin,
  ]);

  const handleCancelPassword = useCallback(() => {
    setShowPasswordModal(false);
    setSelectedFile(null);
    setError(undefined);
    setPassword('');
  }, []);

  const handleForgotten = useCallback(() => {
    // The vault must not carry a verified PIN into the step (DOC-507 5.4).
    endOldPinSession(null);
    setOldPin('forgotten');
  }, [endOldPinSession]);

  const handleCancelConfirmation = useCallback(() => {
    setShowConfirmationModal(false);
    setShowForgottenConsent(false);
    setBackupInfo(null);
    setPassword('');
  }, []);

  return (
    <CoastSafeArea
      style={styles.container}
      edges={['top']}
      onTouchStart={reportUserActivity}
    >
      {/* Header */}
      <View style={[styles.header, fullWidthBar]}>
        <TouchableOpacity
          style={styles.backButton}
          onPress={() => {
            endOldPinSession(null);
            navigation.goBack();
          }}
          accessibilityRole="button"
          accessibilityLabel="Go back"
        >
          <Ionicons name="arrow-back" size={24} color={colors.primaryDark} />
        </TouchableOpacity>
        <Text style={styles.headerTitle}>Restore from Backup</Text>
        <View style={styles.placeholder} />
      </View>

      <KeyboardAwareScrollView
        style={styles.scrollView}
        // On Android the library reads paddingBottom from this object. Given the
        // array that the tabs return, it would replace the tab bar padding by 0.
        contentContainerStyle={StyleSheet.flatten(
          tabBar.content(styles.content)
        )}
        showsVerticalScrollIndicator
        keepVisibleRef={oldPinStepRef}
      >
        {/* Info Section */}
        <GlassCard variant="medium" style={styles.infoCard}>
          <View style={styles.infoIconContainer}>
            <Ionicons
              name="cloud-download"
              size={32}
              color={colors.primaryDark}
            />
          </View>
          <Text style={styles.infoTitle}>Restore Your Wallet</Text>
          <Text style={styles.infoText}>
            Select a Voi Wallet backup file (.voibackup) to add its accounts to
            this wallet. You will need the password you used when creating the
            backup.
          </Text>
        </GlassCard>

        {/* What restore does: it only adds */}
        <GlassBanner style={styles.restoreNotice}>
          <Ionicons
            name="information-circle"
            size={20}
            color={colors.primaryDark}
          />
          <Text style={styles.restoreNoticeText}>
            {RESTORE_ADDS_TEXT}
            {deviceAccountCount > 0 ? ` ${SETTINGS_STAY_TEXT}` : ''}
          </Text>
        </GlassBanner>

        {/* Selected File Info */}
        {selectedFile && backupInfo && (
          <GlassCard variant="medium" style={styles.fileCard}>
            <View style={styles.fileInfo}>
              <Ionicons name="document" size={24} color={colors.primaryDark} />
              <View style={styles.fileDetails}>
                <Text style={styles.fileName}>{selectedFile.name}</Text>
                <Text style={styles.fileAccounts}>
                  {postQuantumCount(backupInfo) > 0
                    ? `${backupInfo.accountCount} account(s), ${postQuantumCount(backupInfo)} post-quantum`
                    : `${backupInfo.accountCount} account(s)`}
                </Text>
              </View>
              <TouchableOpacity
                onPress={handleSelectFile}
                accessibilityRole="button"
                accessibilityLabel="Choose a different file"
                hitSlop={10}
              >
                <Ionicons
                  name="close-circle"
                  size={24}
                  color={colors.textMuted}
                />
              </TouchableOpacity>
            </View>
          </GlassCard>
        )}

        {/* Instructions */}
        <Text style={[styles.sectionTitle, labelStyle]}>How to Restore</Text>
        <GlassCard variant="medium" style={styles.stepsCard}>
          <View style={styles.step}>
            <View style={styles.stepNumber}>
              <Text style={styles.stepNumberText}>1</Text>
            </View>
            <Text style={styles.stepText}>
              Select your .voibackup file from your device or cloud storage
            </Text>
          </View>
          <View style={styles.step}>
            <View style={styles.stepNumber}>
              <Text style={styles.stepNumberText}>2</Text>
            </View>
            <Text style={styles.stepText}>
              Enter the password you used to create the backup
            </Text>
          </View>
          <View style={styles.step}>
            <View style={styles.stepNumber}>
              <Text style={styles.stepNumberText}>3</Text>
            </View>
            <Text style={styles.stepText}>
              Review and confirm the accounts to be restored
            </Text>
          </View>
          <View style={styles.step}>
            <View style={styles.stepNumber}>
              <Text style={styles.stepNumberText}>4</Text>
            </View>
            <Text style={styles.stepText}>
              Set up a PIN if this phone doesn&apos;t have one yet
            </Text>
          </View>
        </GlassCard>

        {oldPin === 'needed' && (
          <View ref={oldPinStepRef} collapsable={false}>
            <OldPinStep
              unlock={(secret) => {
                const generation = oldPinGeneration.current;
                return unlockForRestore(
                  secret,
                  () => oldPinGeneration.current === generation
                );
              }}
              readLockedUntil={readLockedUntil}
              onVerified={handleOldPinVerified}
              onForgotten={handleForgotten}
              canOfferBiometric={canOfferBiometricForRestore}
              unlockWithBiometric={async () => {
                // The same guard as the PIN: a check that outlives the step
                // (left, backgrounded, the forgotten link) fills nothing.
                const generation = oldPinGeneration.current;
                biometricPromptActive.current = true;
                try {
                  return await unlockForRestoreWithBiometrics(
                    () => oldPinGeneration.current === generation
                  );
                } finally {
                  biometricPromptActive.current = false;
                }
              }}
            />
          </View>
        )}

        {oldPin === 'forgotten' &&
          showForgottenConsent &&
          backupInfo &&
          foundAccounts !== null && (
            <ForgottenPinConsent
              info={backupInfo}
              foundAccounts={foundAccounts}
              onConfirm={handleConfirmRestore}
              onCancel={handleCancelConfirmation}
            />
          )}

        {oldPin === 'forgotten' && !showForgottenConsent && (
          <TouchableOpacity
            style={styles.pinLink}
            onPress={() => setOldPin('needed')}
            accessibilityRole="button"
          >
            <Text style={styles.stepText}>{ENTER_PIN_INSTEAD_TEXT}</Text>
          </TouchableOpacity>
        )}

        {/* Select File Button */}
        {(oldPin === 'none' ||
          oldPin === 'verified' ||
          (oldPin === 'forgotten' && !showForgottenConsent)) && (
          <GlassButton
            variant="primary"
            size="lg"
            icon="folder-open"
            label="Select Backup File"
            onPress={handleSelectFile}
          />
        )}
      </KeyboardAwareScrollView>

      {/* Password Modal */}
      <PasswordInputModal
        visible={showPasswordModal}
        mode="enter"
        title="Enter Backup Password"
        subtitle={
          isValidating && falconState === 'pending'
            ? FALCON_CHECK_SUBTITLE
            : PASSWORD_SUBTITLE
        }
        onCancel={handleCancelPassword}
        onConfirm={handlePasswordConfirm}
        isSubmitting={isValidating}
        error={error}
      />

      {/* Confirmation Modal */}
      <RestoreConfirmationModal
        visible={showConfirmationModal}
        backupInfo={backupInfo}
        deviceHasAccounts={deviceAccountCount > 0}
        onCancel={handleCancelConfirmation}
        onConfirm={handleConfirmRestore}
      />

      {/* Progress Modal */}
      <BackupProgressModal
        visible={showProgressModal}
        progress={progress}
        mode="restore"
      />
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
      backgroundColor: theme.glassLevels[1].fill,
      borderBottomWidth: 1,
      borderBottomColor: theme.colors.borderLight,
    },
    backButton: {
      minHeight: 44,
      minWidth: 44,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.glassLevels[2].fill,
      borderRadius: theme.borderRadius.pill,
    },
    headerTitle: {
      flexShrink: 1,
      textAlign: 'center',
      fontSize: 18,
      fontWeight: '600',
      color: theme.colors.text,
    },
    placeholder: { width: 44 },
    scrollView: {
      flex: 1,
    },
    content: {
      padding: theme.spacing.lg,
      paddingBottom: theme.spacing.xxl,
    },
    infoCard: {
      alignItems: 'center',
      marginBottom: theme.spacing.lg,
    },
    infoIconContainer: {
      width: 64,
      height: 64,
      borderRadius: theme.borderRadius.xl,
      backgroundColor: `${theme.colors.primary}15`,
      justifyContent: 'center',
      alignItems: 'center',
      marginBottom: theme.spacing.md,
    },
    infoTitle: {
      fontSize: 18,
      fontWeight: '600',
      color: theme.colors.text,
      marginBottom: theme.spacing.sm,
    },
    infoText: {
      fontSize: 14,
      color: theme.colors.textSecondary,
      textAlign: 'center',
      lineHeight: 20,
    },
    restoreNotice: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      marginBottom: theme.spacing.lg,
    },
    restoreNoticeText: {
      flex: 1,
      marginLeft: theme.spacing.sm,
      fontSize: 13,
      color: theme.colors.text,
      lineHeight: 18,
    },
    fileCard: {
      marginBottom: theme.spacing.lg,
    },
    fileInfo: {
      flexDirection: 'row',
      alignItems: 'center',
    },
    fileDetails: {
      flex: 1,
      marginLeft: theme.spacing.md,
    },
    fileName: {
      fontSize: 14,
      fontWeight: '500',
      color: theme.colors.text,
    },
    fileAccounts: {
      fontSize: 12,
      color: theme.colors.textMuted,
      marginTop: 2,
    },
    sectionTitle: {
      fontSize: 16,
      fontWeight: '600',
      color: theme.colors.text,
      marginBottom: theme.spacing.md,
    },
    stepsCard: {
      marginBottom: theme.spacing.xl,
    },
    step: {
      paddingBottom: theme.spacing.sm,
      flexDirection: 'row',
      alignItems: 'flex-start',
      marginBottom: theme.spacing.md,
    },
    stepNumber: {
      width: 24,
      height: 24,
      borderRadius: 12,
      backgroundColor: theme.colors.primary,
      justifyContent: 'center',
      alignItems: 'center',
      marginRight: theme.spacing.md,
    },
    stepNumberText: {
      fontSize: 12,
      fontWeight: '600',
      color: theme.colors.buttonText,
    },
    pinLink: { minHeight: 44, paddingVertical: theme.spacing.sm },
    stepText: {
      flex: 1,
      fontSize: 14,
      color: theme.colors.textSecondary,
      lineHeight: 20,
    },
  });
