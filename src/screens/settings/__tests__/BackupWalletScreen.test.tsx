import React from 'react';
import { Alert, Platform } from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';
import * as FileSystem from 'expo-file-system/legacy';
import {
  buildBackupReport,
  androidSavedAlertText,
} from '@/services/backup/backupReport';
import type { BackupLeftOutReason } from '@/services/backup/types';
import BackupWalletScreen from '../BackupWalletScreen';
import { BackupService, BackupResult, BackupError } from '@/services/backup';
import { AppLockSignal } from '@/services/secure/appLockState';

const mockScrollTo = jest.fn();
const mockExportButtons: { disabled: boolean; onPress: () => Promise<void> }[] =
  [];
jest.mock('react-native', () => {
  const actual = jest.requireActual('react-native');
  const React = require('react');
  return Object.defineProperties(Object.create(actual), {
    ScrollView: {
      value: function MockScrollView({
        ref,
        ...props
      }: React.ComponentProps<typeof actual.ScrollView>) {
        React.useImperativeHandle(ref, () => ({ scrollTo: mockScrollTo }));
        return <actual.ScrollView {...props} />;
      },
    },
  });
});
jest.mock('@/components/common/GlassButton', () => {
  const { GlassButton } = jest.requireActual('@/components/common/GlassButton');
  return {
    GlassButton: (props: React.ComponentProps<typeof GlassButton>) => {
      if (props.disabled !== undefined) mockExportButtons.push(props);
      return <GlassButton {...props} />;
    },
  };
});
const mockGoBack = jest.fn();
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ goBack: mockGoBack }),
  // The Android backdrop reads screen focus from this context (none here).
  NavigationContext: require('react').createContext(undefined),
}));
let mockAccounts: { type: string }[] = [{ type: 'rekeyed' }];
jest.mock('@/store/walletStore', () => ({
  useAccounts: () => mockAccounts,
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/hooks/useThemedStyles', () => ({
  useThemedStyles: () => ({}),
  useThemeColors: () => ({}),
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('@/components/common/GlassCard', () => ({
  GlassCard: ({ children }: { children: React.ReactNode }) => children,
}));
let mockShowsProgress = false;
jest.mock('@/components/backup/BackupProgressModal', () => {
  const Actual = jest.requireActual(
    '@/components/backup/BackupProgressModal'
  ).default;
  const { useEffect, useEffectEvent } = jest.requireActual('react');
  // Not shown, it still says when it has closed, as iOS does.
  function Hidden({ visible, onDismiss }: React.ComponentProps<typeof Actual>) {
    const dismiss = useEffectEvent(() => onDismiss?.());
    useEffect(() => {
      if (visible) return () => dismiss();
    }, [visible]);
    return null;
  }
  return function Progress(props: React.ComponentProps<typeof Actual>) {
    return mockShowsProgress ? <Actual {...props} /> : <Hidden {...props} />;
  };
});
jest.mock('@/components/backup/PasswordInputModal', () => {
  const { Button } = require('react-native');
  return function Password({
    visible,
    onConfirm,
  }: {
    visible: boolean;
    onConfirm: (value: string) => void;
  }) {
    return visible ? (
      <Button
        title="Confirm password"
        onPress={() => {
          const backup = onConfirm('test password');
          // fireEvent waits for a returned promise. With the progress window
          // shown, the press must end while the backup still runs.
          return mockShowsProgress ? undefined : backup;
        }}
      />
    ) : null;
  };
});
jest.mock('@/services/backup', () => ({
  BackupService: {
    createBackup: jest.fn(),
    shareBackup: jest.fn(async () => {}),
    cleanupTempFiles: jest.fn(async () => {}),
    setProgressCallback: jest.fn(),
    clearProgressCallback: jest.fn(),
  },
  BackupError: class extends Error {},
}));
let mockAuthFailure: string | null = null;
const mockAuthCalls: {
  reason: string;
  opts?: { maxReads?: number; signal?: AbortSignal };
}[] = [];
jest.mock('@/services/secure/freshAuth', () => {
  class FreshAuthError extends Error {
    code: string;
    constructor(code: string) {
      super(code);
      this.code = code;
    }
  }
  return {
    withFreshAuth: (
      reason: string,
      fn: (cap: object) => unknown,
      opts?: { maxReads?: number; signal?: AbortSignal }
    ) => {
      mockAuthCalls.push({ reason, opts });
      if (mockAuthFailure)
        return Promise.reject(new FreshAuthError(mockAuthFailure));
      return Promise.resolve(fn({}));
    },
    FreshAuthError,
  };
});

beforeEach(() => {
  AppLockSignal.setUnlocked(true);
  mockAccounts = [{ type: 'rekeyed' }];
  mockAuthFailure = null;
  mockAuthCalls.length = 0;
  jest.mocked(BackupService.createBackup).mockClear();
});

// TASK-485: the backup export needs a fresh prompt, and a refused prompt must
// stop the export before any key is collected.
it('asks for fresh authentication sized to the account count, before creating the backup', async () => {
  jest.mocked(BackupService.createBackup).mockResolvedValue({
    rekeyedKeyCount: 0,
    filename: 'backup',
    size: 100,
    accountCount: 1,
  } as BackupResult);
  const view = await render(<BackupWalletScreen />);
  await fireEvent.press(view.getByText('Create Backup'));
  await fireEvent.press(view.getByText(/confirm password/i));
  expect(mockAuthCalls).toEqual([
    {
      reason: 'export_backup',
      opts: { maxReads: 1, signal: expect.any(AbortSignal) },
    },
  ]);
  expect(BackupService.createBackup).toHaveBeenCalledTimes(1);
});

it('cancels the pending prompt when the screen unmounts', async () => {
  const view = await render(<BackupWalletScreen />);
  await fireEvent.press(view.getByText('Create Backup'));
  await fireEvent.press(view.getByText(/confirm password/i));
  const signal = mockAuthCalls[0].opts?.signal;
  expect(signal?.aborted).toBe(false);
  await view.unmount();
  expect(signal?.aborted).toBe(true);
});

it('a cancelled prompt creates no backup and shows no error', async () => {
  mockAuthFailure = 'cancelled';
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const view = await render(<BackupWalletScreen />);
  await fireEvent.press(view.getByText('Create Backup'));
  await fireEvent.press(view.getByText(/confirm password/i));
  expect(BackupService.createBackup).not.toHaveBeenCalled();
  expect(alert).not.toHaveBeenCalled();
  expect(view.queryByText('Backup Created')).toBeNull();
  alert.mockRestore();
});

const TIMED_OUT = [
  'Authentication Timed Out',
  'No backup was made. Tap Create Backup to try again.',
] as const;
const AUTH_ERROR = [
  'Authentication Error',
  'Could not authenticate to create a backup.',
] as const;
const WALLET_LOCKED = [
  'Wallet Locked',
  'The wallet locked before the backup was made. Unlock it, then tap Create Backup again.',
] as const;

it.each([
  ['timeout', TIMED_OUT],
  ['failed', AUTH_ERROR],
  ['unavailable', AUTH_ERROR],
  ['busy', AUTH_ERROR],
] as const)(
  'a %s prompt on an unlocked wallet creates no backup and says what stopped it',
  async (code, [title, message]) => {
    mockAuthFailure = code;
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const view = await render(<BackupWalletScreen />);
    await fireEvent.press(view.getByText('Create Backup'));
    await fireEvent.press(view.getByText(/confirm password/i));
    expect(BackupService.createBackup).not.toHaveBeenCalled();
    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert).toHaveBeenCalledWith(title, message, [{ text: 'OK' }]);
    expect(alert).not.toHaveBeenCalledWith(
      'Backup Failed',
      expect.anything(),
      expect.anything()
    );
    alert.mockRestore();
  }
);

it.each(['timeout', 'failed', 'unavailable', 'busy'])(
  'a %s prompt after the wallet locked says the wallet locked',
  async (code) => {
    mockAuthFailure = code;
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const view = await render(<BackupWalletScreen />);
    await fireEvent.press(view.getByText('Create Backup'));
    AppLockSignal.setUnlocked(false);
    await fireEvent.press(view.getByText(/confirm password/i));
    expect(BackupService.createBackup).not.toHaveBeenCalled();
    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert).toHaveBeenCalledWith(...WALLET_LOCKED, [{ text: 'OK' }]);
    alert.mockRestore();
  }
);

it('a backup error still shows Backup Failed with its message', async () => {
  jest
    .mocked(BackupService.createBackup)
    .mockRejectedValue(
      new BackupError('No accounts to back up', 'COLLECTION_FAILED')
    );
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const view = await render(<BackupWalletScreen />);
  await fireEvent.press(view.getByText('Create Backup'));
  await fireEvent.press(view.getByText(/confirm password/i));
  expect(alert).toHaveBeenCalledTimes(1);
  expect(alert).toHaveBeenCalledWith(
    'Backup Failed',
    'No accounts to back up',
    [{ text: 'OK' }]
  );
  alert.mockRestore();
});

it.each([0, 1, 2])(
  'warns before save/share exactly when %s REKEYED keys were included',
  async (count) => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    jest.mocked(BackupService.createBackup).mockResolvedValue({
      rekeyedKeyCount: count,
      filename: 'backup',
      size: 100,
      accountCount: 2,
    } as BackupResult);
    const view = await render(<BackupWalletScreen />);
    await fireEvent.press(view.getByText('Create Backup'));
    await fireEvent.press(view.getByText(/confirm password/i));
    if (count) {
      expect(alert).toHaveBeenCalledWith(
        'Update required when restoring',
        `Restore this backup with this version of Voi Wallet or newer, or the key for ${count} rekeyed account(s) won't be restored.`,
        expect.any(Array)
      );
      expect(view.queryByText('Backup Created')).toBeNull();
      await act(async () => alert.mock.calls[0][2]?.[1].onPress?.());
    } else expect(alert).not.toHaveBeenCalled();
    expect(view.getByText('Backup Created')).toBeTruthy();
    alert.mockRestore();
  }
);

it("What's Included counts airgap accounts, so the rows add up to the wallet", async () => {
  mockAccounts = [
    { type: 'standard' },
    { type: 'remote_signer' },
    { type: 'remote_signer' },
  ];
  const view = await render(<BackupWalletScreen />);
  expect(view.getByText('Airgap Accounts')).toBeTruthy();
  expect(
    view.getByText('Metadata only - the keys stay on the signer device')
  ).toBeTruthy();
});

it("What's Included counts post-quantum accounts when the wallet holds them", async () => {
  mockAccounts = [{ type: 'standard' }, { type: 'falcon' }, { type: 'falcon' }];
  const view = await render(<BackupWalletScreen />);
  expect(view.getByText('Post-quantum Accounts')).toBeTruthy();
  expect(view.getByText('2')).toBeTruthy();
});

it("What's Included has no post-quantum row for a wallet without one", async () => {
  mockAccounts = [{ type: 'standard' }];
  const view = await render(<BackupWalletScreen />);
  expect(view.queryByText('Post-quantum Accounts')).toBeNull();
});

jest.mock('expo-file-system/legacy', () => ({
  StorageAccessFramework: {
    requestDirectoryPermissionsAsync: jest.fn(async () => ({
      granted: true,
      directoryUri: 'folder',
    })),
    createFileAsync: jest.fn(async () => 'file:///saved'),
  },
  writeAsStringAsync: jest.fn(async () => {}),
}));

it.each([
  [],
  ['key-unreadable'],
  ['key-unreadable', 'no-key-on-device'],
  ['other-key-on-device'],
  ['key-unreadable', 'other-key-on-device'],
] as BackupLeftOutReason[][])(
  'gates exports, preserves report and scrolls after saving %j',
  async (...reasons) => {
    const originalOS = Platform.OS;
    Platform.OS = 'android';
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    jest.clearAllMocks();
    const result = {
      filename: 'backup.voibackup',
      fileUri: 'file:///x',
      fileContent: '{}',
      size: 100,
      accountCount: 2,
      incomplete: {
        leftOut: reasons.map((reason, i) => ({
          reason,
          address: String(i).repeat(58),
          label: `Account ${i}`,
        })),
      },
    } as BackupResult;
    const report = buildBackupReport(result);
    jest.mocked(BackupService.createBackup).mockResolvedValue(result);
    const view = await render(<BackupWalletScreen />);
    await fireEvent.press(view.getByText('Create Backup'));
    mockExportButtons.length = 0;
    await fireEvent.press(view.getByText(/confirm password/i));
    if (report.incomplete) {
      expect(
        await view.findByRole('button', { name: report.acknowledgeText })
      ).toBeTruthy();
      expect(mockExportButtons.length).toBeGreaterThanOrEqual(2);
      for (const button of mockExportButtons.slice(-2)) {
        expect(button.disabled).toBe(true);
        await fireEvent.press(view.getByText('Save to Device'));
        await fireEvent.press(view.getByText('Share to Cloud or Other Apps'));
        // Invoke the actual handler as well: disabled alone is insufficient.
        await act(async () => {
          await button.onPress();
        });
        expect(BackupService.shareBackup).not.toHaveBeenCalled();
        expect(
          FileSystem.StorageAccessFramework.requestDirectoryPermissionsAsync
        ).not.toHaveBeenCalled();
      }
      expect(BackupService.shareBackup).not.toHaveBeenCalled();
      expect(
        FileSystem.StorageAccessFramework.requestDirectoryPermissionsAsync
      ).not.toHaveBeenCalled();
      await fireEvent.press(
        await view.findByRole('button', { name: report.acknowledgeText })
      );
      expect(view.getAllByText(report.title!)).toHaveLength(2);
      for (const block of [report.withoutKey, report.otherKey]) {
        if (!block) continue;
        expect(view.getByText(block.text)).toBeTruthy();
        if (block.advice) expect(view.getByText(block.advice)).toBeTruthy();
        for (const row of block.rows)
          expect(
            view.getByText(`${row.label} (${row.shortAddress})`)
          ).toBeTruthy();
      }
    } else {
      expect(view.getByText('Backup Ready')).toBeTruthy();
      expect(view.getByText('Backup Created')).toBeTruthy();
    }
    await fireEvent.press(view.getByText('Save to Device'));
    expect(FileSystem.writeAsStringAsync).toHaveBeenCalledWith(
      'file:///saved',
      '{}'
    );
    expect(alert).toHaveBeenCalledWith('Saved', androidSavedAlertText(report));
    expect(mockScrollTo).toHaveBeenCalledWith({ y: 0, animated: true });
    if (!report.incomplete)
      expect(view.getByText('Backup Saved!')).toBeTruthy();
    mockScrollTo.mockClear();
    await fireEvent.press(view.getByText('Share to Cloud or Other Apps'));
    expect(BackupService.shareBackup).toHaveBeenCalledWith(result.fileUri);
    expect(mockScrollTo).toHaveBeenCalledWith({ y: 0, animated: true });
    if (report.incomplete) {
      for (const title of ['Backup Ready', 'Backup Created', 'Backup Saved!'])
        expect(view.queryByText(title)).toBeNull();
      expect(view.queryByText(/Saved \d+ of \d+/)).toBeNull();
    } else expect(view.getByText('Backup Saved!')).toBeTruthy();
    Platform.OS = originalOS;
    alert.mockRestore();
  }
);

it('shows the acknowledgement after the update-required alert, and gates iOS export', async () => {
  const originalOS = Platform.OS;
  Platform.OS = 'ios';
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const result = {
    filename: 'backup.voibackup',
    fileUri: 'file:///x',
    fileContent: '{}',
    size: 100,
    accountCount: 1,
    rekeyedKeyCount: 1,
    incomplete: {
      leftOut: [{ address: 'A'.repeat(58), reason: 'key-unreadable' as const }],
    },
  } as BackupResult;
  const report = buildBackupReport(result);
  jest.mocked(BackupService.createBackup).mockResolvedValue(result);
  const view = await render(<BackupWalletScreen />);
  await fireEvent.press(view.getByText('Create Backup'));
  await fireEvent.press(view.getByText(/confirm password/i));
  expect(alert.mock.calls[0][0]).toBe('Update required when restoring');
  expect(view.queryByText(report.acknowledgeText)).toBeNull();
  await act(async () => alert.mock.calls[0][2]?.[1].onPress?.());
  await fireEvent.press(view.getByText('Export Backup'));
  await act(async () => {
    await mockExportButtons[mockExportButtons.length - 1].onPress();
  });
  expect(BackupService.shareBackup).not.toHaveBeenCalled();
  await fireEvent.press(
    await view.findByRole('button', { name: report.acknowledgeText })
  );
  await fireEvent.press(view.getByText('Export Backup'));
  expect(BackupService.shareBackup).toHaveBeenCalledWith(result.fileUri);
  expect(mockScrollTo).toHaveBeenCalledWith({ y: 0, animated: true });
  Platform.OS = originalOS;
  alert.mockRestore();
});

it('the modal is not mounted in the same commit as the result: it opens after a delay, with Save and Share disabled meanwhile', async () => {
  // iOS can silently drop a Modal presented while the progress modal is still
  // dismissing (hunter r4); a dropped modal would leave nothing to press.
  const result = {
    filename: 'backup.voibackup',
    fileUri: 'file:///x',
    fileContent: '{}',
    size: 100,
    accountCount: 1,
    incomplete: {
      leftOut: [{ address: 'A'.repeat(58), reason: 'key-unreadable' as const }],
    },
  } as BackupResult;
  const report = buildBackupReport(result);
  const originalOS = Platform.OS;
  Platform.OS = 'android'; // Save and Share are two disabled export buttons
  jest.mocked(BackupService.createBackup).mockResolvedValue(result);
  const view = await render(<BackupWalletScreen />);
  await fireEvent.press(view.getByText('Create Backup'));
  mockExportButtons.length = 0;
  await fireEvent.press(view.getByText(/confirm password/i));

  // The result is on screen, the modal is not yet, and nothing can be saved.
  expect(view.getAllByText(report.title!).length).toBeGreaterThan(0);
  expect(
    view.queryByRole('button', { name: report.acknowledgeText })
  ).toBeNull();
  expect(mockExportButtons.length).toBeGreaterThanOrEqual(2);
  for (const button of mockExportButtons.slice(-2)) {
    expect(button.disabled).toBe(true);
  }
  // Then the modal opens.
  expect(
    await view.findByRole('button', { name: report.acknowledgeText })
  ).toBeTruthy();
  Platform.OS = originalOS;
});

it('the modal opens after exactly the pinned delay, not before and not never', async () => {
  // Pins the value (500 ms): a zero or one-millisecond timeout would put the
  // modal back in the commit that tears down the progress modal (hunter r5).
  jest.useFakeTimers();
  try {
    const result = {
      filename: 'backup.voibackup',
      fileUri: 'file:///x',
      fileContent: '{}',
      size: 100,
      accountCount: 1,
      incomplete: {
        leftOut: [
          { address: 'A'.repeat(58), reason: 'key-unreadable' as const },
        ],
      },
    } as BackupResult;
    const report = buildBackupReport(result);
    jest.mocked(BackupService.createBackup).mockResolvedValue(result);
    const view = await render(<BackupWalletScreen />);
    await fireEvent.press(view.getByText('Create Backup'));
    await fireEvent.press(view.getByText(/confirm password/i));
    const ack = () =>
      view.queryByRole('button', { name: report.acknowledgeText });

    expect(ack()).toBeNull();
    await act(async () => {
      jest.advanceTimersByTime(499);
    });
    expect(ack()).toBeNull();
    await act(async () => {
      jest.advanceTimersByTime(1);
    });
    expect(ack()).not.toBeNull();
  } finally {
    jest.useRealTimers();
  }
});

it('on iOS the keys-not-in-backup window waits until the progress window has gone', async () => {
  mockShowsProgress = true;
  jest.useFakeTimers();
  try {
    const result = {
      filename: 'backup.voibackup',
      size: 100,
      accountCount: 1,
      incomplete: {
        leftOut: [
          { address: 'A'.repeat(58), reason: 'key-unreadable' as const },
        ],
      },
    } as BackupResult;
    let finish!: (value: BackupResult) => void;
    jest.mocked(BackupService.createBackup).mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      })
    );
    const view = await render(<BackupWalletScreen />);
    const ack = () =>
      view.queryByRole('button', {
        name: buildBackupReport(result).acknowledgeText,
      });
    await fireEvent.press(view.getByText('Create Backup'));
    await fireEvent.press(view.getByText(/confirm password/i));
    const { onShow, onDismiss } = view.container.queryAll(
      (node) => node.type === 'Modal'
    )[0].props;
    await act(async () => finish(result));
    // Still opening: iOS would drop a second window for good.
    await act(async () => jest.advanceTimersByTime(1000));
    expect(ack()).toBeNull();

    await act(async () => onShow());
    await act(async () => onDismiss());
    await act(async () => jest.advanceTimersByTime(500));
    expect(ack()).not.toBeNull();
  } finally {
    jest.useRealTimers();
    mockShowsProgress = false;
  }
});

it('on iOS the keys-not-in-backup window still opens after a lock closed the progress window early', async () => {
  mockShowsProgress = true;
  jest.useFakeTimers();
  try {
    const result = {
      filename: 'backup.voibackup',
      size: 100,
      accountCount: 1,
      incomplete: {
        leftOut: [
          { address: 'A'.repeat(58), reason: 'key-unreadable' as const },
        ],
      },
    } as BackupResult;
    let finish!: (value: BackupResult) => void;
    jest.mocked(BackupService.createBackup).mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      })
    );
    const view = await render(<BackupWalletScreen />);
    const ack = () =>
      view.queryByRole('button', {
        name: buildBackupReport(result).acknowledgeText,
      });
    await fireEvent.press(view.getByText('Create Backup'));
    await fireEvent.press(view.getByText(/confirm password/i));
    const { onShow, onDismiss } = view.container.queryAll(
      (node) => node.type === 'Modal'
    )[0].props;
    await act(async () => onShow());
    // The lock cover closes the window while the backup runs, and iOS says so
    // only this once.
    await act(async () => onDismiss());
    await act(async () => finish(result));
    await act(async () => jest.advanceTimersByTime(6000));
    expect(ack()).not.toBeNull();
  } finally {
    jest.useRealTimers();
    mockShowsProgress = false;
  }
});

it('a backup done before the progress window has shown leaves the window mounted until it can close', async () => {
  mockShowsProgress = true;
  try {
    let finish!: (result: BackupResult) => void;
    jest.mocked(BackupService.createBackup).mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      })
    );
    const view = await render(<BackupWalletScreen />);
    const progressWindow = () =>
      view.container.queryAll((node) => node.type === 'Modal')[0];
    await fireEvent.press(view.getByText('Create Backup'));
    await fireEvent.press(view.getByText(/confirm password/i));
    expect(view.getByText('Creating Backup')).toBeTruthy();

    await act(async () =>
      finish({ filename: 'backup', size: 100, accountCount: 1 } as BackupResult)
    );
    expect(view.getByText('Backup Ready')).toBeTruthy();
    expect(progressWindow()?.props.visible).toBe(true);

    await act(async () => progressWindow().props.onShow());
    // The mocked Modal renders nothing once it gets visible=false.
    expect(progressWindow()).toBeUndefined();
    expect(view.getByText('Backup Ready')).toBeTruthy();
  } finally {
    mockShowsProgress = false;
  }
});

it('opens the password prompt from Backup Wallet before creating a file', async () => {
  const view = await render(<BackupWalletScreen />);
  expect(view.getByText('Backup Wallet')).toBeTruthy();
  expect(view.queryByText('Confirm password')).toBeNull();
  await fireEvent.press(view.getByText('Create Backup'));
  expect(view.getByText('Confirm password')).toBeTruthy();
  expect(BackupService.createBackup).not.toHaveBeenCalled();
});

describe('leaving after the backup was made', () => {
  const originalOS = Platform.OS;
  let alert: jest.SpyInstance;
  beforeEach(() => {
    alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    mockGoBack.mockClear();
    jest.mocked(BackupService.cleanupTempFiles).mockClear();
  });
  afterEach(() => {
    Platform.OS = originalOS;
    alert.mockRestore();
  });

  const openResult = async (
    os: 'ios' | 'android',
    extra: Partial<BackupResult> = {}
  ) => {
    Platform.OS = os;
    jest.mocked(BackupService.createBackup).mockResolvedValue({
      filename: 'backup.voibackup',
      fileUri: 'file:///x',
      fileContent: '{}',
      size: 100,
      accountCount: 1,
      ...extra,
    } as BackupResult);
    const view = await render(<BackupWalletScreen />);
    await fireEvent.press(view.getByText('Create Backup'));
    await fireEvent.press(view.getByText(/confirm password/i));
    return view;
  };

  it.each([
    ['ios', 'Export Backup'],
    ['android', 'Share to Cloud or Other Apps'],
  ] as const)(
    'on %s a closed share sheet is not a save: Done asks before it deletes the file',
    async (os, button) => {
      const view = await openResult(os);
      await fireEvent.press(view.getByText(button));
      expect(BackupService.shareBackup).toHaveBeenCalledWith('file:///x');
      expect(view.queryByText('Backup Saved!')).toBeNull();
      expect(view.queryByText(/has been saved/)).toBeNull();
      expect(view.getByText('Backup Created')).toBeTruthy();

      await fireEvent.press(view.getByText('Done'));
      expect(alert).toHaveBeenCalledTimes(1);
      const [title, text, buttons] = alert.mock.calls[0];
      expect(title).toBe('Did you save your backup?');
      expect(text).toBe(
        "Voi Wallet can't tell whether the file was saved. If it wasn't, it will be lost when you leave."
      );
      expect(buttons.map((b: { text: string }) => b.text)).toEqual([
        'Go Back',
        'I Saved It',
      ]);
      expect(buttons[0].style).toBe('cancel');
      expect(buttons[0].onPress).toBeUndefined();
      expect(BackupService.cleanupTempFiles).not.toHaveBeenCalled();
      expect(mockGoBack).not.toHaveBeenCalled();

      await act(async () => buttons[1].onPress());
      expect(BackupService.cleanupTempFiles).toHaveBeenCalledTimes(1);
      expect(mockGoBack).toHaveBeenCalledTimes(1);
    }
  );

  it('a folder save on Android is confirmed, also when the file is shared afterwards', async () => {
    const view = await openResult('android');
    await fireEvent.press(view.getByText('Save to Device'));
    expect(view.getByText('Backup Saved!')).toBeTruthy();
    await fireEvent.press(view.getByText('Share to Cloud or Other Apps'));
    expect(view.getByText('Backup Saved!')).toBeTruthy();
    alert.mockClear();
    await fireEvent.press(view.getByText('Done'));
    expect(alert).not.toHaveBeenCalled();
    expect(BackupService.cleanupTempFiles).toHaveBeenCalledTimes(1);
    expect(mockGoBack).toHaveBeenCalledTimes(1);
  });

  it('says when the friends list is not in the backup, also in an incomplete one', async () => {
    const LINE = "Your friends list couldn't be added to this backup.";
    const without = await openResult('ios', { friendsNotSaved: true });
    expect(without.getByText(LINE)).toBeTruthy();
    expect(without.getByText('Backup Created')).toBeTruthy();
    await without.unmount();

    const incomplete = await openResult('ios', {
      friendsNotSaved: true,
      incomplete: {
        leftOut: [{ address: 'A'.repeat(58), reason: 'key-unreadable' }],
      },
    });
    expect(incomplete.getByText(LINE)).toBeTruthy();
    await incomplete.unmount();

    const complete = await openResult('ios');
    expect(complete.queryByText(LINE)).toBeNull();
  });

  it('a share that failed counts as neither shared nor saved', async () => {
    const view = await openResult('ios');
    jest
      .mocked(BackupService.shareBackup)
      .mockRejectedValueOnce(new Error('unavailable'));
    await fireEvent.press(view.getByText('Export Backup'));
    alert.mockClear();
    await fireEvent.press(view.getByText('Done'));
    expect(alert.mock.calls[0][0]).toBe('Backup Not Saved');
    expect(BackupService.cleanupTempFiles).not.toHaveBeenCalled();
  });
});
