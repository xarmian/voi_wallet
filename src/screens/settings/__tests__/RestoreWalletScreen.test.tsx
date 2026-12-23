// TASK-504: the restore screen's landings and report (DOC-507 3.6). The real
// screen and the real report text; BackupService is mocked at its boundary.
// SecuritySetup is right only for a fresh device; every other restore keeps the
// PIN it has and ends with the accounts-only line.

import React from 'react';
import {
  Alert,
  AppState,
  DeviceEventEmitter,
  Platform,
  StyleSheet,
  TextInput,
  View,
  type HostInstance,
  type MeasureInWindowOnSuccessCallback,
} from 'react-native';
import algosdk from 'algosdk';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import RestoreWalletScreen from '../RestoreWalletScreen';
import OldPinStep from '@/components/backup/OldPinStep';
import { TabBarInsets } from '@/components/navigation/TabBarInsets';
import { formScroll } from '@/__tests__/fixtures/mockKeyboardAwareScrollView';
import { lightTheme } from '@/constants/themes';
import * as DocumentPicker from 'expo-document-picker';
import { BackupError, BackupService } from '@/services/backup';
import {
  NOT_FRESH_LINE,
  RESTORE_ADDS_TEXT,
  SETTINGS_NOT_RESTORED_LINE,
  SETTINGS_STAY_TEXT,
} from '@/services/backup/restoreReport';
import { UserActivitySignal } from '@/services/secure/userActivity';
import { setCovered } from '@/utils/lockCover';

const mockRefresh = jest.fn();
const mockGoBack = jest.fn();
const mockDispatch = jest.fn();
const mockRecheck = jest.fn(async () => {});
let mockParams: { isOnboarding?: boolean } | undefined;
let mockAccountCount = 0;

jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ goBack: mockGoBack, dispatch: mockDispatch }),
  useRoute: () => ({ params: mockParams }),
  CommonActions: {
    reset: (state: object) => ({ type: 'RESET', ...state }),
  },
  // The Android backdrop reads screen focus from this context (none here).
  NavigationContext: require('react').createContext(undefined),
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({
    theme: require('@/constants/themes').lightTheme,
    reloadTheme: async () => {},
  }),
}));
let mockConfirmRestore: () => void = () => {};
const mockUnlockForRestore = jest.fn();
const mockClearRestoreVault = jest.fn();
const mockCanOfferBiometric = jest.fn(async () => false);
const mockUnlockWithBiometrics = jest.fn();
jest.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({
    recheckAuthState: mockRecheck,
    unlockForRestore: mockUnlockForRestore,
    canOfferBiometricForRestore: mockCanOfferBiometric,
    unlockForRestoreWithBiometrics: mockUnlockWithBiometrics,
    clearRestoreVault: mockClearRestoreVault,
  }),
}));
let mockHasPin = false;
let mockHasPinFails = false;
let mockLockedUntil: number | null = null;
// Whether a quarantined key is wrapped under the PIN, read on the forgotten step.
const mockFoundKeyRead = jest.fn(async () => false);
// The bounded read the Settings landing makes after a restore (TASK-522).
const mockHasPinAfterRestore = jest.fn(async () => true);
// The strict key-bearing probe the Settings landing makes when no PIN is set
// (TASK-522), the one boot routing uses.
const mockKeyBearing = jest.fn(async () => true);
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: {
    hasKeyBearingAccountStrict: () => mockKeyBearing(),
  },
}));
jest.mock('@/services/wallet/crossStoreReconcile', () => ({}));
jest.mock('@/services/secure/AccountSecureStorage', () => ({
  AccountSecureStorage: {
    hasPin: () => mockHasPinAfterRestore(),
    hasPinStrict: async () => {
      if (mockHasPinFails) throw new Error('keychain unavailable');
      return mockHasPin;
    },
    hasPinWrappedQuarantinedKeyStrict: () => mockFoundKeyRead(),
    getPinThrottleState: async () => ({
      lockedUntil: mockLockedUntil,
      attemptsRemaining: 5,
    }),
  },
}));
jest.mock('@/store/walletStore', () => ({
  useWalletStore: Object.assign(
    (selector: (state: { wallet: { accounts: unknown[] } }) => unknown) =>
      selector({
        wallet: { accounts: new Array(mockAccountCount).fill({}) },
      }),
    {
      getState: () => ({
        refresh: mockRefresh,
        wallet: { accounts: new Array(mockAccountCount).fill({}) },
      }),
    }
  ),
}));
// A fresh restore makes the running app follow the restored network and mode.
const mockApplySavedNetwork = jest.fn(async () => {});
jest.mock('@/store/networkStore', () => ({
  useNetworkStore: {
    getState: () => ({ applySavedNetwork: mockApplySavedNetwork }),
  },
}));
let mockRunningMode: 'wallet' | 'signer' = 'wallet';
const mockReadStoredAppMode = jest.fn(async () => 'wallet');
jest.mock('@/store/remoteSignerStore', () => ({
  useRemoteSignerStore: { getState: () => ({ appMode: mockRunningMode }) },
  readStoredAppMode: () => mockReadStoredAppMode(),
}));
const mockReloadAsync = jest.fn(async () => {});
jest.mock('expo-updates', () => ({ reloadAsync: () => mockReloadAsync() }));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('@/components/common/GlassCard', () => ({
  GlassCard: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/components/backup/BackupProgressModal', () => () => null);
// The real library component, except that it records scrollIntoView.
const mockScrollIntoView = jest.fn();
jest.mock('react-native-keyboard-aware-scroll-view', () => {
  const { KeyboardAwareScrollView: Actual } = jest.requireActual(
    'react-native-keyboard-aware-scroll-view'
  );
  class KeyboardAwareScrollView extends Actual {
    scrollIntoView = mockScrollIntoView;
  }
  return { KeyboardAwareScrollView };
});
jest.mock('@/components/backup/PasswordInputModal', () => {
  const { Button, Text, View } = require('react-native');
  return function Password({
    visible,
    onConfirm,
    subtitle,
  }: {
    visible: boolean;
    onConfirm: (value: string) => void;
    subtitle?: string;
  }) {
    return visible ? (
      <View>
        <Text testID="password-subtitle">{subtitle}</Text>
        <Button title="Confirm password" onPress={() => onConfirm('pw')} />
        {/* Starts the check without waiting for it, to observe it running. */}
        <Button
          title="Start password check"
          onPress={() => {
            onConfirm('pw');
          }}
        />
      </View>
    ) : null;
  };
});
// The shared Falcon self-test run, as the screen follows it while a file is
// checked. Idle unless a test says otherwise.
let mockFalconState = 'idle';
const mockFalconListeners = new Set<() => void>();
jest.mock('@/services/secure/falcon/falconReady', () => ({
  falconReadyState: () => mockFalconState,
  subscribeFalconReadyState: (listener: () => void) => {
    mockFalconListeners.add(listener);
    return () => mockFalconListeners.delete(listener);
  },
}));
jest.mock('@/components/backup/RestoreConfirmationModal', () => {
  const { Button } = require('react-native');
  return function Confirm({
    visible,
    onConfirm,
  }: {
    visible: boolean;
    onConfirm: () => void;
  }) {
    mockConfirmRestore = onConfirm;
    return visible ? (
      <Button title="Confirm restore" onPress={onConfirm} />
    ) : null;
  };
});
jest.mock('expo-document-picker', () => ({
  getDocumentAsync: jest.fn(async () => ({
    canceled: false,
    assets: [{ uri: 'file:///b.voibackup', name: 'b.voibackup' }],
  })),
}));
jest.mock('@/services/backup', () => ({
  BackupService: {
    validateBackupFile: jest.fn(),
    restoreBackup: jest.fn(),
    setProgressCallback: jest.fn(),
    clearProgressCallback: jest.fn(),
  },
  BackupError: class extends Error {},
}));

// A real address: formatAddress only shortens a valid one.
const ADDRESS = algosdk.generateAccount().addr.toString();

const record = (outcome: string, label = 'Acct') => ({
  id: label,
  address: ADDRESS,
  label,
  outcome,
});

function restoreResult(
  freshDevice: boolean,
  records = [record('added')],
  extra: object = {}
) {
  return {
    records,
    accountCount: records.length,
    ledgerAccountCount: 0,
    standardAccountCount: 0,
    watchAccountCount: 0,
    rekeyedAccountCount: 0,
    remoteSignerAccountCount: 0,
    duplicateAccountsDropped: 0,
    freshDevice,
    settingsRestored: freshDevice,
    friendsCount: 0,
    friendsNotRestored: 0,
    remoteSignerSettingsRestored: false,
    pairedSignersNotRestored: 0,
    ...extra,
  };
}

/** Walk the real screen through select, password and confirm; return the alert. */
async function restoreThroughScreen(result: object) {
  jest
    .mocked(BackupService.validateBackupFile)
    .mockResolvedValue({ accountCount: 1 } as never);
  jest.mocked(BackupService.restoreBackup).mockResolvedValue(result as never);
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const view = await render(<RestoreWalletScreen />);
  await fireEvent.press(await view.findByText('Select Backup File'));
  await fireEvent.press(await view.findByText('Confirm password'));
  await fireEvent.press(await view.findByText('Confirm restore'));
  await view.findByText('Select Backup File');
  expect(alert).toHaveBeenCalledTimes(1);
  const [title, message, buttons] = alert.mock.calls[0] as [
    string,
    string,
    { onPress: () => void }[],
  ];
  return { view, alert, title, message, pressOk: () => buttons[0].onPress() };
}

beforeEach(() => {
  mockRefresh.mockReset().mockResolvedValue(undefined);
  mockGoBack.mockClear();
  mockDispatch.mockClear();
  mockRecheck.mockClear();
  mockParams = undefined;
  mockAccountCount = 0;
  mockHasPin = false;
  mockHasPinFails = false;
  mockLockedUntil = null;
  mockUnlockForRestore.mockReset();
  mockClearRestoreVault.mockClear();
  mockCanOfferBiometric.mockReset().mockResolvedValue(false);
  mockUnlockWithBiometrics.mockReset();
  mockHasPinAfterRestore.mockReset().mockResolvedValue(true);
  mockKeyBearing.mockReset().mockResolvedValue(true);
  mockFoundKeyRead.mockReset().mockResolvedValue(false);
  mockFalconState = 'idle';
  mockFalconListeners.clear();
  mockApplySavedNetwork.mockReset().mockResolvedValue(undefined);
  mockRunningMode = 'wallet';
  mockReadStoredAppMode.mockReset().mockResolvedValue('wallet');
  mockReloadAsync.mockReset().mockResolvedValue(undefined);
  jest.restoreAllMocks();
});

describe('restore screen landings', () => {
  it('fresh: reports "Restore complete" without the accounts-only line, and lands on SecuritySetup', async () => {
    mockParams = { isOnboarding: true };
    const { title, message, pressOk } = await restoreThroughScreen(
      restoreResult(true)
    );
    expect(title).toBe('Restore complete');
    expect(message).not.toContain(NOT_FRESH_LINE);
    await pressOk();
    expect(mockRefresh).not.toHaveBeenCalled();
    expect(mockDispatch).toHaveBeenCalledTimes(1);
    expect(mockDispatch.mock.calls[0][0]).toMatchObject({
      type: 'RESET',
      routes: [{ name: 'SecuritySetup', params: { source: 'restore' } }],
    });
    expect(mockRecheck).not.toHaveBeenCalled();
    expect(mockGoBack).not.toHaveBeenCalled();
  });

  it('fresh, but some settings were not saved: says so, applies the saved network, and still lands on SecuritySetup', async () => {
    mockParams = { isOnboarding: true };
    const { title, message, pressOk } = await restoreThroughScreen(
      restoreResult(true, [record('added')], { settingsRestored: false })
    );
    expect(title).toBe('Restore complete');
    expect(message).toContain(SETTINGS_NOT_RESTORED_LINE);
    expect(message).not.toContain(NOT_FRESH_LINE);
    expect(mockApplySavedNetwork).toHaveBeenCalledTimes(1);
    await pressOk();
    expect(mockDispatch).toHaveBeenCalledTimes(1);
    expect(mockDispatch.mock.calls[0][0]).toMatchObject({
      type: 'RESET',
      routes: [{ name: 'SecuritySetup', params: { source: 'restore' } }],
    });
    expect(mockRecheck).not.toHaveBeenCalled();
    expect(mockGoBack).not.toHaveBeenCalled();
  });

  it('not fresh, from Settings: ends with the accounts-only line and never shows SecuritySetup', async () => {
    mockAccountCount = 2;
    const { message, pressOk } = await restoreThroughScreen(
      restoreResult(false)
    );
    expect(message.endsWith(NOT_FRESH_LINE)).toBe(true);
    await pressOk();
    expect(mockGoBack).toHaveBeenCalledTimes(1);
    expect(mockDispatch).not.toHaveBeenCalled();
    expect(mockRecheck).not.toHaveBeenCalled();
  });

  it('not fresh, from onboarding (a PIN stays): re-reads the auth state and never shows SecuritySetup', async () => {
    mockParams = { isOnboarding: true };
    const { message, pressOk } = await restoreThroughScreen(
      restoreResult(false)
    );
    expect(message.endsWith(NOT_FRESH_LINE)).toBe(true);
    await pressOk();
    expect(mockRecheck).toHaveBeenCalledTimes(1);
    expect(mockDispatch).not.toHaveBeenCalled();
    expect(mockGoBack).not.toHaveBeenCalled();
  });

  it('a mixed result lists each record that was not simply added', async () => {
    mockAccountCount = 1;
    const { title, message } = await restoreThroughScreen(
      restoreResult(false, [
        record('added', 'One'),
        record('rejected-slot-occupied', 'Two'),
      ])
    );
    expect(title).toBe('Restore finished');
    expect(message).toContain('Added 1 of 2 accounts. Check the list below.');
    expect(message).toContain(
      `Two (${ADDRESS.slice(0, 6)}...${ADDRESS.slice(-4)}): Not added. A stored key is already in its place on this device.`
    );
    expect(message).not.toContain('One (');
  });
});

describe('restore screen words', () => {
  it('presents the restore explanation on level-2 glass without an error stripe', async () => {
    const view = await render(<RestoreWalletScreen />);
    const notice = view.getByText(RESTORE_ADDS_TEXT).parent!;
    const style = StyleSheet.flatten(notice.props.style);
    expect(style).not.toHaveProperty('borderLeftWidth');
    expect(style.backgroundColor).not.toBe(lightTheme.colors.errorLight);
    expect(
      notice.queryAll(
        (node) =>
          StyleSheet.flatten(node.props.style)?.backgroundColor ===
          lightTheme.glassLevels[2].fill
      )
    ).toHaveLength(1);
  });

  it('says restore only adds, and adds the settings line only on a wallet with accounts', async () => {
    mockAccountCount = 0;
    const empty = await render(<RestoreWalletScreen />);
    expect(empty.getByText(RESTORE_ADDS_TEXT)).toBeTruthy();
    expect(empty.queryByText(/replace ALL/i)).toBeNull();
    await empty.unmount();

    mockAccountCount = 3;
    const full = await render(<RestoreWalletScreen />);
    expect(
      full.getByText(`${RESTORE_ADDS_TEXT} ${SETTINGS_STAY_TEXT}`)
    ).toBeTruthy();
    expect(full.queryByText(/replace ALL/i)).toBeNull();
  });
});

// DOC-507 section 3: the old-PIN step.
describe('restore screen: the old-PIN step (onboarding, the device still has a PIN)', () => {
  const NORMAL =
    'This phone still has a PIN from before. Enter it to restore your backup.';

  async function openOnboardingWithPin() {
    mockParams = { isOnboarding: true };
    mockHasPin = true;
    return render(<RestoreWalletScreen />);
  }

  it('shows product copy and keeps the file chooser away until the PIN is verified', async () => {
    const view = await openOnboardingWithPin();
    expect(await view.findByText(NORMAL)).toBeTruthy();
    expect(view.queryByText('Select Backup File')).toBeNull();
    expect(mockUnlockForRestore).not.toHaveBeenCalled();
  });

  it('a wrong PIN keeps the chooser away and fills nothing', async () => {
    mockUnlockForRestore.mockResolvedValue({ status: 'invalid' });
    const view = await openOnboardingWithPin();
    await view.findByText(NORMAL);
    await fireEvent.changeText(view.getByLabelText('Old PIN'), '000000');
    await fireEvent.press(view.getByText('Continue'));
    expect(await view.findByText('Incorrect PIN. Try again.')).toBeTruthy();
    expect(view.queryByText('Select Backup File')).toBeNull();
  });

  it('a second tap on Confirm while the restore runs starts no second restore', async () => {
    mockUnlockForRestore.mockResolvedValue({ status: 'verified', epoch: 42 });
    jest
      .mocked(BackupService.validateBackupFile)
      .mockResolvedValue({ accountCount: 1 } as never);
    let finish: (value: unknown) => void = () => {};
    jest.mocked(BackupService.restoreBackup).mockClear();
    jest.mocked(BackupService.restoreBackup).mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }) as never
    );
    jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const view = await openOnboardingWithPin();
    await view.findByText(NORMAL);
    await fireEvent.changeText(view.getByLabelText('Old PIN'), '123456');
    await fireEvent.press(view.getByText('Continue'));
    await fireEvent.press(await view.findByText('Select Backup File'));
    await fireEvent.press(await view.findByText('Confirm password'));
    await view.findByText('Confirm restore');
    // Two taps in the same tick, inside one act (a press that awaits a pending
    // restore must not overlap another act).
    const onPress = mockConfirmRestore;
    await act(async () => {
      onPress();
      onPress();
    });
    expect(BackupService.restoreBackup).toHaveBeenCalledTimes(1);
    await act(async () => {
      finish(restoreResult(false));
    });
    expect(BackupService.restoreBackup).toHaveBeenCalledTimes(1);
    await view.unmount();
  });

  it('a verified PIN opens the chooser, the restore carries the epoch, and finishing clears the vault and re-reads auth (never SecuritySetup)', async () => {
    mockUnlockForRestore.mockResolvedValue({ status: 'verified', epoch: 42 });
    jest
      .mocked(BackupService.validateBackupFile)
      .mockResolvedValue({ accountCount: 1 } as never);
    jest
      .mocked(BackupService.restoreBackup)
      .mockResolvedValue(restoreResult(false) as never);
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const view = await openOnboardingWithPin();
    await view.findByText(NORMAL);
    await fireEvent.changeText(view.getByLabelText('Old PIN'), '123456');
    await fireEvent.press(view.getByText('Continue'));
    await fireEvent.press(await view.findByText('Select Backup File'));
    await fireEvent.press(await view.findByText('Confirm password'));
    await fireEvent.press(await view.findByText('Confirm restore'));
    await view.findByText('Select Backup File');

    expect(BackupService.restoreBackup).toHaveBeenCalledWith(
      'file:///b.voibackup',
      'pw',
      { oldPinSession: { epoch: 42 } }
    );
    const buttons = alert.mock.calls[0][2] as { onPress: () => void }[];
    await buttons[0].onPress();
    expect(mockClearRestoreVault).toHaveBeenCalledTimes(1);
    expect(mockRecheck).toHaveBeenCalledTimes(1);
    expect(mockDispatch).not.toHaveBeenCalled();
  });

  it('locked: the stored end time shows as time left, no PIN field is offered, and nothing is verified', async () => {
    mockLockedUntil = Date.now() + 2 * 60 * 60 * 1000 + 5 * 60 * 1000 - 1000;
    const view = await openOnboardingWithPin();
    expect(
      await view.findByText(
        'Too many wrong tries, so PIN entry is paused. Try again in 2 hr 5 min. Nothing on this phone has changed.'
      )
    ).toBeTruthy();
    expect(view.queryByLabelText('Old PIN')).toBeNull();
    expect(view.queryByText('Select Backup File')).toBeNull();
    expect(view.queryByText(/Reset/i)).toBeNull();
    expect(mockUnlockForRestore).not.toHaveBeenCalled();
  });

  it('from Settings the step never appears and the PIN is not even asked about', async () => {
    mockParams = undefined;
    mockHasPin = true;
    mockAccountCount = 2;
    const view = await render(<RestoreWalletScreen />);
    expect(await view.findByText('Select Backup File')).toBeTruthy();
    expect(view.queryByText(NORMAL)).toBeNull();
  });

  describe('the vault does not outlive the session', () => {
    let handler: (state: string) => void;
    beforeEach(() => {
      jest
        .spyOn(AppState, 'addEventListener')
        .mockImplementation((_type, fn) => {
          handler = fn as (state: string) => void;
          return { remove: jest.fn() } as never;
        });
    });

    async function verified() {
      mockUnlockForRestore.mockResolvedValue({ status: 'verified', epoch: 1 });
      const view = await openOnboardingWithPin();
      await view.findByText(NORMAL);
      await fireEvent.changeText(view.getByLabelText('Old PIN'), '123456');
      await fireEvent.press(view.getByText('Continue'));
      await view.findByText('Select Backup File');
      return view;
    }

    it('going to the background clears the vault and brings the step back', async () => {
      const view = await verified();
      handler('background');
      expect(mockClearRestoreVault).toHaveBeenCalledTimes(1);
      expect(await view.findByText(NORMAL)).toBeTruthy();
      expect(view.queryByText('Select Backup File')).toBeNull();
    });

    it('going inactive clears the vault and brings the step back', async () => {
      const view = await verified();
      handler('inactive');
      expect(mockClearRestoreVault).toHaveBeenCalledTimes(1);
      expect(await view.findByText(NORMAL)).toBeTruthy();
      expect(view.queryByText('Select Backup File')).toBeNull();
    });

    it('leaving the screen clears the vault', async () => {
      const view = await verified();
      await view.unmount();
      expect(mockClearRestoreVault).toHaveBeenCalledTimes(1);
    });

    describe('a PIN check still running when the screen is left', () => {
      async function pending() {
        let isCurrent: () => boolean = () => false;
        mockUnlockForRestore.mockImplementation(
          (_secret: string, current: () => boolean) => {
            isCurrent = current;
            return new Promise(() => {});
          }
        );
        const view = await openOnboardingWithPin();
        await view.findByText(NORMAL);
        await fireEvent.changeText(view.getByLabelText('Old PIN'), '123456');
        // The press handler awaits the check, which never settles here.
        void fireEvent.press(view.getByText('Continue'));
        await waitFor(() => expect(mockUnlockForRestore).toHaveBeenCalled());
        return { view, current: () => isCurrent() };
      }

      it('is still current while the screen stays in the foreground', async () => {
        const { current } = await pending();
        expect(current()).toBe(true);
      });

      it('is no longer current after the app goes to the background', async () => {
        const { current } = await pending();
        handler('background');
        expect(current()).toBe(false);
      });

      it('is no longer current after the app goes inactive', async () => {
        const { current } = await pending();
        handler('inactive');
        expect(current()).toBe(false);
      });

      it('is no longer current after the user taps "I don\'t remember it"', async () => {
        const { view, current } = await pending();
        await fireEvent.press(view.getByText("I don't remember it"));
        expect(current()).toBe(false);
      });

      it('is no longer current after the screen is left', async () => {
        const { view, current } = await pending();
        await view.unmount();
        expect(current()).toBe(false);
      });
    });

    it('finishing a restore in a verified session clears the vault BEFORE the store refresh, and the refresh finishes before the auth recheck', async () => {
      const view = await verified();
      jest
        .mocked(BackupService.validateBackupFile)
        .mockResolvedValue({ accountCount: 1 } as never);
      jest
        .mocked(BackupService.restoreBackup)
        .mockResolvedValue(restoreResult(false) as never);
      const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
      let resolveRefresh!: () => void;
      mockRefresh.mockReturnValue(
        new Promise<void>((done) => {
          resolveRefresh = done;
        })
      );
      await fireEvent.press(await view.findByText('Select Backup File'));
      await fireEvent.press(await view.findByText('Confirm password'));
      await fireEvent.press(await view.findByText('Confirm restore'));
      await waitFor(() => expect(alert).toHaveBeenCalledTimes(1));
      mockClearRestoreVault.mockClear();
      const buttons = alert.mock.calls[0][2] as { onPress: () => void }[];
      let completion: unknown;
      await act(async () => {
        completion = buttons[0].onPress();
      });

      // The unlocked old-PIN vault is already empty while the store refreshes.
      expect(mockClearRestoreVault).toHaveBeenCalledTimes(1);
      expect(mockRefresh).toHaveBeenCalledTimes(1);
      expect(mockRecheck).not.toHaveBeenCalled();
      await act(async () => {
        resolveRefresh();
        await completion;
      });
      expect(mockRecheck).toHaveBeenCalledTimes(1);
    });

    it('a session that ends while Restore Failed is up drops the file, so OK opens no password step', async () => {
      const view = await verified();
      jest
        .mocked(BackupService.validateBackupFile)
        .mockResolvedValue({ accountCount: 1 } as never);
      jest
        .mocked(BackupService.restoreBackup)
        .mockRejectedValue(
          new BackupError(
            'Unlock the wallet to restore accounts',
            'AUTHENTICATION_REQUIRED'
          )
        );
      const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
      await fireEvent.press(await view.findByText('Select Backup File'));
      await fireEvent.press(await view.findByText('Confirm password'));
      await fireEvent.press(await view.findByText('Confirm restore'));
      await waitFor(() => expect(alert).toHaveBeenCalledTimes(1));
      expect(alert.mock.calls[0][0]).toBe('Restore Failed');
      // The app leaves the foreground while the alert is up: the session ends
      // and the chosen file goes with it.
      await act(async () => handler('background'));
      expect(await view.findByText(NORMAL)).toBeTruthy();
      const buttons = alert.mock.calls[0][2] as { onPress?: () => void }[];
      await act(async () => buttons[0].onPress?.());
      expect(view.queryByText('Confirm password')).toBeNull();
      expect(view.queryByText('Confirm restore')).toBeNull();
    });

    it('a background event before any PIN is verified clears nothing and changes nothing', async () => {
      const view = await openOnboardingWithPin();
      await view.findByText(NORMAL);
      handler('background');
      expect(mockClearRestoreVault).not.toHaveBeenCalled();
      expect(view.getByText(NORMAL)).toBeTruthy();
    });

    it('the session times out: the vault is cleared and the step returns', async () => {
      jest.useFakeTimers();
      try {
        const view = await verified();
        await act(async () => {
          jest.advanceTimersByTime(5 * 60 * 1000 + 1);
        });
        expect(mockClearRestoreVault).toHaveBeenCalledTimes(1);
        expect(view.queryByText('Select Backup File')).toBeNull();
      } finally {
        jest.useRealTimers();
      }
    });

    /** Choose a file, confirm its password and the restore. */
    async function confirmRestore(view: Awaited<ReturnType<typeof verified>>) {
      jest
        .mocked(BackupService.validateBackupFile)
        .mockResolvedValue({ accountCount: 1 } as never);
      await fireEvent.press(await view.findByText('Select Backup File'));
      await fireEvent.press(await view.findByText('Confirm password'));
      await fireEvent.press(await view.findByText('Confirm restore'));
    }

    describe('a file picker still open', () => {
      const PICKED = {
        canceled: false,
        assets: [{ uri: 'file:///b.voibackup', name: 'b.voibackup' }],
      };
      const cover = (up: boolean) => act(async () => setCovered(up));
      beforeEach(() => {
        jest.spyOn(Alert, 'alert').mockImplementation(() => {});
        jest.mocked(BackupService.restoreBackup).mockClear();
      });
      afterEach(() => cover(false));

      /** Tap the chooser and leave its picker open. */
      async function openPicker(view: Awaited<ReturnType<typeof render>>) {
        let settle!: { pick: () => void; cancel: () => void; fail: () => void };
        jest.mocked(DocumentPicker.getDocumentAsync).mockImplementationOnce(
          () =>
            new Promise((resolve, reject) => {
              settle = {
                pick: () => resolve(PICKED as never),
                cancel: () => resolve({ canceled: true, assets: null }),
                fail: () => reject(new Error('picker failed')),
              };
            })
        );
        // 'click', not press: press waits for the handler, which stays pending
        // for as long as the picker is open.
        await fireEvent(await view.findByText('Select Backup File'), 'click');
        return {
          pick: () => act(async () => settle.pick()),
          cancel: () => act(async () => settle.cancel()),
          fail: () => act(async () => settle.fail()),
        };
      }

      async function expectDropped(view: Awaited<ReturnType<typeof verified>>) {
        expect(view.queryByText('Confirm password')).toBeNull();
        expect(view.queryByText('Confirm restore')).toBeNull();
        expect(view.queryByText(/b\.voibackup/)).toBeNull();
        await act(async () => mockConfirmRestore());
        expect(BackupService.restoreBackup).not.toHaveBeenCalled();
      }

      it('a lock while it is open: the file picked after it is dropped', async () => {
        const view = await verified();
        const picker = await openPicker(view);
        await cover(true);
        await picker.pick();
        await cover(false);
        expect(view.getByText(NORMAL)).toBeTruthy();
        await expectDropped(view);
      });

      it('the session timing out while it is open: the file picked after it is dropped', async () => {
        jest.useFakeTimers();
        try {
          const view = await verified();
          const picker = await openPicker(view);
          await act(async () => {
            jest.advanceTimersByTime(5 * 60 * 1000 + 1);
          });
          expect(mockClearRestoreVault).toHaveBeenCalledTimes(1);
          await picker.pick();
          expect(view.getByText(NORMAL)).toBeTruthy();
          await expectDropped(view);
        } finally {
          jest.useRealTimers();
        }
      });

      it('a file picked in an ended session is not taken into the next one', async () => {
        const view = await verified();
        const picker = await openPicker(view);
        await cover(true);
        await cover(false);
        mockUnlockForRestore.mockResolvedValue({
          status: 'verified',
          epoch: 9,
        });
        await fireEvent.changeText(view.getByLabelText('Old PIN'), '123456');
        await fireEvent.press(view.getByText('Continue'));
        await picker.pick();
        expect(view.getByText('Select Backup File')).toBeTruthy();
        await expectDropped(view);
      });

      it.each(['background', 'inactive'])(
        'going %s and back under it keeps the session, and the restore carries its epoch',
        async (state) => {
          const view = await verified();
          jest
            .mocked(BackupService.validateBackupFile)
            .mockResolvedValue({ accountCount: 1 } as never);
          jest
            .mocked(BackupService.restoreBackup)
            .mockResolvedValue(restoreResult(false) as never);
          const picker = await openPicker(view);
          await act(async () => handler(state));
          expect(mockClearRestoreVault).not.toHaveBeenCalled();
          await picker.pick();
          await act(async () => handler('active'));
          await fireEvent.press(view.getByText('Confirm password'));
          await fireEvent.press(await view.findByText('Confirm restore'));
          expect(BackupService.restoreBackup).toHaveBeenCalledTimes(1);
          expect(BackupService.restoreBackup).toHaveBeenCalledWith(
            'file:///b.voibackup',
            'pw',
            { oldPinSession: { epoch: 1 } }
          );
        }
      );

      it.each(['pick', 'cancel', 'fail'] as const)(
        'once it has closed (%s), going to the background ends the session as before',
        async (how) => {
          const view = await verified();
          const picker = await openPicker(view);
          await act(async () => handler('background'));
          await picker[how]();
          await act(async () => handler('active'));
          expect(mockClearRestoreVault).not.toHaveBeenCalled();
          await act(async () => handler('background'));
          expect(mockClearRestoreVault).toHaveBeenCalledTimes(1);
          expect(view.getByText(NORMAL)).toBeTruthy();
          await expectDropped(view);
        }
      );

      it('a second tap refused while it is open does not count as its closing', async () => {
        const view = await verified();
        const picker = await openPicker(view);
        const second = await openPicker(view);
        await second.fail();
        await act(async () => handler('background'));
        expect(mockClearRestoreVault).not.toHaveBeenCalled();
        await picker.pick();
        expect(view.getByText('Confirm password')).toBeTruthy();
      });

      it('from Settings, a lock while it is open still opens the password step for the file', async () => {
        mockHasPin = true;
        mockAccountCount = 2;
        const view = await render(<RestoreWalletScreen />);
        const picker = await openPicker(view);
        await cover(true);
        await picker.pick();
        await cover(false);
        expect(view.getByText('Confirm password')).toBeTruthy();
      });
    });

    // The real cover store, as RootLockBoundary drives it.
    describe('the lock cover', () => {
      const cover = (up: boolean) => act(async () => setCovered(up));
      afterEach(() => cover(false));

      it('ends the verified session: the step is back after the unlock', async () => {
        const view = await verified();
        await cover(true);
        expect(mockClearRestoreVault).toHaveBeenCalledTimes(1);
        await cover(false);
        expect(view.getByText(NORMAL)).toBeTruthy();
        expect(view.queryByText('Select Backup File')).toBeNull();
        expect(view.queryByText('Confirm password')).toBeNull();
        expect(mockClearRestoreVault).toHaveBeenCalledTimes(1);
      });

      it('the old timer does not clear the vault of the session unlocked after it', async () => {
        jest.useFakeTimers();
        try {
          await verified();
          await cover(true);
          const byCover = mockClearRestoreVault.mock.calls.length;
          await cover(false);
          await act(async () => {
            jest.advanceTimersByTime(5 * 60 * 1000 + 1);
          });
          expect(mockClearRestoreVault).toHaveBeenCalledTimes(byCover);
        } finally {
          jest.useRealTimers();
        }
      });

      it('a later background does not clear the vault of the session unlocked after it', async () => {
        await verified();
        await cover(true);
        const byCover = mockClearRestoreVault.mock.calls.length;
        await cover(false);
        await act(async () => handler('background'));
        expect(mockClearRestoreVault).toHaveBeenCalledTimes(byCover);
      });

      it('a PIN check still running when it comes up is no longer current', async () => {
        let isCurrent: () => boolean = () => false;
        mockUnlockForRestore.mockImplementation(
          (_secret: string, current: () => boolean) => {
            isCurrent = current;
            return new Promise(() => {});
          }
        );
        const view = await openOnboardingWithPin();
        await view.findByText(NORMAL);
        await fireEvent.changeText(view.getByLabelText('Old PIN'), '123456');
        // The press handler awaits the check, which never settles here.
        void fireEvent.press(view.getByText('Continue'));
        await waitFor(() => expect(mockUnlockForRestore).toHaveBeenCalled());
        expect(isCurrent()).toBe(true);
        await cover(true);
        expect(isCurrent()).toBe(false);
        // No session was verified, so there is no vault to clear.
        expect(mockClearRestoreVault).not.toHaveBeenCalled();
      });

      it('a restore running when it comes up, which then fails, opens no password step on OK', async () => {
        const view = await verified();
        let fail!: (error: Error) => void;
        jest.mocked(BackupService.restoreBackup).mockImplementation(
          () =>
            new Promise((_resolve, reject) => {
              fail = reject;
            })
        );
        const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
        jest
          .mocked(BackupService.validateBackupFile)
          .mockResolvedValue({ accountCount: 1 } as never);
        await fireEvent.press(await view.findByText('Select Backup File'));
        await fireEvent.press(await view.findByText('Confirm password'));
        await view.findByText('Confirm restore');
        // Not returned: act would wait for the restore, which is still running.
        await act(async () => {
          mockConfirmRestore();
        });
        await cover(true);
        await act(async () =>
          fail(
            new BackupError(
              'Unlock the wallet to restore accounts',
              'AUTHENTICATION_REQUIRED'
            )
          )
        );
        await cover(false);
        expect(alert).toHaveBeenCalledTimes(1);
        expect(alert.mock.calls[0][0]).toBe('Restore Failed');
        const buttons = alert.mock.calls[0][2] as { onPress: () => void }[];
        await act(async () => buttons[0].onPress());
        expect(view.queryByText('Confirm password')).toBeNull();
        expect(view.getByText(NORMAL)).toBeTruthy();
      });

      it('after a second PIN entry the restore carries the new epoch', async () => {
        const view = await verified();
        await cover(true);
        await cover(false);
        mockUnlockForRestore.mockResolvedValue({
          status: 'verified',
          epoch: 9,
        });
        await fireEvent.changeText(view.getByLabelText('Old PIN'), '123456');
        await fireEvent.press(view.getByText('Continue'));
        jest.mocked(BackupService.restoreBackup).mockClear();
        jest
          .mocked(BackupService.restoreBackup)
          .mockResolvedValue(restoreResult(false) as never);
        jest.spyOn(Alert, 'alert').mockImplementation(() => {});
        await confirmRestore(view);
        expect(BackupService.restoreBackup).toHaveBeenCalledTimes(1);
        expect(BackupService.restoreBackup).toHaveBeenCalledWith(
          'file:///b.voibackup',
          'pw',
          { oldPinSession: { epoch: 9 } }
        );
      });

      it('while the report is up: OK leaves the new session alone and still lands on Home', async () => {
        const { ok } = await finished();
        await cover(true);
        expect(mockClearRestoreVault).toHaveBeenCalledTimes(1);
        await cover(false);
        await act(async () => ok());
        expect(mockClearRestoreVault).toHaveBeenCalledTimes(1);
        expect(mockRecheck).toHaveBeenCalledTimes(1);
        expect(mockDispatch).toHaveBeenCalledTimes(1);
        expect(mockDispatch).toHaveBeenCalledWith(HOME_RESET);
      });
    });

    const HOME_RESET = {
      type: 'RESET',
      index: 0,
      routes: [{ name: 'Main', params: { screen: 'Home' } }],
    };

    /** A finished restore that left one account; its report is up. */
    async function finished() {
      const view = await verified();
      jest
        .mocked(BackupService.restoreBackup)
        .mockResolvedValue(restoreResult(false) as never);
      const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
      await confirmRestore(view);
      await waitFor(() => expect(alert).toHaveBeenCalledTimes(1));
      mockAccountCount = 1;
      const buttons = alert.mock.calls[0][2] as { onPress: () => void }[];
      return { view, ok: () => buttons[0].onPress() };
    }

    describe('OK on the report of a finished restore', () => {
      it('lands on Home, only after the auth recheck has ruled', async () => {
        const { ok } = await finished();
        let ruled!: () => void;
        mockRecheck.mockReturnValueOnce(
          new Promise<void>((resolve) => {
            ruled = resolve;
          })
        );
        let completion: unknown;
        await act(async () => {
          completion = ok();
        });
        expect(mockRecheck).toHaveBeenCalledTimes(1);
        expect(mockDispatch).not.toHaveBeenCalled();
        await act(async () => {
          ruled();
          await completion;
        });
        expect(mockDispatch).toHaveBeenCalledTimes(1);
        expect(mockDispatch).toHaveBeenCalledWith(HOME_RESET);
        expect(mockGoBack).not.toHaveBeenCalled();
      });

      it('lands on Home with no PIN when no account holds a key', async () => {
        const { ok } = await finished();
        mockHasPin = false;
        mockKeyBearing.mockResolvedValue(false);
        await act(async () => ok());
        expect(mockRecheck).toHaveBeenCalledTimes(1);
        expect(mockDispatch).toHaveBeenCalledTimes(1);
        expect(mockDispatch).toHaveBeenCalledWith(HOME_RESET);
      });

      it.each([
        ['no account', () => (mockAccountCount = 0)],
        [
          'no PIN and an account that holds a key',
          () => {
            mockHasPin = false;
            mockKeyBearing.mockResolvedValue(true);
          },
        ],
        [
          'no PIN and a key-bearing read that fails',
          () => {
            mockHasPin = false;
            mockKeyBearing.mockRejectedValue(new Error('storage unavailable'));
          },
        ],
        ['a PIN read that fails', () => (mockHasPinFails = true)],
      ])('goes nowhere with %s', async (_case, arrange) => {
        const { ok } = await finished();
        mockKeyBearing.mockResolvedValue(false);
        arrange();
        await act(async () => ok());
        expect(mockRecheck).toHaveBeenCalledTimes(1);
        expect(mockDispatch).not.toHaveBeenCalled();
        expect(mockGoBack).not.toHaveBeenCalled();
      });
    });
  });
});

it('a touch on the screen counts as activity', async () => {
  const onActivity = jest.fn();
  UserActivitySignal.resetForTests();
  const unregister = UserActivitySignal.setListener(onActivity);
  try {
    const view = await render(<RestoreWalletScreen />);
    await fireEvent(view.getByText(RESTORE_ADDS_TEXT), 'touchStart');
    expect(onActivity).toHaveBeenCalledTimes(1);
  } finally {
    unregister();
  }
});

// TASK-509: the biometric unlock on the old-PIN step, on the screen.
describe('restore screen: biometric unlock on the old-PIN step (TASK-509)', () => {
  const NORMAL =
    'This phone still has a PIN from before. Enter it to restore your backup.';
  let handler: (state: string) => void;
  beforeEach(() => {
    jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, fn) => {
      handler = fn as (state: string) => void;
      return { remove: jest.fn() } as never;
    });
  });

  async function openOnboardingWithPin() {
    mockParams = { isOnboarding: true };
    mockHasPin = true;
    const view = await render(<RestoreWalletScreen />);
    await view.findByText(NORMAL);
    return view;
  }

  it('no button when the device cannot offer it, and nothing is read', async () => {
    const view = await openOnboardingWithPin();
    await act(async () => {});
    expect(mockCanOfferBiometric).toHaveBeenCalled();
    expect(view.queryByText('Use Biometric')).toBeNull();
    expect(mockUnlockWithBiometrics).not.toHaveBeenCalled();
  });

  it('a verified biometric unlock opens the chooser and the restore carries its epoch', async () => {
    mockCanOfferBiometric.mockResolvedValue(true);
    mockUnlockWithBiometrics.mockResolvedValue({
      status: 'verified',
      epoch: 77,
    });
    jest
      .mocked(BackupService.validateBackupFile)
      .mockResolvedValue({ accountCount: 1 } as never);
    jest
      .mocked(BackupService.restoreBackup)
      .mockResolvedValue(restoreResult(false) as never);
    jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const view = await openOnboardingWithPin();
    await fireEvent.press(await view.findByText('Use Biometric'));
    expect(mockUnlockForRestore).not.toHaveBeenCalled();
    await fireEvent.press(await view.findByText('Select Backup File'));
    await fireEvent.press(await view.findByText('Confirm password'));
    await fireEvent.press(await view.findByText('Confirm restore'));
    await view.findByText('Select Backup File');
    expect(BackupService.restoreBackup).toHaveBeenCalledWith(
      'file:///b.voibackup',
      'pw',
      { oldPinSession: { epoch: 77 } }
    );
  });

  describe('a biometric check still running', () => {
    async function pending() {
      let isCurrent: () => boolean = () => false;
      mockCanOfferBiometric.mockResolvedValue(true);
      mockUnlockWithBiometrics.mockImplementation((current: () => boolean) => {
        isCurrent = current;
        return new Promise(() => {});
      });
      const view = await openOnboardingWithPin();
      void fireEvent.press(await view.findByText('Use Biometric'));
      await waitFor(() => expect(mockUnlockWithBiometrics).toHaveBeenCalled());
      return { view, current: () => isCurrent() };
    }

    it('is current while the screen stays in the foreground', async () => {
      const { current } = await pending();
      expect(current()).toBe(true);
    });

    it('is no longer current after the app goes to the background', async () => {
      const { current } = await pending();
      handler('background');
      expect(current()).toBe(false);
    });

    it('is no longer current after the user taps "I don\'t remember it", which still works', async () => {
      const { view, current } = await pending();
      await fireEvent.press(view.getByText("I don't remember it"));
      expect(current()).toBe(false);
      expect(view.queryByLabelText('Old PIN')).toBeNull();
    });
  });

  // The OS biometric sheet moves iOS to 'inactive' while it is up, and back to
  // 'active' when it closes.
  describe('the OS prompt', () => {
    async function prompting() {
      let isCurrent: () => boolean = () => false;
      let finish: () => void = () => {};
      mockCanOfferBiometric.mockResolvedValue(true);
      mockUnlockWithBiometrics.mockImplementation((current: () => boolean) => {
        isCurrent = current;
        // As unlockForRestore: a check that is no longer current fills nothing.
        return new Promise((resolve) => {
          finish = () =>
            resolve(
              current()
                ? { status: 'verified', epoch: 5 }
                : { status: 'cancelled' }
            );
        });
      });
      const view = await openOnboardingWithPin();
      void fireEvent.press(await view.findByText('Use Biometric'));
      await waitFor(() => expect(mockUnlockWithBiometrics).toHaveBeenCalled());
      return { view, current: () => isCurrent(), finish: () => finish() };
    }

    it('going inactive and back while the prompt is up keeps the check current, and a verified result opens the chooser', async () => {
      const { view, current, finish } = await prompting();
      handler('inactive');
      handler('active');
      expect(current()).toBe(true);
      await act(async () => {
        finish();
      });
      expect(await view.findByText('Select Backup File')).toBeTruthy();
      expect(view.queryByText(NORMAL)).toBeNull();
      expect(mockClearRestoreVault).not.toHaveBeenCalled();
    });

    it('going to the background while the prompt is up ends the check', async () => {
      const { view, current, finish } = await prompting();
      handler('inactive');
      handler('background');
      expect(current()).toBe(false);
      await act(async () => {
        finish();
      });
      expect(view.getByText(NORMAL)).toBeTruthy();
      expect(view.queryByText('Select Backup File')).toBeNull();
    });

    it('once the prompt has closed, going inactive ends the verified session as before', async () => {
      const { view, finish } = await prompting();
      await act(async () => {
        finish();
      });
      await view.findByText('Select Backup File');
      handler('inactive');
      expect(mockClearRestoreVault).toHaveBeenCalledTimes(1);
      expect(await view.findByText(NORMAL)).toBeTruthy();
      expect(view.queryByText('Select Backup File')).toBeNull();
    });
  });
});

// DOC-507 section 5: the forgotten-PIN step on the screen.
describe('restore screen: the forgotten-PIN step', () => {
  const NORMAL =
    'This phone still has a PIN from before. Enter it to restore your backup.';
  const plan = { total: 2, addable: 2, addableWithKey: 1, notAdded: [] };

  async function chooseForgotten(extraInfo: object = {}) {
    mockParams = { isOnboarding: true };
    mockHasPin = true;
    jest.mocked(BackupService.validateBackupFile).mockResolvedValue({
      accountCount: 2,
      restorePlan: plan,
      ...extraInfo,
    } as never);
    const view = await render(<RestoreWalletScreen />);
    await view.findByText(NORMAL);
    await fireEvent.press(view.getByText("I don't remember it"));
    return view;
  }

  async function toConsent(view: Awaited<ReturnType<typeof chooseForgotten>>) {
    await fireEvent.press(await view.findByText('Select Backup File'));
    await fireEvent.press(await view.findByText('Confirm password'));
    return view.findByText('Remove old PIN and restore');
  }

  it('the link leads to the file chooser, with the PIN field gone and nothing written', async () => {
    const view = await chooseForgotten();
    expect(await view.findByText('Select Backup File')).toBeTruthy();
    expect(view.queryByLabelText('Old PIN')).toBeNull();
    expect(BackupService.restoreBackup).not.toHaveBeenCalled();
    expect(mockUnlockForRestore).not.toHaveBeenCalled();
  });

  it('consent appears only after the file is verified; Cancel leaves the device untouched', async () => {
    const view = await chooseForgotten();
    await toConsent(view);
    expect(
      view.getByText(/^Restore without your PIN\? 2 accounts/)
    ).toBeTruthy();
    expect(BackupService.validateBackupFile).toHaveBeenCalledTimes(1);
    await fireEvent.press(view.getByText('Cancel'));
    expect(BackupService.restoreBackup).not.toHaveBeenCalled();
    expect(view.queryByText('Remove old PIN and restore')).toBeNull();
  });

  it('confirming runs the step with removeOldPin, and a fresh result lands on SecuritySetup', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    jest
      .mocked(BackupService.restoreBackup)
      .mockResolvedValue(restoreResult(true) as never);
    const view = await chooseForgotten();
    await fireEvent.press(await toConsent(view));
    await view.findByText('Select Backup File');

    expect(BackupService.restoreBackup).toHaveBeenCalledWith(
      'file:///b.voibackup',
      'pw',
      { removeOldPin: true }
    );
    const buttons = alert.mock.calls[0][2] as { onPress: () => void }[];
    await buttons[0].onPress();
    expect(mockDispatch.mock.calls[0][0]).toMatchObject({
      routes: [{ name: 'SecuritySetup' }],
    });
  });

  it('a file with no key shows the explanation and no way to remove the PIN', async () => {
    const view = await chooseForgotten({
      restorePlan: { total: 2, addable: 2, addableWithKey: 0, notAdded: [] },
    });
    await fireEvent.press(await view.findByText('Select Backup File'));
    await fireEvent.press(await view.findByText('Confirm password'));
    expect(await view.findByText(/doesn't hold any account keys/)).toBeTruthy();
    expect(view.queryByText('Remove old PIN and restore')).toBeNull();
    expect(BackupService.restoreBackup).not.toHaveBeenCalled();
  });

  describe('found accounts on this phone', () => {
    const FOUND = /Accounts found on this phone from an earlier install/;

    it('the consent adds the found-accounts sentence when a found key needs the old PIN', async () => {
      mockFoundKeyRead.mockResolvedValue(true);
      const view = await chooseForgotten();
      await toConsent(view);
      expect(view.getByText(FOUND)).toBeTruthy();
      expect(mockFoundKeyRead).toHaveBeenCalledTimes(1);
    });

    it('the consent has no found-accounts sentence when none does', async () => {
      const view = await chooseForgotten();
      await toConsent(view);
      expect(
        view.getByText(/^Restore without your PIN\? 2 accounts/)
      ).toBeTruthy();
      expect(view.queryByText(FOUND)).toBeNull();
      expect(mockFoundKeyRead).toHaveBeenCalledTimes(1);
    });

    it('the consent adds the sentence when the read fails', async () => {
      mockFoundKeyRead.mockRejectedValue(new Error('keychain unavailable'));
      const view = await chooseForgotten();
      await toConsent(view);
      expect(view.getByText(FOUND)).toBeTruthy();
    });

    it('the consent waits for the read', async () => {
      let answer: (value: boolean) => void = () => {};
      mockFoundKeyRead.mockImplementation(
        () => new Promise<boolean>((resolve) => (answer = resolve))
      );
      const view = await chooseForgotten();
      await fireEvent.press(await view.findByText('Select Backup File'));
      await fireEvent.press(await view.findByText('Confirm password'));
      await waitFor(() =>
        expect(BackupService.validateBackupFile).toHaveBeenCalledTimes(1)
      );
      expect(view.queryByText('Remove old PIN and restore')).toBeNull();
      await act(async () => {
        answer(true);
      });
      expect(await view.findByText('Remove old PIN and restore')).toBeTruthy();
      expect(view.getByText(FOUND)).toBeTruthy();
    });

    it('leaving the step drops the answer, and coming back reads again', async () => {
      mockFoundKeyRead.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
      const view = await chooseForgotten();
      await waitFor(() => expect(mockFoundKeyRead).toHaveBeenCalledTimes(1));
      await fireEvent.press(await view.findByText('Enter my PIN instead'));
      await fireEvent.press(await view.findByText("I don't remember it"));
      await waitFor(() => expect(mockFoundKeyRead).toHaveBeenCalledTimes(2));
      await toConsent(view);
      expect(view.queryByText(FOUND)).toBeNull();
    });
  });

  it('"Enter my PIN instead" returns to PIN entry', async () => {
    const view = await chooseForgotten();
    await fireEvent.press(await view.findByText('Enter my PIN instead'));
    expect(await view.findByText(NORMAL)).toBeTruthy();
  });

  it('a restore that fails after the PIN went shows the truth: no PIN, so the plain chooser', async () => {
    jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    jest
      .mocked(BackupService.restoreBackup)
      .mockRejectedValue(new Error('boom'));
    const view = await chooseForgotten();
    const remove = await toConsent(view);
    // The step removed the PIN before it failed: the next read finds none.
    mockHasPin = false;
    await fireEvent.press(remove);
    await view.findByText('Select Backup File');
    await waitFor(() =>
      expect(view.queryByText('Enter my PIN instead')).toBeNull()
    );
  });
});

describe('TASK-514: restore refresh landings', () => {
  it.each([true, false])(
    'awaits refresh before leaving (onboarding: %s)',
    async (isOnboarding) => {
      mockParams = { isOnboarding };
      let resolve!: () => void;
      const pending = new Promise<void>((done) => {
        resolve = done;
      });
      mockRefresh.mockReturnValue(pending);
      const { pressOk } = await restoreThroughScreen(restoreResult(false));
      let completion: unknown;
      await act(async () => {
        completion = pressOk();
      });
      expect(mockRefresh).toHaveBeenCalledTimes(1);
      expect(mockRecheck).not.toHaveBeenCalled();
      expect(mockGoBack).not.toHaveBeenCalled();
      // No old-PIN session in this scenario, so there is no vault to clear; the
      // ordering against a real session is the test in the old-PIN block below.
      expect(mockClearRestoreVault).not.toHaveBeenCalled();
      await act(async () => {
        resolve();
        await completion;
      });
      expect(isOnboarding ? mockRecheck : mockGoBack).toHaveBeenCalledTimes(1);
    }
  );
});

describe('TASK-522: a Settings restore onto a wallet with no PIN', () => {
  it('no PIN and a key-bearing account now: refreshes, then resets to SecuritySetup(restore)', async () => {
    mockAccountCount = 2;
    mockHasPinAfterRestore.mockResolvedValue(false);
    const { pressOk } = await restoreThroughScreen(restoreResult(false));
    await act(async () => {
      await pressOk();
    });
    expect(mockRefresh).toHaveBeenCalledTimes(1);
    expect(mockHasPinAfterRestore).toHaveBeenCalledTimes(1);
    expect(mockKeyBearing).toHaveBeenCalledTimes(1);
    expect(mockDispatch).toHaveBeenCalledTimes(1);
    expect(mockDispatch.mock.calls[0][0]).toMatchObject({
      type: 'RESET',
      index: 0,
      routes: [{ name: 'SecuritySetup', params: { source: 'restore' } }],
    });
    expect(mockGoBack).not.toHaveBeenCalled();
    expect(mockRecheck).not.toHaveBeenCalled();
  });

  it('no PIN and still no key-bearing account (a watch-only restore): goes back', async () => {
    mockAccountCount = 2;
    mockHasPinAfterRestore.mockResolvedValue(false);
    mockKeyBearing.mockResolvedValue(false);
    const { pressOk, alert } = await restoreThroughScreen(restoreResult(false));
    await act(async () => {
      await pressOk();
    });
    expect(mockRefresh).toHaveBeenCalledTimes(1);
    expect(mockKeyBearing).toHaveBeenCalledTimes(1);
    expect(mockGoBack).toHaveBeenCalledTimes(1);
    expect(mockDispatch).not.toHaveBeenCalled();
    expect(alert).toHaveBeenCalledTimes(1);
  });

  it('no PIN and a failed key-bearing read: resets to SecuritySetup (fails toward a PIN)', async () => {
    mockAccountCount = 2;
    mockHasPinAfterRestore.mockResolvedValue(false);
    mockKeyBearing.mockRejectedValue(new Error('storage unavailable'));
    const { pressOk } = await restoreThroughScreen(restoreResult(false));
    await act(async () => {
      await pressOk();
    });
    expect(mockDispatch).toHaveBeenCalledTimes(1);
    expect(mockDispatch.mock.calls[0][0]).toMatchObject({
      type: 'RESET',
      index: 0,
      routes: [{ name: 'SecuritySetup', params: { source: 'restore' } }],
    });
    expect(mockGoBack).not.toHaveBeenCalled();
  });

  it('with a PIN: goes back as before', async () => {
    mockAccountCount = 2;
    const { pressOk } = await restoreThroughScreen(restoreResult(false));
    await act(async () => {
      await pressOk();
    });
    expect(mockHasPinAfterRestore).toHaveBeenCalledTimes(1);
    expect(mockKeyBearing).not.toHaveBeenCalled();
    expect(mockGoBack).toHaveBeenCalledTimes(1);
    expect(mockDispatch).not.toHaveBeenCalled();
  });

  it('a failed PIN read alerts, then goes back (the next launch asks for the PIN)', async () => {
    mockAccountCount = 2;
    mockHasPinAfterRestore.mockRejectedValue(new Error('keychain unavailable'));
    const { pressOk, alert } = await restoreThroughScreen(restoreResult(false));
    await act(async () => {
      await pressOk();
    });
    expect(alert).toHaveBeenCalledTimes(2);
    expect(alert.mock.calls[1][1]).toBe(
      "We couldn't verify your wallet's security state. Please restart the app."
    );
    expect(mockGoBack).toHaveBeenCalledTimes(1);
    expect(mockDispatch).not.toHaveBeenCalled();
  });

  it('onboarding never asks: the auth re-read owns that landing', async () => {
    mockParams = { isOnboarding: true };
    mockHasPinAfterRestore.mockResolvedValue(false);
    const { pressOk } = await restoreThroughScreen(restoreResult(false));
    await act(async () => {
      await pressOk();
    });
    expect(mockHasPinAfterRestore).not.toHaveBeenCalled();
    expect(mockRecheck).toHaveBeenCalledTimes(1);
  });
});

describe('a failed restore goes back to the password step for the same file', () => {
  async function failOnce() {
    jest
      .mocked(BackupService.validateBackupFile)
      .mockResolvedValue({ accountCount: 1 } as never);
    jest
      .mocked(BackupService.restoreBackup)
      .mockRejectedValueOnce(
        new BackupError(
          'Unlock the wallet to restore accounts',
          'AUTHENTICATION_REQUIRED'
        )
      )
      .mockResolvedValue(restoreResult(false) as never);
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    mockAccountCount = 2;
    const view = await render(<RestoreWalletScreen />);
    await fireEvent.press(await view.findByText('Select Backup File'));
    await fireEvent.press(await view.findByText('Confirm password'));
    expect(view.getByText(/account\(s\)/)).toBeTruthy();
    await fireEvent.press(await view.findByText('Confirm restore'));
    await waitFor(() => expect(alert).toHaveBeenCalledTimes(1));
    return { view, alert };
  }

  it('Restore Failed keeps its message, and OK reopens the password step; a second try restores the same file', async () => {
    const { view, alert } = await failOnce();
    expect(alert).toHaveBeenCalledWith(
      'Restore Failed',
      'Unlock the wallet to restore accounts',
      [expect.objectContaining({ text: 'OK' })]
    );
    expect(view.queryByText('Confirm password')).toBeNull();
    const buttons = alert.mock.calls[0][2] as { onPress?: () => void }[];
    await act(async () => buttons[0].onPress?.());
    await fireEvent.press(await view.findByText('Confirm password'));
    await fireEvent.press(await view.findByText('Confirm restore'));
    await waitFor(() => expect(alert).toHaveBeenCalledTimes(2));
    expect(BackupService.restoreBackup).toHaveBeenCalledTimes(2);
    expect(jest.mocked(BackupService.restoreBackup).mock.calls[1]).toEqual([
      'file:///b.voibackup',
      'pw',
      {},
    ]);
  });

  it('the stale file card is gone after the failure', async () => {
    const { view } = await failOnce();
    expect(view.queryByText(/account\(s\)/)).toBeNull();
  });
});

describe('post-quantum accounts in a backup file', () => {
  const R3_MESSAGE =
    "This backup is intact and nothing on this device was changed. It contains post-quantum accounts this device can't use: Quantum. Restore it on a device with post-quantum support.";
  // The mocked BackupError keeps the message only; the code is set on it.
  const unavailable = () =>
    Object.assign(new BackupError(R3_MESSAGE, 'POST_QUANTUM_UNAVAILABLE'), {
      code: 'POST_QUANTUM_UNAVAILABLE',
    });

  it('a file this device can\'t use is refused at the preview with "Can\'t restore on this device" and the message unchanged', async () => {
    jest
      .mocked(BackupService.validateBackupFile)
      .mockRejectedValue(unavailable());
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const view = await render(<RestoreWalletScreen />);
    await fireEvent.press(await view.findByText('Select Backup File'));
    await fireEvent.press(await view.findByText('Confirm password'));

    await waitFor(() =>
      expect(alert).toHaveBeenCalledWith(
        "Can't restore on this device",
        R3_MESSAGE,
        [expect.objectContaining({ text: 'OK' })]
      )
    );
    expect(view.queryByText('Confirm password')).toBeNull();
    expect(BackupService.restoreBackup).not.toHaveBeenCalled();
  });

  it('a refusal during the restore itself has the same title and message, never "Restore Failed"', async () => {
    jest
      .mocked(BackupService.validateBackupFile)
      .mockResolvedValue({ accountCount: 1 } as never);
    jest.mocked(BackupService.restoreBackup).mockRejectedValue(unavailable());
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const view = await render(<RestoreWalletScreen />);
    await fireEvent.press(await view.findByText('Select Backup File'));
    await fireEvent.press(await view.findByText('Confirm password'));
    await fireEvent.press(await view.findByText('Confirm restore'));

    await waitFor(() => expect(alert).toHaveBeenCalledTimes(1));
    expect(alert.mock.calls[0][0]).toBe("Can't restore on this device");
    expect(alert.mock.calls[0][1]).toBe(R3_MESSAGE);
  });

  it('shows progress while the file check waits for the self-test', async () => {
    let finish!: (value: unknown) => void;
    jest
      .mocked(BackupService.validateBackupFile)
      .mockReturnValue(new Promise((resolve) => (finish = resolve)) as never);
    const view = await render(<RestoreWalletScreen />);
    await fireEvent.press(await view.findByText('Select Backup File'));
    expect(view.getByTestId('password-subtitle')).not.toHaveTextContent(
      /post-quantum/
    );
    await fireEvent.press(await view.findByText('Start password check'));
    expect(view.getByTestId('password-subtitle')).not.toHaveTextContent(
      /post-quantum/
    );

    mockFalconState = 'pending';
    await act(async () => mockFalconListeners.forEach((l) => l()));
    expect(view.getByTestId('password-subtitle')).toHaveTextContent(
      'Checking that this device can use post-quantum accounts…'
    );

    mockFalconState = 'ready';
    await act(async () => mockFalconListeners.forEach((l) => l()));
    await act(async () => finish({ accountCount: 1 }));
    expect(view.queryByTestId('password-subtitle')).toBeNull();
  });

  it('the file card counts the post-quantum accounts it adds with their keys', async () => {
    jest.mocked(BackupService.validateBackupFile).mockResolvedValue({
      accountCount: 3,
      accountTypes: {
        standard: 1,
        watch: 0,
        rekeyed: 0,
        ledger: 0,
        remoteSigner: 0,
        postQuantum: 2,
      },
    } as never);
    const view = await render(<RestoreWalletScreen />);
    await fireEvent.press(await view.findByText('Select Backup File'));
    await fireEvent.press(await view.findByText('Confirm password'));
    expect(await view.findByText('3 account(s), 2 post-quantum')).toBeTruthy();
  });

  it('the report after a restore names the post-quantum accounts restored', async () => {
    const { message } = await restoreThroughScreen(
      restoreResult(false, [record('added')], { postQuantumAccountCount: 1 })
    );
    expect(message).toContain('1 post-quantum account(s) restored.');
  });
});

describe('a fresh restore applies the restored network and app mode', () => {
  const SIGNER_RESTART =
    'This backup is from a device in Signer Mode. The app restarts now in Signer Mode; then set your PIN.';
  const WALLET_RESTART =
    'This backup is from a device in Wallet Mode. The app restarts now in Wallet Mode; then set your PIN.';
  const DEV_RESTART =
    'Please manually restart the app for changes to take effect.';
  const SECURITY_SETUP_RESET = {
    type: 'RESET',
    index: 0,
    routes: [{ name: 'SecuritySetup', params: { source: 'restore' } }],
  };

  const devGlobal = globalThis as unknown as { __DEV__: boolean };
  const wasDev = devGlobal.__DEV__;
  afterEach(() => {
    devGlobal.__DEV__ = wasDev;
  });

  /** A fresh restore, OK pressed; returns the Restart Required alert, if any. */
  async function freshRestoreAndOk() {
    mockParams = { isOnboarding: true };
    const { pressOk, alert } = await restoreThroughScreen(restoreResult(true));
    await act(async () => {
      await pressOk();
    });
    const restart = alert.mock.calls.find(
      ([title]) => title === 'Restart Required'
    ) as
      [string, string, { text: string; onPress: () => unknown }[]] | undefined;
    return { alert, restart };
  }

  it('applies the saved network once, at the restore', async () => {
    mockParams = { isOnboarding: true };
    await restoreThroughScreen(restoreResult(true));
    expect(mockApplySavedNetwork).toHaveBeenCalledTimes(1);
  });

  it('a restore onto a wallet that had accounts applies nothing and checks no mode', async () => {
    mockAccountCount = 2;
    mockReadStoredAppMode.mockResolvedValue('signer');
    const { pressOk, alert } = await restoreThroughScreen(restoreResult(false));
    await act(async () => {
      await pressOk();
    });
    expect(mockApplySavedNetwork).not.toHaveBeenCalled();
    expect(mockReadStoredAppMode).not.toHaveBeenCalled();
    expect(mockReloadAsync).not.toHaveBeenCalled();
    expect(alert).toHaveBeenCalledTimes(1);
    expect(mockGoBack).toHaveBeenCalledTimes(1);
  });

  it('the same mode as the running app lands on SecuritySetup as before', async () => {
    mockRunningMode = 'signer';
    mockReadStoredAppMode.mockResolvedValue('signer');
    const { restart } = await freshRestoreAndOk();
    expect(mockReadStoredAppMode).toHaveBeenCalledTimes(1);
    expect(restart).toBeUndefined();
    expect(mockReloadAsync).not.toHaveBeenCalled();
    expect(mockDispatch).toHaveBeenCalledTimes(1);
    expect(mockDispatch.mock.calls[0][0]).toMatchObject(SECURITY_SETUP_RESET);
  });

  it('a Signer Mode backup restarts the app in Signer Mode instead of going on', async () => {
    devGlobal.__DEV__ = false;
    mockReadStoredAppMode.mockResolvedValue('signer');
    const { restart } = await freshRestoreAndOk();
    expect(restart).toBeDefined();
    const [, message, buttons] = restart!;
    expect(message).toBe(SIGNER_RESTART);
    expect(buttons.map((b) => b.text)).toEqual(['Restart']);
    // Nothing moves until Restart is pressed.
    expect(mockDispatch).not.toHaveBeenCalled();
    expect(mockReloadAsync).not.toHaveBeenCalled();

    await act(async () => {
      await buttons[0].onPress();
    });
    expect(mockReloadAsync).toHaveBeenCalledTimes(1);
    expect(mockDispatch).not.toHaveBeenCalled();
  });

  it('a Wallet Mode backup on an app running in Signer Mode restarts in Wallet Mode', async () => {
    devGlobal.__DEV__ = false;
    mockRunningMode = 'signer';
    mockReadStoredAppMode.mockResolvedValue('wallet');
    const { restart } = await freshRestoreAndOk();
    expect(restart![1]).toBe(WALLET_RESTART);
    await act(async () => {
      await restart![2][0].onPress();
    });
    expect(mockReloadAsync).toHaveBeenCalledTimes(1);
    expect(mockDispatch).not.toHaveBeenCalled();
  });

  it('a failed reload falls back to SecuritySetup', async () => {
    devGlobal.__DEV__ = false;
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    mockReadStoredAppMode.mockResolvedValue('signer');
    mockReloadAsync.mockRejectedValue(new Error('reload failed'));
    const { restart } = await freshRestoreAndOk();
    await act(async () => {
      await restart![2][0].onPress();
    });
    expect(mockReloadAsync).toHaveBeenCalledTimes(1);
    expect(mockDispatch).toHaveBeenCalledTimes(1);
    expect(mockDispatch.mock.calls[0][0]).toMatchObject(SECURITY_SETUP_RESET);
  });

  it('in development, asks for a manual restart and lands on SecuritySetup', async () => {
    devGlobal.__DEV__ = true;
    mockReadStoredAppMode.mockResolvedValue('signer');
    const { restart, alert } = await freshRestoreAndOk();
    await act(async () => {
      await restart![2][0].onPress();
    });
    expect(mockReloadAsync).not.toHaveBeenCalled();
    expect(alert).toHaveBeenLastCalledWith('Development Mode', DEV_RESTART);
    expect(mockDispatch).toHaveBeenCalledTimes(1);
    expect(mockDispatch.mock.calls[0][0]).toMatchObject(SECURITY_SETUP_RESET);
  });
});

it('selects a file from Restore from Backup before requesting a password', async () => {
  const view = await render(<RestoreWalletScreen />);
  expect(view.getByText('Restore from Backup')).toBeTruthy();
  expect(view.queryByText('Confirm password')).toBeNull();
  await fireEvent.press(await view.findByText('Select Backup File'));
  expect(await view.findByText('Confirm password')).toBeTruthy();
  expect(BackupService.restoreBackup).not.toHaveBeenCalled();
});

describe('restore screen scrolling', () => {
  // The keyboard state outlives a test, and an open keyboard hides the tab bar.
  afterEach(() =>
    act(async () => {
      DeviceEventEmitter.emit('keyboardDidHide', {});
    })
  );

  const parent = { x: 0, y: 100, width: 400, height: 700 };
  const field = { x: 10, y: 500, width: 300, height: 40 };

  it('keeps the whole old-PIN step above the keyboard with its field', async () => {
    mockParams = { isOnboarding: true };
    mockHasPin = true;
    const view = await render(<RestoreWalletScreen />);
    const input = await view.findByLabelText('Old PIN');
    // The focused field ends at 540 and every other view at 620.
    const focused = {
      measureInWindow: (answer: MeasureInWindowOnSuccessCallback) =>
        answer(10, 500, 300, 40),
    } as HostInstance;
    jest
      .spyOn(TextInput.State, 'currentlyFocusedInput')
      .mockReturnValue(focused);
    const measure = jest
      .spyOn(View.prototype, 'measureInWindow')
      .mockImplementationOnce((answer) =>
        (answer as MeasureInWindowOnSuccessCallback)(10, 560, 300, 60)
      );
    await fireEvent(input, 'focus');
    await act(async () => {
      DeviceEventEmitter.emit('keyboardDidShow', {
        endCoordinates: { screenY: 480, height: 320 },
      });
    });
    expect(measure).toHaveBeenCalledTimes(1);
    expect(measure.mock.contexts[0]).toMatchObject({
      props: { collapsable: false, children: { type: OldPinStep } },
    });
    expect(mockScrollIntoView).toHaveBeenCalledTimes(1);
    const [target, { getScrollPosition }] = mockScrollIntoView.mock.calls[0];
    expect(target).toBe(focused);
    // 100 for the field and 80 for the rest of the step.
    expect(getScrollPosition(parent, field, { x: 0, y: 0 }).y).toBe(180);
    expect(formScroll(input).props).toMatchObject({
      keyboardShouldPersistTaps: 'handled',
      showsVerticalScrollIndicator: true,
    });
  });

  it.each([
    // The content's own 48, and the 110 of the tab bar.
    ['in the tabs', true, 158],
    ['in onboarding', false, 48],
  ])(
    'keeps the bottom padding on Android %s',
    async (_name, inTabs, padding) => {
      jest.replaceProperty(Platform, 'OS', 'android');
      mockParams = inTabs ? undefined : { isOnboarding: true };
      const screen = <RestoreWalletScreen />;
      const view = await render(
        inTabs ? <TabBarInsets bottom={34}>{screen}</TabBarInsets> : screen
      );
      const { contentContainerStyle } = formScroll(
        view.getByText('How to Restore')
      ).props;
      expect(StyleSheet.flatten(contentContainerStyle)).toMatchObject({
        padding: 24,
        paddingBottom: padding,
      });
    }
  );
});
