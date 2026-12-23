// Render the real parent screen; mock native selection and the child modals.
import React from 'react';
import { Alert, AppState, type AppStateStatus } from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';
import RestoreWalletScreen from '../RestoreWalletScreen';
import { BackupService } from '@/services/backup';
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
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({
    theme: require('@/constants/themes').lightTheme,
    reloadTheme: async () => {},
  }),
}));

let mockIsSubmitting = false;
let mockBackupInfo: unknown;
let mockConfirmRestore: () => Promise<void> = async () => {};
const mockUnlockForRestore = jest.fn();
const mockClearRestoreVault = jest.fn();
jest.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({
    recheckAuthState: mockRecheck,
    unlockForRestore: mockUnlockForRestore,
    clearRestoreVault: mockClearRestoreVault,
  }),
}));
let mockHasPin = false;
let mockLockedUntil: number | null = null;
// orphanPin (for its message) imports the wallet services; nothing here runs them.
jest.mock('@/services/wallet', () => ({}));
jest.mock('@/services/wallet/crossStoreReconcile', () => ({}));
jest.mock('@/services/secure/AccountSecureStorage', () => ({
  AccountSecureStorage: {
    hasPinStrict: async () => mockHasPin,
    getPinThrottleState: async () => ({
      lockedUntil: mockLockedUntil,
      attemptsRemaining: 5,
    }),
  },
}));
jest.mock('@/store/walletStore', () => ({
  useWalletStore: (
    selector: (state: { wallet: { accounts: unknown[] } }) => unknown
  ) =>
    selector({
      wallet: { accounts: new Array(mockAccountCount).fill({}) },
    }),
}));
// A fresh restore applies the restored network and app mode through these.
jest.mock('@/store/networkStore', () => ({
  useNetworkStore: { getState: () => ({ applySavedNetwork: async () => {} }) },
}));
jest.mock('@/store/remoteSignerStore', () => ({
  useRemoteSignerStore: { getState: () => ({ appMode: 'wallet' }) },
  readStoredAppMode: async () => 'wallet',
}));
jest.mock('expo-updates', () => ({ reloadAsync: jest.fn() }));
jest.mock('@/hooks/useThemedStyles', () => ({
  useThemedStyles: () => ({}),
  useThemeColors: () => ({}),
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('@/components/common/GlassCard', () => ({
  GlassCard: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/components/backup/BackupProgressModal', () => () => null);
jest.mock('@/components/backup/OldPinStep', () => {
  const { Button } = require('react-native');
  return function OldPin({
    onVerified,
  }: {
    onVerified: (epoch: number) => void;
  }) {
    return <Button title="Verify old PIN" onPress={() => onVerified(1)} />;
  };
});
jest.mock('@/components/backup/PasswordInputModal', () => {
  const { Button, Text, View } = require('react-native');
  return function Password({
    visible,
    onConfirm,
    isSubmitting,
    error,
  }: {
    visible: boolean;
    isSubmitting: boolean;
    error?: string;
    onConfirm: (value: string) => void;
  }) {
    mockIsSubmitting = isSubmitting;
    return visible ? (
      <View>
        <Text testID="password-error">{error}</Text>
        <Button
          disabled={isSubmitting}
          title="Confirm password"
          onPress={() => {
            void onConfirm('pw');
          }}
        />
      </View>
    ) : null;
  };
});
jest.mock('@/components/backup/RestoreConfirmationModal', () => {
  const { Button } = require('react-native');
  return function Confirm({
    backupInfo,
    visible,
    onConfirm,
  }: {
    visible: boolean;
    backupInfo: unknown;
    onConfirm: () => Promise<void>;
  }) {
    mockBackupInfo = backupInfo;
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

let mockCovered = false;
jest.mock('@/hooks/useCoverPaused', () => ({
  useCoverPaused: () => mockCovered,
}));
beforeEach(() => {
  mockCovered = false;
  mockParams = undefined;
  mockAccountCount = 0;
  mockHasPin = false;
  jest
    .mocked(BackupService.validateBackupFile)
    .mockResolvedValue({ accountCount: 1 } as never);
  jest
    .mocked(BackupService.restoreBackup)
    .mockResolvedValue({ records: [], accountCount: 0 } as never);
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

it.each([true, false])(
  'DEFECT: parent restore password after cover=%s',
  async (cover) => {
    const view = await render(<RestoreWalletScreen />);
    await fireEvent.press(view.getByText('Select Backup File'));
    await fireEvent.press(view.getByText('Confirm password'));
    expect(view.getByText('Confirm restore')).toBeTruthy();
    if (cover) {
      mockCovered = true;
      await view.rerender(<RestoreWalletScreen />);
      mockCovered = false;
      await view.rerender(<RestoreWalletScreen />);
      // If stale confirmation survives, press it: it must never restore.
      const confirm = view.queryByText('Confirm restore');
      if (confirm) await fireEvent.press(confirm);
      await act(async () => mockConfirmRestore());
      expect(BackupService.restoreBackup).not.toHaveBeenCalled();
      expect(view.queryByText('Confirm restore')).toBeNull();
      expect(view.getByText('Confirm password')).toBeTruthy();
      await fireEvent.press(view.getByText('Confirm password'));
    }
    await fireEvent.press(view.getByText('Confirm restore'));
    expect(BackupService.restoreBackup).toHaveBeenCalledTimes(1);
    expect(BackupService.restoreBackup).toHaveBeenCalledWith(
      'file:///b.voibackup',
      'pw',
      {}
    );
  }
);

it.each([true, false])(
  'DEFECT: validation pending across cover=%s',
  async (cover) => {
    let finish!: (info: never) => void;
    jest.mocked(BackupService.validateBackupFile).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    );
    const view = await render(<RestoreWalletScreen />);
    await fireEvent.press(view.getByText('Select Backup File'));
    await fireEvent.press(view.getByText('Confirm password'));
    expect(BackupService.validateBackupFile).toHaveBeenCalledTimes(1);
    expect(mockBackupInfo).toBeNull();
    if (cover) {
      mockCovered = true;
      await view.rerender(<RestoreWalletScreen />);
      mockCovered = false;
      await view.rerender(<RestoreWalletScreen />);
    }
    const info = { accountCount: 1 } as never;
    await act(async () => finish(info));
    if (cover) {
      expect(view.queryByText('Confirm restore')).toBeNull();
      expect(mockBackupInfo).toBeNull();
      expect(view.getByText('Confirm password')).toBeTruthy();
      await fireEvent.press(view.getByText('Confirm password'));
    }
    expect(view.getByText('Confirm restore')).toBeTruthy();
    expect(mockBackupInfo).toEqual(info);
  }
);

it('REGRESSION: stale validation rejection after cover clears busy state and sets no error', async () => {
  let reject!: (reason: Error) => void;
  jest.mocked(BackupService.validateBackupFile).mockImplementationOnce(
    () =>
      new Promise((_resolve, fail) => {
        reject = fail;
      })
  );
  const view = await render(<RestoreWalletScreen />);
  await fireEvent.press(view.getByText('Select Backup File'));
  await fireEvent.press(view.getByText('Confirm password'));
  mockCovered = true;
  await view.rerender(<RestoreWalletScreen />);
  mockCovered = false;
  await view.rerender(<RestoreWalletScreen />);
  await act(async () => reject(new Error('stale validation')));
  expect(mockIsSubmitting).toBe(false);
  expect(view.getByTestId('password-error').props.children).toBeUndefined();
  expect(view.queryByText('Confirm restore')).toBeNull();
  await fireEvent.press(view.getByText('Confirm password'));
  expect(BackupService.validateBackupFile).toHaveBeenCalledTimes(2);
  expect(view.getByText('Confirm restore')).toBeTruthy();
});

it.each([true, false])(
  'DEFECT: ending old-PIN session=%s invalidates pending validation',
  async (endSession) => {
    mockParams = { isOnboarding: true };
    mockHasPin = true;
    let background!: (state: AppStateStatus) => void;
    jest
      .spyOn(AppState, 'addEventListener')
      .mockImplementation((_event, handler) => {
        background = handler;
        return { remove: jest.fn() };
      });
    let finish!: (info: never) => void;
    jest.mocked(BackupService.validateBackupFile).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    );
    const view = await render(<RestoreWalletScreen />);
    await fireEvent.press(view.getByText('Verify old PIN'));
    await fireEvent.press(view.getByText('Select Backup File'));
    await fireEvent.press(view.getByText('Confirm password'));
    expect(mockIsSubmitting).toBe(true);
    if (endSession) {
      await act(async () => background('background'));
      expect(mockIsSubmitting).toBe(false);
    }
    await act(async () => finish({ accountCount: 1 } as never));
    if (endSession) expect(view.queryByText('Confirm restore')).toBeNull();
    else expect(view.getByText('Confirm restore')).toBeTruthy();
  }
);

it.each(['inactive', 'background'] as const)(
  'REGRESSION: no old-PIN session means %s preserves pending validation and opens confirmation',
  async (state) => {
    let background!: (state: AppStateStatus) => void;
    jest
      .spyOn(AppState, 'addEventListener')
      .mockImplementation((_event, handler) => {
        background = handler;
        return { remove: jest.fn() };
      });
    let finish!: (info: never) => void;
    jest.mocked(BackupService.validateBackupFile).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    );
    const view = await render(<RestoreWalletScreen />);
    await fireEvent.press(view.getByText('Select Backup File'));
    await fireEvent.press(view.getByText('Confirm password'));
    expect(mockIsSubmitting).toBe(true);
    await act(async () => background(state));
    expect(mockIsSubmitting).toBe(true);
    expect(mockClearRestoreVault).not.toHaveBeenCalled();
    await act(async () => finish({ accountCount: 1 } as never));
    expect(mockIsSubmitting).toBe(false);
    expect(view.getByText('Confirm restore')).toBeTruthy();
  }
);

it('a finished restore drops the file: a later cover does not reopen the password step', async () => {
  const view = await render(<RestoreWalletScreen />);
  await fireEvent.press(view.getByText('Select Backup File'));
  await fireEvent.press(view.getByText('Confirm password'));
  await fireEvent.press(view.getByText('Confirm restore'));
  expect(BackupService.restoreBackup).toHaveBeenCalledTimes(1);
  expect(jest.mocked(Alert.alert).mock.calls[0][0]).not.toBe('Restore Failed');
  expect(view.queryByText('Confirm password')).toBeNull();
  mockCovered = true;
  await view.rerender(<RestoreWalletScreen />);
  mockCovered = false;
  await view.rerender(<RestoreWalletScreen />);
  expect(view.queryByText('Confirm password')).toBeNull();
});

it.each(['chosen', 'password confirmed'] as const)(
  'a cover on a verified old PIN with the file %s returns to the PIN step and drops the file',
  async (stage) => {
    mockParams = { isOnboarding: true };
    mockHasPin = true;
    const view = await render(<RestoreWalletScreen />);
    await fireEvent.press(view.getByText('Verify old PIN'));
    await fireEvent.press(view.getByText('Select Backup File'));
    if (stage === 'password confirmed') {
      await fireEvent.press(view.getByText('Confirm password'));
      expect(view.getByText('Confirm restore')).toBeTruthy();
    } else {
      expect(view.getByText('Confirm password')).toBeTruthy();
    }
    mockCovered = true;
    await view.rerender(<RestoreWalletScreen />);
    mockCovered = false;
    await view.rerender(<RestoreWalletScreen />);
    expect(view.queryByText('Confirm password')).toBeNull();
    expect(view.queryByText('Confirm restore')).toBeNull();
    expect(view.queryByText('Select Backup File')).toBeNull();
    expect(mockBackupInfo).toBeNull();
    await act(async () => mockConfirmRestore());
    expect(BackupService.restoreBackup).not.toHaveBeenCalled();
    // The PIN again: the chooser is back, with no file and no password step.
    await fireEvent.press(view.getByText('Verify old PIN'));
    expect(view.getByText('Select Backup File')).toBeTruthy();
    expect(view.queryByText('Confirm password')).toBeNull();
  }
);
