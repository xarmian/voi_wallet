/**
 * TASK-224 — SecuritySetupScreen consumes the recovery phrase from the
 * in-memory secret holder via an opaque `mnemonicSecretId` route param.
 *
 * Contracts pinned here:
 * - the phrase is read from the holder at import time and the entry is
 *   cleared on success; on an import failure it is kept so a same-screen retry
 *   works (without a second first-secret setup), and released on unmount;
 * - back is blocked while a submit is in flight, and a double-tap submits once;
 * - unmounting without submitting (back / swipe / hardware back) clears it;
 * - a missing entry (e.g. TASK-213 cold boot: params rehydrate, memory does
 *   not) shows an error and never calls importStandardAccount, and never sets a
 *   PIN first.
 *
 * SECURITY NOTE: obviously-fake phrase only; wallet/secure services are mocked.
 */

import { expectPrivacyProps } from '@/__tests__/fixtures/expectPrivacyProps';
import {
  FAKE_MNEMONIC,
  deferred,
  enterPin,
  mockAuthSetupPin,
  mockCompleteOnPress,
  mockDeleteAccount,
  mockDropResolution,
  mockImportResolved,
  mockImportStandardAccount,
  mockNoteBiometricsStored,
  mockPeekResolution,
  mockRefresh,
  mockSetActiveAccount,
  mockStoreImportAccount,
  mockUnlock,
  MAIN_RESET,
  renderScreen,
  submitPin,
} from './SecuritySetupScreen.harness';
import { render, fireEvent, act, waitFor } from '@testing-library/react-native';

import {
  Alert,
  DeviceEventEmitter,
  TextInput,
  View,
  type HostInstance,
  type MeasureInWindowOnSuccessCallback,
} from 'react-native';
import * as LocalAuthentication from 'expo-local-authentication';
import { AccountSecureStorage } from '@/services/secure';
import { FoundKeyNeedsPinError } from '@/services/secure/AccountSecureStorage';
import { MultiAccountWalletService } from '@/services/wallet';
import { AccountDeletionPreconditionError, type Wallet } from '@/types/wallet';
import { reconcileCrossStoreHalfState } from '@/services/wallet/crossStoreReconcile';
import {
  ORPHAN_PIN_UNVERIFIABLE_MESSAGE,
  STRICT_READ_TIMEOUT_MS,
} from '@/services/secure/orphanPin';
import {
  storeMnemonicSecret,
  getAccountSecret,
  clearAccountSecret,
  ScannedAccount,
} from '@/utils/accountQRParser';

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

const UNAVAILABLE = /recovery phrase is no longer available/;

// Every finished onboarding setup replaces the stack with Main: no back reaches
// a phrase, and no guarded source screen stays mounted under Home (TASK-800).
function expectMain(navigation: { navigate: jest.Mock; reset: jest.Mock }) {
  expect(navigation.reset).toHaveBeenCalledWith(MAIN_RESET);
  expect(navigation.navigate).not.toHaveBeenCalledWith('Main');
}

describe('SecuritySetupScreen — mnemonic secret carrier (TASK-224)', () => {
  it('imports the stored phrase and clears the secret on success', async () => {
    const id = storeMnemonicSecret(FAKE_MNEMONIC);
    const { navigation, screen } = await renderScreen({
      mnemonicSecretId: id,
      source: 'create',
      backupVerified: true,
    });

    await submitPin(screen);

    expect(mockImportStandardAccount).toHaveBeenCalledTimes(1);
    expect(mockImportStandardAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        mnemonic: FAKE_MNEMONIC,
        label: 'Main Account',
        backupVerified: true,
      })
    );
    // Cleared on consume — while the screen is still mounted, so this is the
    // import-path clear, not the unmount cleanup.
    expect(getAccountSecret(id)).toBeUndefined();
    expect(navigation.reset).toHaveBeenCalledWith(MAIN_RESET);
    await screen.unmount();
  });

  it('keeps the secret on import failure so a same-screen retry works', async () => {
    mockImportStandardAccount.mockRejectedValueOnce(new Error('import boom'));
    const id = storeMnemonicSecret(FAKE_MNEMONIC);
    const { navigation, screen } = await renderScreen({
      mnemonicSecretId: id,
      source: 'mnemonic',
    });
    // The mount check read it once; count the submits' reads only.
    jest.mocked(AccountSecureStorage.hasPinStrict).mockClear();

    await submitPin(screen);

    expect(mockImportStandardAccount).toHaveBeenCalledTimes(1);
    expect(Alert.alert).toHaveBeenCalledWith(
      'Error',
      expect.stringContaining('import boom')
    );
    expect(navigation.navigate).not.toHaveBeenCalled();
    expect(navigation.reset).not.toHaveBeenCalled();
    // Kept for the retry (the unmount cleanup still guarantees release).
    expect(getAccountSecret(id)?.mnemonic).toBe(FAKE_MNEMONIC);

    // Retry with the same PIN: no second first-secret setup, import succeeds,
    // secret released.
    jest.mocked(AccountSecureStorage.hasPinStrict).mockResolvedValue(true);
    await fireEvent.press(screen.getByTestId('complete-setup'));

    expect(mockAuthSetupPin).toHaveBeenCalledTimes(1);
    expect(AccountSecureStorage.hasPinStrict).toHaveBeenCalledTimes(1);
    for (const fn of [
      reconcileCrossStoreHalfState,
      MultiAccountWalletService.hasKeyBearingAccountStrict,
      AccountSecureStorage.readAccountListStrict,
      AccountSecureStorage.readPendingCreatesStrict,
      AccountSecureStorage.probeSecretPresenceStrict,
      AccountSecureStorage.clearBiometricSecret,
    ]) {
      expect(fn).not.toHaveBeenCalled();
    }
    expect(AccountSecureStorage.deletePin).not.toHaveBeenCalled();
    expect(mockImportStandardAccount).toHaveBeenCalledTimes(2);
    expect(mockImportStandardAccount).toHaveBeenLastCalledWith(
      expect.objectContaining({ mnemonic: FAKE_MNEMONIC })
    );
    expect(getAccountSecret(id)).toBeUndefined();
    expect(navigation.reset).toHaveBeenCalledWith(MAIN_RESET);
    await screen.unmount();
  });

  it('refuses a retry with a different PIN than the one already committed', async () => {
    mockImportStandardAccount.mockRejectedValueOnce(new Error('import boom'));
    const id = storeMnemonicSecret(FAKE_MNEMONIC);
    const { navigation, screen } = await renderScreen({
      mnemonicSecretId: id,
      source: 'create',
    });

    await submitPin(screen, '123456');
    (Alert.alert as jest.Mock).mockClear();

    await submitPin(screen, '654321');

    expect(Alert.alert).toHaveBeenCalledWith(
      'Error',
      expect.stringMatching(/PIN is already set/)
    );
    expect(mockAuthSetupPin).toHaveBeenCalledTimes(1);
    expect(mockImportStandardAccount).toHaveBeenCalledTimes(1);
    expect(navigation.navigate).not.toHaveBeenCalled();
    expect(navigation.reset).not.toHaveBeenCalled();
    await screen.unmount();
  });

  it('releases the secret on unmount after an import failure', async () => {
    mockImportStandardAccount.mockRejectedValue(new Error('import boom'));
    const id = storeMnemonicSecret(FAKE_MNEMONIC);
    const { screen } = await renderScreen({
      mnemonicSecretId: id,
      source: 'mnemonic',
    });

    await submitPin(screen);
    expect(getAccountSecret(id)?.mnemonic).toBe(FAKE_MNEMONIC);

    await screen.unmount();
    expect(getAccountSecret(id)).toBeUndefined();
  });

  it('blocks back while setupPin is pending, then imports and releases the phrase', async () => {
    const pending = deferred();
    mockAuthSetupPin.mockImplementation(() => pending.promise);
    const id = storeMnemonicSecret(FAKE_MNEMONIC);
    const { navigation, screen } = await renderScreen({
      mnemonicSecretId: id,
      source: 'create',
    });

    // Not submitting yet: back is allowed.
    expect(navigation.emitBeforeRemove()).toBe(false);
    expect(screen.getByTestId('header-back')).toBeTruthy();

    await enterPin(screen);
    // Fire the press without awaiting the handler: setupPin stays pending.
    await act(async () => {
      void mockCompleteOnPress.current!();
    });
    expect(mockAuthSetupPin).toHaveBeenCalledTimes(1);

    // Hardware back / swipe / programmatic pop while setupPin is in flight.
    expect(navigation.emitBeforeRemove()).toBe(true);
    // Header back is hidden and the swipe gesture disabled.
    expect(screen.queryByTestId('header-back')).toBeNull();
    expect(navigation.setOptions).toHaveBeenLastCalledWith({
      gestureEnabled: false,
    });
    expect(navigation.goBack).not.toHaveBeenCalled();
    expect(getAccountSecret(id)?.mnemonic).toBe(FAKE_MNEMONIC);

    await act(async () => {
      pending.resolve();
    });

    expect(mockImportStandardAccount).toHaveBeenCalledWith(
      expect.objectContaining({ mnemonic: FAKE_MNEMONIC })
    );
    expect(getAccountSecret(id)).toBeUndefined();
    expect(navigation.reset).toHaveBeenCalledWith(MAIN_RESET);
    await screen.unmount();
  });

  it('an unmount mid-setupPin does not strand the PIN: the import still runs, then releases', async () => {
    const pending = deferred();
    mockAuthSetupPin.mockImplementation(() => pending.promise);
    const id = storeMnemonicSecret(FAKE_MNEMONIC);
    const { screen } = await renderScreen({
      mnemonicSecretId: id,
      source: 'create',
    });

    await enterPin(screen);
    await act(async () => {
      void mockCompleteOnPress.current!();
    });
    expect(mockAuthSetupPin).toHaveBeenCalledTimes(1);
    await screen.unmount();
    // Unmount cleanup skipped the clear because a submit is in flight.
    expect(getAccountSecret(id)?.mnemonic).toBe(FAKE_MNEMONIC);

    await act(async () => {
      pending.resolve();
    });

    expect(mockImportStandardAccount).toHaveBeenCalledWith(
      expect.objectContaining({ mnemonic: FAKE_MNEMONIC })
    );
    expect(getAccountSecret(id)).toBeUndefined();
  });

  it('a double-tap runs setupPin and the import once', async () => {
    const id = storeMnemonicSecret(FAKE_MNEMONIC);
    const { screen } = await renderScreen({
      mnemonicSecretId: id,
      source: 'create',
    });
    await enterPin(screen);

    await act(async () => {
      const onPress = mockCompleteOnPress.current!;
      // Two taps in the same tick, before any re-render.
      void onPress();
      void onPress();
    });

    expect(mockAuthSetupPin).toHaveBeenCalledTimes(1);
    expect(mockImportStandardAccount).toHaveBeenCalledTimes(1);
    await screen.unmount();
  });

  it('clears the secret on unmount without submitting', async () => {
    const id = storeMnemonicSecret(FAKE_MNEMONIC);
    const { screen } = await renderScreen({
      mnemonicSecretId: id,
      source: 'create',
    });

    expect(getAccountSecret(id)?.mnemonic).toBe(FAKE_MNEMONIC);
    await screen.unmount();

    expect(getAccountSecret(id)).toBeUndefined();
    expect(mockImportStandardAccount).not.toHaveBeenCalled();
  });

  it('shows an error and never imports (or sets a PIN) when the secret is missing', async () => {
    // Cold-boot resume: the id rehydrates with the params, the store is empty.
    const { navigation, screen } = await renderScreen({
      mnemonicSecretId: 'account_secret_stale_id',
      source: 'create',
    });

    await submitPin(screen);

    expect(Alert.alert).toHaveBeenCalledWith(
      'Error',
      expect.stringMatching(UNAVAILABLE)
    );
    expect(mockImportStandardAccount).not.toHaveBeenCalled();
    expect(mockAuthSetupPin).not.toHaveBeenCalled();
    expect(navigation.navigate).not.toHaveBeenCalled();
    expect(navigation.reset).not.toHaveBeenCalled();
    await screen.unmount();
  });

  it('shows an error and never imports when no id was passed at all', async () => {
    const { navigation, screen } = await renderScreen({ source: 'mnemonic' });

    await submitPin(screen);

    expect(Alert.alert).toHaveBeenCalledWith(
      'Error',
      expect.stringMatching(UNAVAILABLE)
    );
    expect(mockImportStandardAccount).not.toHaveBeenCalled();
    expect(navigation.navigate).not.toHaveBeenCalled();
    expect(navigation.reset).not.toHaveBeenCalled();
    await screen.unmount();
  });

  it('re-checks at import time if the secret vanishes during PIN setup', async () => {
    const id = storeMnemonicSecret(FAKE_MNEMONIC);
    mockAuthSetupPin.mockImplementation(async () => {
      clearAccountSecret(id);
    });
    const { navigation, screen } = await renderScreen({
      mnemonicSecretId: id,
      source: 'create',
    });

    await submitPin(screen);

    expect(mockAuthSetupPin).toHaveBeenCalledTimes(1);
    expect(mockImportStandardAccount).not.toHaveBeenCalled();
    expect(Alert.alert).toHaveBeenCalledWith(
      'Error',
      expect.stringMatching(UNAVAILABLE)
    );
    expect(navigation.navigate).not.toHaveBeenCalled();
    expect(navigation.reset).not.toHaveBeenCalled();
    await screen.unmount();
  });
});

describe('SecuritySetupScreen — QR secret ownership (TASK-422)', () => {
  function qrAccount(secretId?: string): ScannedAccount {
    return {
      id: 'qr-standard',
      type: 'standard',
      address: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAY5HFKQ',
      name: 'QR account',
      secretId,
      isValid: true,
    };
  }

  it('keeps QR secrets readable on back and imports on the next setup visit', async () => {
    const secretId = storeMnemonicSecret(FAKE_MNEMONIC);
    const params = { source: 'qr', accounts: [qrAccount(secretId)] };
    const first = await renderScreen(params);
    await fireEvent.press(first.screen.getByTestId('header-back'));
    expect(first.navigation.goBack).toHaveBeenCalledTimes(1);
    await first.screen.unmount();
    expect(getAccountSecret(secretId)?.mnemonic).toBe(FAKE_MNEMONIC);
    expect(mockAuthSetupPin).not.toHaveBeenCalled();

    const retry = await renderScreen(params);
    await submitPin(retry.screen);
    expect(mockAuthSetupPin).toHaveBeenCalledTimes(1);
    expect(mockAuthSetupPin).toHaveBeenCalledWith('123456', 'pin');
    expect(mockImportStandardAccount).toHaveBeenCalledTimes(1);
    expect(mockImportStandardAccount).toHaveBeenCalledWith({
      type: 'standard',
      label: 'QR account',
      mnemonic: FAKE_MNEMONIC,
    });
    expect(retry.navigation.reset).toHaveBeenCalledWith(MAIN_RESET);
    expect(Alert.alert).not.toHaveBeenCalled();
    expect(getAccountSecret(secretId)).toBeUndefined();
    await retry.screen.unmount();
  });

  it.each(['cleared', 'absent', 'empty'])(
    'rejects a %s QR secret before PIN setup, even after a valid account',
    async (missing) => {
      const validId = storeMnemonicSecret(FAKE_MNEMONIC);
      const missingId = storeMnemonicSecret('');
      if (missing === 'cleared') clearAccountSecret(missingId);
      const { screen, navigation } = await renderScreen({
        source: 'qr',
        accounts: [
          qrAccount(validId),
          {
            ...qrAccount(missing === 'absent' ? undefined : missingId),
            id: 'missing',
          },
        ],
      });
      // The mount check read it once; count the submit's reads only.
      jest.mocked(AccountSecureStorage.hasPinStrict).mockClear();
      await submitPin(screen);
      expect(Alert.alert).toHaveBeenCalledWith(
        'Error',
        'Your account data is no longer available. Please go back and scan the QR code again.'
      );
      expect(mockAuthSetupPin).not.toHaveBeenCalled();
      expect(AccountSecureStorage.hasPinStrict).not.toHaveBeenCalled();
      expect(mockImportStandardAccount).not.toHaveBeenCalled();
      expect(navigation.navigate).not.toHaveBeenCalled();
      expect(navigation.reset).not.toHaveBeenCalled();
      expect(getAccountSecret(validId)?.mnemonic).toBe(FAKE_MNEMONIC);
      await screen.unmount();
    }
  );
});

// TASK-556: an account imported from a typed phrase counts as backed up; a
// pasted one does not (MnemonicImport reports which via `phraseTyped`, and only
// a literal true counts); a generated one only after the quiz.
describe('SecuritySetupScreen — import-time backupVerified (TASK-556)', () => {
  it.each([
    ['mnemonic, typed', true, { source: 'mnemonic', phraseTyped: true }],
    ['mnemonic, pasted', false, { source: 'mnemonic', phraseTyped: false }],
    ['mnemonic, phraseTyped absent', false, { source: 'mnemonic' }],
    [
      'mnemonic, phraseTyped non-boolean',
      false,
      { source: 'mnemonic', phraseTyped: 'true' },
    ],
    [
      'mnemonic, pasted, stale backupVerified param',
      false,
      { source: 'mnemonic', phraseTyped: false, backupVerified: true },
    ],
    ['create, quiz passed', true, { source: 'create', backupVerified: true }],
    [
      'create, quiz skipped',
      false,
      { source: 'create', backupVerified: false },
    ],
    [
      'create, no quiz result',
      false,
      { source: 'create', backupVerified: undefined },
    ],
    [
      'create, phraseTyped true but no quiz result',
      false,
      { source: 'create', phraseTyped: true, backupVerified: undefined },
    ],
  ] as const)('%s imports with backupVerified %s', async (_n, want, params) => {
    const id = storeMnemonicSecret(FAKE_MNEMONIC);
    const { navigation, screen } = await renderScreen({
      mnemonicSecretId: id,
      ...params,
    });

    await submitPin(screen);

    if (params.source === 'create' && !want) {
      expect(mockAuthSetupPin).not.toHaveBeenCalled();
      expect(mockImportStandardAccount).not.toHaveBeenCalled();
      return;
    }
    expect(mockImportStandardAccount).toHaveBeenCalledTimes(1);
    expect(mockImportStandardAccount.mock.calls[0][0]).toEqual(
      expect.objectContaining({ mnemonic: FAKE_MNEMONIC, backupVerified: want })
    );
    expectMain(navigation);
    await screen.unmount();
  });

  // The QR loop builds its own request: it must not forward the route's
  // verification params, so a scanned phrase is never imported as verified.
  it('the QR import loop forwards neither backupVerified nor phraseTyped', async () => {
    const secretId = storeMnemonicSecret(FAKE_MNEMONIC);
    const { navigation, screen } = await renderScreen({
      source: 'qr',
      backupVerified: true,
      phraseTyped: true,
      accounts: [
        {
          id: 'qr-standard',
          type: 'standard',
          address: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAY5HFKQ',
          name: 'QR account',
          secretId,
          isValid: true,
        },
      ],
    });

    await submitPin(screen);

    expect(mockImportStandardAccount).toHaveBeenCalledTimes(1);
    const request = mockImportStandardAccount.mock.calls[0][0];
    expect(request.mnemonic).toBe(FAKE_MNEMONIC);
    expect(request).not.toHaveProperty('backupVerified');
    expect(navigation.reset).toHaveBeenCalledWith(MAIN_RESET);
    await screen.unmount();
  });
});

describe('SecuritySetupScreen — orphan PIN healing (TASK-413)', () => {
  it.each(['create', 'mnemonic', 'qr', 'watch', 'restore', 'ledger'])(
    'clears an orphan before first-secret setup for %s',
    async (source) => {
      const order: string[] = [];
      jest.mocked(AccountSecureStorage.hasPinStrict).mockResolvedValue(true);
      jest
        .mocked(AccountSecureStorage.deletePin)
        .mockImplementation(async () => {
          order.push('delete');
        });
      jest
        .mocked(AccountSecureStorage.clearBiometricSecret)
        .mockImplementation(async () => {
          order.push('clear');
        });
      jest
        .mocked(AccountSecureStorage.setBiometricEnabled)
        .mockImplementation(async () => {
          order.push('disable');
        });
      mockAuthSetupPin.mockImplementation(async () => {
        order.push('setup');
      });
      mockImportStandardAccount.mockImplementation(async () => {
        order.push('import');
        return { address: 'FAKEADDRESS' };
      });
      const secretId = storeMnemonicSecret(FAKE_MNEMONIC);
      const account = {
        id: 'orphan-healing-account',
        type: source === 'watch' ? 'watch' : 'standard',
        address: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAY5HFKQ',
        name: 'Recovered account',
        isValid: true,
        isDuplicate: false,
        ...(source === 'qr' ? { secretId } : {}),
      };
      const { screen, navigation } = await renderScreen({
        source,
        mnemonicSecretId: secretId,
        ...(['qr', 'watch'].includes(source) ? { accounts: [account] } : {}),
      });
      await submitPin(screen, '654321');
      expect(order.slice(0, 4)).toEqual([
        'delete',
        'clear',
        'disable',
        'setup',
      ]);
      const at = (fn: unknown, n = 0) =>
        jest.mocked(fn as jest.Mock).mock.invocationCallOrder[n];
      const calls = [
        at(AccountSecureStorage.readAccountListStrict, 0),
        at(AccountSecureStorage.readPendingCreatesStrict, 0),
        at(reconcileCrossStoreHalfState),
        at(AccountSecureStorage.readAccountListStrict, 1),
        at(AccountSecureStorage.readPendingCreatesStrict, 1),
        at(AccountSecureStorage.probeSecretPresenceStrict),
        at(AccountSecureStorage.deletePin),
        at(AccountSecureStorage.clearBiometricSecret),
        at(mockAuthSetupPin),
      ];
      expect(calls.every((c) => typeof c === 'number')).toBe(true);
      expect(calls).toEqual([...calls].sort((a, b) => a - b));
      expect(mockAuthSetupPin).toHaveBeenCalledWith('654321', 'pin');
      if (source === 'create' || source === 'mnemonic') {
        expect(order).toEqual([
          'delete',
          'clear',
          'disable',
          'setup',
          'disable',
          'import',
        ]);
      }
      if (source === 'qr') {
        expect(mockImportStandardAccount).toHaveBeenCalledTimes(1);
        expect(mockImportStandardAccount).toHaveBeenCalledWith({
          type: 'standard',
          label: 'Recovered account',
          mnemonic: FAKE_MNEMONIC,
        });
        expect(
          MultiAccountWalletService.addWatchAccount
        ).not.toHaveBeenCalled();
        expect(getAccountSecret(secretId)).toBeUndefined();
      }
      if (source === 'watch') {
        expect(MultiAccountWalletService.addWatchAccount).toHaveBeenCalledTimes(
          1
        );
        expect(MultiAccountWalletService.addWatchAccount).toHaveBeenCalledWith({
          type: 'watch',
          address: account.address,
          label: 'Recovered account',
        });
        expect(mockImportStandardAccount).not.toHaveBeenCalled();
      }
      expectMain(navigation);
      await screen.unmount();
    }
  );

  it.each([
    'probe failure (fail-open regression)',
    'reconcile skipped',
    'reconcile throws',
    'listed secret',
    'journaled secret',
    'list read failure',
    'journal read failure',
    'keys',
    'delete refusal',
    'PIN read failure',
    'account read failure',
  ])('fails closed on %s', async (failure) => {
    jest.mocked(AccountSecureStorage.hasPinStrict).mockResolvedValue(true);
    if (failure === 'probe failure (fail-open regression)')
      jest
        .mocked(AccountSecureStorage.probeSecretPresenceStrict)
        .mockRejectedValue(new Error('timeout'));
    if (failure === 'reconcile skipped')
      jest.mocked(reconcileCrossStoreHalfState).mockResolvedValue({
        ran: false,
        orphanSecretsDeleted: [],
        orphanSecretsQuarantined: [],
        phantomAccountsPruned: [],
        phantomAccountsSkippedLive: [],
        staleJournalDropped: [],
      });
    if (failure === 'reconcile throws')
      jest
        .mocked(reconcileCrossStoreHalfState)
        .mockRejectedValue(new Error('timeout'));
    if (failure === 'listed secret' || failure === 'journaled secret')
      jest
        .mocked(AccountSecureStorage.probeSecretPresenceStrict)
        .mockImplementation(
          async (id) =>
            id === (failure === 'listed secret' ? 'listed' : 'journaled')
        );
    if (failure === 'list read failure')
      jest
        .mocked(AccountSecureStorage.readAccountListStrict)
        .mockRejectedValue(new Error('timeout'));
    if (failure === 'journal read failure')
      jest
        .mocked(AccountSecureStorage.readPendingCreatesStrict)
        .mockRejectedValue(new Error('timeout'));
    if (failure === 'keys')
      jest
        .mocked(MultiAccountWalletService.hasKeyBearingAccountStrict)
        .mockResolvedValue(true);
    if (failure === 'delete refusal')
      jest
        .mocked(AccountSecureStorage.deletePin)
        .mockRejectedValue(new Error('private details'));
    if (failure === 'PIN read failure')
      jest
        .mocked(AccountSecureStorage.hasPinStrict)
        .mockRejectedValue(new Error('private details'));
    if (failure === 'account read failure')
      jest
        .mocked(MultiAccountWalletService.hasKeyBearingAccountStrict)
        .mockRejectedValue(new Error('private details'));
    const { screen, navigation } = await renderScreen({
      source: 'create',
      mnemonicSecretId: storeMnemonicSecret(FAKE_MNEMONIC),
    });
    await submitPin(screen);
    expect(mockAuthSetupPin).not.toHaveBeenCalled();
    expect(mockImportStandardAccount).not.toHaveBeenCalled();
    expect(navigation.navigate).not.toHaveBeenCalled();
    expect(navigation.reset).not.toHaveBeenCalled();
    expect(Alert.alert).toHaveBeenCalledWith(
      'Error',
      'Failed to setup wallet security: ' + ORPHAN_PIN_UNVERIFIABLE_MESSAGE,
      expect.any(Array)
    );
    if (failure !== 'delete refusal')
      expect(AccountSecureStorage.deletePin).not.toHaveBeenCalled();
    expect(AccountSecureStorage.clearBiometricSecret).not.toHaveBeenCalled();
    expect(navigation.emitBeforeRemove()).toBe(false);
    expect(screen.getByTestId('header-back')).toBeTruthy();
    await screen.unmount();
  });

  it('completes watch account onboarding when the PIN read takes 3000 ms', async () => {
    const { screen, navigation } = await renderScreen({
      source: 'watch',
      accounts: [
        {
          id: 'watch-account',
          type: 'watch',
          address: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAY5HFKQ',
          name: 'Watch account',
          isValid: true,
          isDuplicate: false,
        },
      ],
    });
    await enterPin(screen);
    jest.useFakeTimers();
    try {
      jest
        .mocked(AccountSecureStorage.hasPinStrict)
        .mockImplementationOnce(
          () => new Promise((resolve) => setTimeout(() => resolve(false), 3000))
        );
      const submit = fireEvent.press(screen.getByTestId('complete-setup'));
      await jest.advanceTimersByTimeAsync(3000);
      await submit;
      expect(mockAuthSetupPin).toHaveBeenCalledWith('123456', 'pin');
      expect(MultiAccountWalletService.addWatchAccount).toHaveBeenCalledTimes(
        1
      );
      expectMain(navigation);
      expect(Alert.alert).not.toHaveBeenCalledWith(
        'Error',
        expect.stringContaining(ORPHAN_PIN_UNVERIFIABLE_MESSAGE)
      );
    } finally {
      jest.useRealTimers();
      await screen.unmount();
    }
  });

  it('releases the submit when the PIN read never settles', async () => {
    const { screen, navigation } = await renderScreen({
      source: 'create',
      mnemonicSecretId: storeMnemonicSecret(FAKE_MNEMONIC),
    });
    await enterPin(screen);
    jest.useFakeTimers();
    try {
      jest
        .mocked(AccountSecureStorage.hasPinStrict)
        .mockReturnValue(new Promise<never>(() => {}));
      const submit = fireEvent.press(screen.getByTestId('complete-setup'));
      await jest.advanceTimersByTimeAsync(STRICT_READ_TIMEOUT_MS);
      await submit;
      expect(mockAuthSetupPin).not.toHaveBeenCalled();
      expect(Alert.alert).toHaveBeenCalledWith(
        'Error',
        'Failed to setup wallet security: ' + ORPHAN_PIN_UNVERIFIABLE_MESSAGE,
        expect.any(Array)
      );
      await waitFor(() =>
        expect(screen.getByTestId('header-back')).toBeTruthy()
      );
      expect(navigation.emitBeforeRemove()).toBe(false);
    } finally {
      jest.useRealTimers();
      await screen.unmount();
    }
  });

  it('keeps first-secret setup unchanged when no PIN exists', async () => {
    const { screen } = await renderScreen({
      source: 'create',
      mnemonicSecretId: storeMnemonicSecret(FAKE_MNEMONIC),
    });
    await submitPin(screen);
    expect(AccountSecureStorage.deletePin).not.toHaveBeenCalled();
    expect(
      MultiAccountWalletService.hasKeyBearingAccountStrict
    ).not.toHaveBeenCalled();
    expect(mockAuthSetupPin).toHaveBeenCalledTimes(1);
    await screen.unmount();
  });
});

describe('TASK-514: refresh before leaving security setup', () => {
  it.each(['create', 'qr', 'restore'])(
    '%s awaits refresh after setup/import',
    async (source) => {
      const events: string[] = [];
      const pending = deferred();
      mockAuthSetupPin.mockImplementation(async () => {
        events.push('setup');
      });
      mockImportStandardAccount.mockImplementation(async () => {
        events.push('import');
        return { address: 'FAKEADDRESS' };
      });
      mockRefresh.mockImplementation(() => {
        events.push('refresh');
        return pending.promise;
      });
      const secretId = storeMnemonicSecret(FAKE_MNEMONIC);
      const { screen, navigation } = await renderScreen({
        source,
        ...(source === 'create' ? { mnemonicSecretId: secretId } : {}),
        ...(source === 'qr'
          ? {
              accounts: [
                {
                  id: 'qr',
                  type: 'standard',
                  address: 'FAKEADDRESS',
                  isValid: true,
                  secretId,
                },
              ],
            }
          : {}),
      });
      navigation.navigate.mockImplementation(() => {
        events.push('navigate');
      });
      navigation.reset.mockImplementation(() => {
        events.push('navigate');
      });
      await enterPin(screen);
      await act(async () => {
        void mockCompleteOnPress.current!();
      });
      expect(mockRefresh).toHaveBeenCalledTimes(1);
      expect(events).toEqual(
        source === 'restore'
          ? ['setup', 'refresh']
          : ['setup', 'import', 'refresh']
      );
      expect(navigation.navigate).not.toHaveBeenCalled();
      expect(navigation.reset).not.toHaveBeenCalled();
      expect(navigation.emitBeforeRemove()).toBe(true);
      await act(async () => {
        pending.resolve();
      });
      expectMain(navigation);
      expect(events).toEqual(
        source === 'restore'
          ? ['setup', 'refresh', 'navigate']
          : ['setup', 'import', 'refresh', 'navigate']
      );
      await screen.unmount();
    }
  );
});

describe('TASK-522: adding an account to a wallet with no PIN', () => {
  const ADD_SUBTITLE =
    'Set a PIN to protect this wallet. Your account is added as soon as the PIN is set.';

  it('says the account is added once the PIN is set', async () => {
    const id = storeMnemonicSecret(FAKE_MNEMONIC);
    const { screen } = await renderScreen({
      mnemonicSecretId: id,
      source: 'create',
      addingAccount: true,
    });
    expect(screen.getByText(ADD_SUBTITLE)).toBeTruthy();
    await screen.unmount();
  });

  it('create: sets the PIN, then imports through the wallet store, sets the account active and resets to Home', async () => {
    const order: string[] = [];
    mockAuthSetupPin.mockImplementation(async () => {
      order.push('setup');
    });
    mockStoreImportAccount.mockImplementation(async () => {
      order.push('import');
      return { id: 'added-account-id', address: 'FAKEADDRESS' };
    });
    mockSetActiveAccount.mockImplementation(async () => {
      order.push('active');
    });
    mockRefresh.mockImplementation(async () => {
      order.push('refresh');
    });
    const id = storeMnemonicSecret(FAKE_MNEMONIC);
    const { navigation, screen } = await renderScreen({
      mnemonicSecretId: id,
      source: 'create',
      addingAccount: true,
      backupVerified: true,
    });

    await submitPin(screen);

    expect(order).toEqual(['setup', 'import', 'active', 'refresh']);
    expect(mockImportStandardAccount).not.toHaveBeenCalled();
    expect(mockStoreImportAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        mnemonic: FAKE_MNEMONIC,
        backupVerified: true,
        // TASK-586: the next free number after the wallet's two accounts.
        label: 'Account 3',
      })
    );
    expect(mockSetActiveAccount).toHaveBeenCalledWith('added-account-id');
    expect(getAccountSecret(id)).toBeUndefined();
    expect(navigation.navigate).not.toHaveBeenCalled();
    expect(navigation.reset).toHaveBeenCalledWith({
      index: 0,
      routes: [{ name: 'Main', params: { screen: 'Home' } }],
    });
    expect(Alert.alert).toHaveBeenCalledWith(
      'Success',
      'New account created successfully!'
    );
    await screen.unmount();
  });

  it('mnemonic: keeps the typed name and phraseTyped, does not change the active account', async () => {
    const id = storeMnemonicSecret(FAKE_MNEMONIC);
    const { navigation, screen } = await renderScreen({
      mnemonicSecretId: id,
      source: 'mnemonic',
      addingAccount: true,
      accountLabel: 'Savings',
      phraseTyped: true,
    });

    await submitPin(screen);

    expect(mockStoreImportAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        mnemonic: FAKE_MNEMONIC,
        label: 'Savings',
        backupVerified: true,
      })
    );
    expect(mockSetActiveAccount).not.toHaveBeenCalled();
    expect(navigation.reset).toHaveBeenCalledWith({
      index: 0,
      routes: [{ name: 'Main', params: { screen: 'Home' } }],
    });
    expect(Alert.alert).toHaveBeenCalledWith(
      'Success',
      'Account imported successfully!'
    );
    await screen.unmount();
  });

  it('mnemonic: an unnamed account gets the import screen default label', async () => {
    const id = storeMnemonicSecret(FAKE_MNEMONIC);
    const { screen } = await renderScreen({
      mnemonicSecretId: id,
      source: 'mnemonic',
      addingAccount: true,
    });

    await submitPin(screen);

    expect(mockStoreImportAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        label: `Imported Account ${new Date().toLocaleDateString()}`,
      })
    );
    await screen.unmount();
  });

  it.each(['create', 'mnemonic', 'qr'])(
    '%s: a PIN found at submit refuses; no heal, no PIN set, nothing imported',
    async (source) => {
      jest.mocked(AccountSecureStorage.hasPinStrict).mockResolvedValue(true);
      const secretId = storeMnemonicSecret(FAKE_MNEMONIC);
      const { navigation, screen } = await renderScreen({
        source,
        addingAccount: true,
        mnemonicSecretId: source === 'qr' ? undefined : secretId,
        ...(source === 'qr'
          ? {
              accounts: [
                {
                  id: 'qr',
                  type: 'standard',
                  address: 'FAKEADDRESS',
                  isValid: true,
                  secretId,
                },
              ],
            }
          : {}),
      });

      await submitPin(screen);

      expect(Alert.alert).toHaveBeenCalledWith(
        'Error',
        'A PIN is already set. Go back and add the account again.'
      );
      expect(AccountSecureStorage.deletePin).not.toHaveBeenCalled();
      expect(
        MultiAccountWalletService.hasKeyBearingAccountStrict
      ).not.toHaveBeenCalled();
      expect(mockAuthSetupPin).not.toHaveBeenCalled();
      expect(mockStoreImportAccount).not.toHaveBeenCalled();
      expect(mockImportStandardAccount).not.toHaveBeenCalled();
      expect(navigation.reset).not.toHaveBeenCalled();
      expect(navigation.navigate).not.toHaveBeenCalled();
      await screen.unmount();
    }
  );

  it('a PIN read that fails at submit refuses and stores nothing', async () => {
    jest
      .mocked(AccountSecureStorage.hasPinStrict)
      .mockRejectedValue(new Error('keychain unavailable'));
    const id = storeMnemonicSecret(FAKE_MNEMONIC);
    const { navigation, screen } = await renderScreen({
      mnemonicSecretId: id,
      source: 'create',
      addingAccount: true,
    });

    await submitPin(screen);

    expect(Alert.alert).toHaveBeenCalledWith(
      'Error',
      expect.stringContaining(ORPHAN_PIN_UNVERIFIABLE_MESSAGE),
      expect.any(Array)
    );
    expect(AccountSecureStorage.deletePin).not.toHaveBeenCalled();
    expect(mockAuthSetupPin).not.toHaveBeenCalled();
    expect(mockStoreImportAccount).not.toHaveBeenCalled();
    expect(navigation.reset).not.toHaveBeenCalled();
    await screen.unmount();
  });

  it('qr: imports the scanned accounts after the PIN and resets to Home', async () => {
    const secretId = storeMnemonicSecret(FAKE_MNEMONIC);
    const { navigation, screen } = await renderScreen({
      source: 'qr',
      addingAccount: true,
      accounts: [
        {
          id: 'qr',
          type: 'standard',
          address: 'FAKEADDRESS',
          isValid: true,
          secretId,
        },
      ],
    });

    await submitPin(screen);

    expect(mockAuthSetupPin).toHaveBeenCalledTimes(1);
    expect(mockImportStandardAccount).toHaveBeenCalledTimes(1);
    expect(navigation.navigate).not.toHaveBeenCalled();
    expect(navigation.reset).toHaveBeenCalledWith({
      index: 0,
      routes: [{ name: 'Main', params: { screen: 'Home' } }],
    });
    await screen.unmount();
  });

  it.each(['create', 'mnemonic'])(
    '%s: an import failure after the PIN is set says so, stays, and a retry adds the account',
    async (source) => {
      mockStoreImportAccount.mockRejectedValueOnce(
        new Error('Account already exists in wallet')
      );
      const id = storeMnemonicSecret(FAKE_MNEMONIC);
      const { navigation, screen } = await renderScreen({
        mnemonicSecretId: id,
        source,
        addingAccount: true,
      });

      await submitPin(screen);

      expect(mockAuthSetupPin).toHaveBeenCalledTimes(1);
      if (source === 'create')
        expect(Alert.alert).toHaveBeenCalledWith(
          'Error',
          'Your PIN is set, but the account was not added. Your recovery phrase is still available.',
          expect.any(Array)
        );
      else
        expect(Alert.alert).toHaveBeenCalledWith(
          'Error',
          'Your PIN is set, but the account was not added: Account already exists in wallet'
        );
      expect(Alert.alert).not.toHaveBeenCalledWith(
        'Error',
        expect.stringContaining('Failed to setup wallet security')
      );
      expect(navigation.reset).not.toHaveBeenCalled();
      expect(navigation.navigate).not.toHaveBeenCalled();
      expect(navigation.goBack).not.toHaveBeenCalled();
      expect(getAccountSecret(id)?.mnemonic).toBe(FAKE_MNEMONIC);

      // The committed-PIN retry: no second setup, the account is added.
      await fireEvent.press(screen.getByTestId('complete-setup'));
      expect(mockAuthSetupPin).toHaveBeenCalledTimes(1);
      expect(mockStoreImportAccount).toHaveBeenCalledTimes(2);
      expect(navigation.reset).toHaveBeenCalledWith({
        index: 0,
        routes: [{ name: 'Main', params: { screen: 'Home' } }],
      });
      await screen.unmount();
    }
  );

  it('a failure before the PIN is set keeps the setup failure text', async () => {
    mockAuthSetupPin.mockRejectedValueOnce(new Error('setup boom'));
    const id = storeMnemonicSecret(FAKE_MNEMONIC);
    const { screen } = await renderScreen({
      mnemonicSecretId: id,
      source: 'mnemonic',
      addingAccount: true,
    });

    await submitPin(screen);

    expect(Alert.alert).toHaveBeenCalledWith(
      'Error',
      'Failed to setup wallet security: setup boom'
    );
    expect(mockStoreImportAccount).not.toHaveBeenCalled();
    await screen.unmount();
  });

  it('back before submit stores nothing and releases the phrase', async () => {
    const id = storeMnemonicSecret(FAKE_MNEMONIC);
    const { navigation, screen } = await renderScreen({
      mnemonicSecretId: id,
      source: 'create',
      addingAccount: true,
    });

    await fireEvent.press(screen.getByTestId('header-back'));
    expect(navigation.goBack).toHaveBeenCalledTimes(1);
    await screen.unmount();

    expect(getAccountSecret(id)).toBeUndefined();
    expect(mockAuthSetupPin).not.toHaveBeenCalled();
    expect(mockStoreImportAccount).not.toHaveBeenCalled();
    expect(mockImportStandardAccount).not.toHaveBeenCalled();
  });
});

// TASK-522 fold-in: a QR upgrade of a watch account (the preview marks it
// `isUpgrade`) on a wallet with no PIN now reaches SecuritySetup. As the
// preview's direct import does, the watch entry is deleted first, then the
// full account imported; otherwise the import meets the duplicate check
// (MultiAccountWalletService.importStandardAccount: "Account already exists").
describe('TASK-522: a QR watch-to-full upgrade through PIN setup', () => {
  const ADDRESS = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAY5HFKQ';
  const readWalletStrict = jest.mocked(
    MultiAccountWalletService.readWalletStrict
  );
  let watchListed: boolean;

  beforeEach(() => {
    watchListed = true;
    readWalletStrict.mockReset().mockResolvedValue({
      accounts: [{ id: 'unrelated', address: 'C'.repeat(58) }],
    } as Wallet);
    mockDeleteAccount.mockReset().mockImplementation(async () => {
      if (!watchListed) throw new AccountDeletionPreconditionError();
      watchListed = false;
    });
    mockImportStandardAccount.mockImplementation(async () => {
      if (watchListed) throw new Error('Account already exists in wallet');
      return { address: ADDRESS };
    });
  });

  function upgradeAccount(secretId: string): ScannedAccount {
    return {
      id: 'qr-upgrade',
      type: 'standard',
      address: ADDRESS,
      name: 'Upgraded',
      secretId,
      isValid: true,
      isDuplicate: true,
      isUpgrade: true,
      existingAccountId: 'watch-id',
    };
  }

  it('deletes the watch entry, then imports the full account', async () => {
    const secretId = storeMnemonicSecret(FAKE_MNEMONIC);
    const { navigation, screen } = await renderScreen({
      source: 'qr',
      addingAccount: true,
      accounts: [upgradeAccount(secretId)],
    });

    await submitPin(screen);

    expect(mockAuthSetupPin).toHaveBeenCalledTimes(1);
    expect(mockDeleteAccount).toHaveBeenCalledTimes(1);
    expect(mockDeleteAccount).toHaveBeenCalledWith('watch-id', {
      address: ADDRESS,
      type: 'watch',
      keyless: true,
    });
    expect(mockImportStandardAccount).toHaveBeenCalledTimes(1);
    expect(mockDeleteAccount.mock.invocationCallOrder[0]).toBeLessThan(
      mockImportStandardAccount.mock.invocationCallOrder[0]
    );
    await expect(
      mockImportStandardAccount.mock.results[0].value
    ).resolves.toEqual({ address: ADDRESS });
    expect(Alert.alert).not.toHaveBeenCalledWith(
      'Import Warning',
      expect.anything()
    );
    expect(getAccountSecret(secretId)).toBeUndefined();
    expect(navigation.reset).toHaveBeenCalledTimes(1);
    await screen.unmount();
  });

  it('retries the import after confirming the watch entry is gone', async () => {
    mockImportStandardAccount.mockRejectedValueOnce(
      new Error('keychain write failed')
    );
    const { navigation, screen } = await renderScreen({
      source: 'qr',
      addingAccount: true,
      accounts: [upgradeAccount(storeMnemonicSecret(FAKE_MNEMONIC))],
    });

    await submitPin(screen);

    expect(watchListed).toBe(false);
    expect(Alert.alert).toHaveBeenCalledWith(
      'Error',
      'Your PIN is set, but the account was not added: No accounts were imported'
    );
    expect(navigation.reset).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByTestId('complete-setup'));

    expect(mockAuthSetupPin).toHaveBeenCalledTimes(1);
    expect(mockDeleteAccount).toHaveBeenCalledTimes(2);
    expect(readWalletStrict).toHaveBeenCalledTimes(1);
    expect(mockImportStandardAccount).toHaveBeenCalledTimes(2);
    expect(navigation.reset).toHaveBeenCalledWith({
      index: 0,
      routes: [{ name: 'Main', params: { screen: 'Home' } }],
    });
    await screen.unmount();
  });

  it('retries both watch deletes when two upgrades fail', async () => {
    const other = {
      ...upgradeAccount(storeMnemonicSecret(FAKE_MNEMONIC)),
      id: 'other-upgrade',
      existingAccountId: 'other-watch',
      address: 'B'.repeat(58),
      name: 'Other',
    };
    mockDeleteAccount
      .mockRejectedValueOnce(new Error('delete failed'))
      .mockResolvedValueOnce(undefined); // The other watch entry was deleted.
    mockImportStandardAccount.mockRejectedValueOnce(
      new Error('keychain write failed')
    );
    const { navigation, screen } = await renderScreen({
      source: 'qr',
      addingAccount: true,
      accounts: [upgradeAccount(storeMnemonicSecret(FAKE_MNEMONIC)), other],
    });

    await submitPin(screen);

    expect(mockImportStandardAccount).toHaveBeenCalledTimes(1);
    expect(mockImportStandardAccount).toHaveBeenCalledWith(
      expect.objectContaining({ label: 'Other' })
    );
    expect(navigation.reset).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByTestId('complete-setup'));

    expect(mockDeleteAccount.mock.calls.map(([id]) => id)).toEqual([
      'watch-id',
      'other-watch',
      'watch-id',
      'other-watch',
    ]);
    expect(readWalletStrict).toHaveBeenCalledTimes(1);
    expect(mockDeleteAccount.mock.invocationCallOrder[2]).toBeLessThan(
      mockImportStandardAccount.mock.invocationCallOrder[1]
    );
    expect(mockImportStandardAccount).toHaveBeenCalledTimes(3);
    expect(navigation.reset).toHaveBeenCalledWith({
      index: 0,
      routes: [{ name: 'Main', params: { screen: 'Home' } }],
    });
    await screen.unmount();
  });

  it('refuses the upgrade when the watch ID still exists at another address', async () => {
    mockDeleteAccount.mockRejectedValueOnce(
      new AccountDeletionPreconditionError()
    );
    readWalletStrict.mockResolvedValueOnce({
      accounts: [{ id: 'watch-id', address: 'B'.repeat(58) }],
    } as Wallet);
    const { screen, navigation } = await renderScreen({
      source: 'qr',
      addingAccount: true,
      accounts: [upgradeAccount(storeMnemonicSecret(FAKE_MNEMONIC))],
    });

    await submitPin(screen);

    expect(readWalletStrict).toHaveBeenCalledTimes(1);
    expect(mockImportStandardAccount).not.toHaveBeenCalled();
    expect(Alert.alert).toHaveBeenCalledWith(
      'Error',
      'Your PIN is set, but the account was not added: No accounts were imported'
    );
    expect(navigation.reset).not.toHaveBeenCalled();
    await screen.unmount();
  });

  it('stays in setup when the only watch upgrade fails to delete', async () => {
    mockDeleteAccount.mockRejectedValue(new Error('delete failed'));
    const secretId = storeMnemonicSecret(FAKE_MNEMONIC);
    const { screen, navigation } = await renderScreen({
      source: 'qr',
      addingAccount: true,
      accounts: [upgradeAccount(secretId)],
    });

    await submitPin(screen);

    expect(mockImportStandardAccount).not.toHaveBeenCalled();
    expect(Alert.alert).toHaveBeenCalledWith(
      'Error',
      'Your PIN is set, but the account was not added: No accounts were imported'
    );
    expect(navigation.reset).not.toHaveBeenCalled();
    expect(navigation.navigate).not.toHaveBeenCalled();
    await screen.unmount();
  });

  it('an account that is not an upgrade deletes nothing', async () => {
    watchListed = false;
    const secretId = storeMnemonicSecret(FAKE_MNEMONIC);
    const { screen } = await renderScreen({
      source: 'qr',
      accounts: [
        {
          ...upgradeAccount(secretId),
          isDuplicate: false,
          isUpgrade: false,
          existingAccountId: undefined,
        },
      ],
    });

    await submitPin(screen);

    expect(mockDeleteAccount).not.toHaveBeenCalled();
    expect(mockImportStandardAccount).toHaveBeenCalledTimes(1);
    await screen.unmount();
  });
});

describe('SecuritySetupScreen — found accounts need the existing PIN', () => {
  const STEP_COPY =
    /already has a PIN, and accounts found on this device can only be opened with it/;

  function foundKeyNeedsPin() {
    jest.mocked(AccountSecureStorage.hasPinStrict).mockResolvedValue(true);
    jest
      .mocked(AccountSecureStorage.hasPinWrappedQuarantinedKeyStrict)
      .mockResolvedValue(true);
  }

  function expectNothingStored() {
    expect(mockAuthSetupPin).not.toHaveBeenCalled();
    expect(AccountSecureStorage.deletePin).not.toHaveBeenCalled();
    expect(AccountSecureStorage.clearBiometricSecret).not.toHaveBeenCalled();
    expect(AccountSecureStorage.setBiometricEnabled).not.toHaveBeenCalled();
    expect(AccountSecureStorage.setBiometricSecret).not.toHaveBeenCalled();
  }

  async function submitExisting(
    screen: Awaited<ReturnType<typeof render>>,
    value: string,
    placeholder = 'Enter PIN'
  ) {
    await fireEvent.changeText(screen.getByPlaceholderText(placeholder), value);
    await fireEvent.press(screen.getByTestId('complete-setup'));
  }

  it('asks for the existing PIN, verifies it and imports without setting a new one', async () => {
    foundKeyNeedsPin();
    jest.mocked(AccountSecureStorage.verifyPin).mockResolvedValue(true);
    const id = storeMnemonicSecret(FAKE_MNEMONIC);
    const { screen, navigation } = await renderScreen({
      mnemonicSecretId: id,
      source: 'create',
      backupVerified: true,
    });

    expect(await screen.findByText(STEP_COPY)).toBeTruthy();
    expect(screen.queryByPlaceholderText('Confirm PIN')).toBeNull();

    await submitExisting(screen, '246810');

    expect(AccountSecureStorage.verifyPin).toHaveBeenCalledTimes(1);
    expect(AccountSecureStorage.verifyPin).toHaveBeenCalledWith('246810');
    expectNothingStored();
    expect(reconcileCrossStoreHalfState).not.toHaveBeenCalled();
    expect(mockImportStandardAccount).toHaveBeenCalledTimes(1);
    expect(mockImportStandardAccount).toHaveBeenCalledWith(
      expect.objectContaining({ mnemonic: FAKE_MNEMONIC })
    );
    expect(getAccountSecret(id)).toBeUndefined();
    expect(navigation.reset).toHaveBeenCalledWith(MAIN_RESET);
    await screen.unmount();
  });

  it('a wrong existing PIN stores nothing, and the right one then imports', async () => {
    foundKeyNeedsPin();
    const id = storeMnemonicSecret(FAKE_MNEMONIC);
    const { screen, navigation } = await renderScreen({
      mnemonicSecretId: id,
      source: 'mnemonic',
    });
    await screen.findByText(STEP_COPY);

    await submitExisting(screen, '111111');

    expect(Alert.alert).toHaveBeenCalledWith(
      'Incorrect PIN',
      "That isn't this device's PIN. Try again."
    );
    expectNothingStored();
    expect(mockImportStandardAccount).not.toHaveBeenCalled();
    expect(navigation.navigate).not.toHaveBeenCalled();
    expect(navigation.reset).not.toHaveBeenCalled();
    expect(getAccountSecret(id)?.mnemonic).toBe(FAKE_MNEMONIC);

    jest.mocked(AccountSecureStorage.verifyPin).mockResolvedValue(true);
    await submitExisting(screen, '246810');

    expect(AccountSecureStorage.verifyPin).toHaveBeenCalledTimes(2);
    expect(AccountSecureStorage.verifyPin).toHaveBeenLastCalledWith('246810');
    expectNothingStored();
    expect(mockImportStandardAccount).toHaveBeenCalledTimes(1);
    expect(navigation.reset).toHaveBeenCalledWith(MAIN_RESET);
    await screen.unmount();
  });

  it.each([
    [
      'pin',
      'Enter PIN',
      '246810',
      "Couldn't Check Your PIN",
      "Couldn't read the stored PIN. Try again in a moment.",
      'Incorrect PIN',
    ],
    [
      'passphrase',
      'Enter passphrase',
      'fake passphrase not real',
      "Couldn't Check Your Passphrase",
      "Couldn't read the stored passphrase. Try again in a moment.",
      'Incorrect passphrase',
    ],
  ] as const)(
    'an existing %s that could not be read is not a wrong one, and the throttle is not read',
    async (kind, placeholder, entry, title, text, incorrect) => {
      foundKeyNeedsPin();
      jest
        .mocked(AccountSecureStorage.getCredentialSource)
        .mockResolvedValue(kind);
      const checkPin = jest
        .spyOn(AccountSecureStorage, 'checkPin')
        .mockResolvedValue('unreadable');
      const { screen, navigation } = await renderScreen({
        mnemonicSecretId: storeMnemonicSecret(FAKE_MNEMONIC),
        source: 'create',
      });
      await screen.findByText(/already has a/);

      for (let i = 0; i < 5; i++) {
        await submitExisting(screen, entry, placeholder);
        expect(screen.getByPlaceholderText(placeholder).props.value).toBe('');
      }
      expect(jest.mocked(Alert.alert).mock.calls).toEqual(
        Array(5).fill([title, text])
      );
      expect(AccountSecureStorage.getPinThrottleState).not.toHaveBeenCalled();
      expectNothingStored();
      expect(mockImportStandardAccount).not.toHaveBeenCalled();

      checkPin.mockResolvedValue('refused');
      await submitExisting(screen, entry, placeholder);
      expect(Alert.alert).toHaveBeenLastCalledWith(
        incorrect,
        expect.any(String)
      );
      checkPin.mockResolvedValue('verified');
      await submitExisting(screen, entry, placeholder);
      expect(navigation.reset).toHaveBeenCalledWith(MAIN_RESET);
      await screen.unmount();
    }
  );

  it('a locked-out PIN says so and stores nothing', async () => {
    foundKeyNeedsPin();
    jest.mocked(AccountSecureStorage.getPinThrottleState).mockResolvedValue({
      lockedUntil: Date.now() + 60_000,
      attemptsRemaining: 0,
    });
    const { screen, navigation } = await renderScreen({
      mnemonicSecretId: storeMnemonicSecret(FAKE_MNEMONIC),
      source: 'create',
    });
    await screen.findByText(STEP_COPY);

    await submitExisting(screen, '246810');

    expect(Alert.alert).toHaveBeenCalledWith(
      'Too Many Attempts',
      'Too many failed attempts. Please try again later.'
    );
    expectNothingStored();
    expect(mockImportStandardAccount).not.toHaveBeenCalled();
    expect(navigation.navigate).not.toHaveBeenCalled();
    expect(navigation.reset).not.toHaveBeenCalled();
    await screen.unmount();
  });

  it('asks for the existing passphrase when the credential is a passphrase', async () => {
    foundKeyNeedsPin();
    jest
      .mocked(AccountSecureStorage.getCredentialSource)
      .mockResolvedValue('passphrase');
    jest.mocked(AccountSecureStorage.verifyPin).mockResolvedValue(true);
    const { screen, navigation } = await renderScreen({
      mnemonicSecretId: storeMnemonicSecret(FAKE_MNEMONIC),
      source: 'create',
    });

    expect(
      await screen.findByText(
        /already has a passphrase, and accounts found on this device/
      )
    ).toBeTruthy();
    expect(screen.queryByPlaceholderText('Confirm passphrase')).toBeNull();

    await submitExisting(
      screen,
      'fake passphrase not real',
      'Enter passphrase'
    );

    expect(AccountSecureStorage.verifyPin).toHaveBeenCalledWith(
      'fake passphrase not real'
    );
    expectNothingStored();
    expect(mockImportStandardAccount).toHaveBeenCalledTimes(1);
    expect(navigation.reset).toHaveBeenCalledWith(MAIN_RESET);
    await screen.unmount();
  });

  it('a found key met at a new-PIN submit switches to the existing-PIN step', async () => {
    jest.mocked(AccountSecureStorage.hasPinStrict).mockResolvedValue(true);
    // Not found at mount; found by the orphan check at submit.
    jest
      .mocked(AccountSecureStorage.hasPinWrappedQuarantinedKeyStrict)
      .mockResolvedValueOnce(false)
      .mockResolvedValue(true);
    const id = storeMnemonicSecret(FAKE_MNEMONIC);
    const { screen, navigation } = await renderScreen({
      mnemonicSecretId: id,
      source: 'create',
    });

    await submitPin(screen, '654321');

    expect(Alert.alert).toHaveBeenCalledWith(
      'Existing PIN needed',
      expect.stringMatching(STEP_COPY)
    );
    expectNothingStored();
    expect(mockImportStandardAccount).not.toHaveBeenCalled();
    expect(navigation.navigate).not.toHaveBeenCalled();
    expect(navigation.reset).not.toHaveBeenCalled();
    expect(screen.getByText(STEP_COPY)).toBeTruthy();
    expect(screen.queryByPlaceholderText('Confirm PIN')).toBeNull();

    jest.mocked(AccountSecureStorage.verifyPin).mockResolvedValue(true);
    await submitExisting(screen, '246810');

    expect(AccountSecureStorage.verifyPin).toHaveBeenCalledWith('246810');
    expectNothingStored();
    expect(mockImportStandardAccount).toHaveBeenCalledTimes(1);
    expect(getAccountSecret(id)).toBeUndefined();
    expect(navigation.reset).toHaveBeenCalledWith(MAIN_RESET);
    await screen.unmount();
  });

  it('a found key met by the PIN setup itself switches to the existing-PIN step', async () => {
    mockAuthSetupPin.mockRejectedValueOnce(new FoundKeyNeedsPinError());
    const id = storeMnemonicSecret(FAKE_MNEMONIC);
    const { screen, navigation } = await renderScreen({
      mnemonicSecretId: id,
      source: 'create',
    });

    await submitPin(screen, '654321');

    expect(mockAuthSetupPin).toHaveBeenCalledTimes(1);
    expect(Alert.alert).toHaveBeenCalledTimes(1);
    expect(Alert.alert).toHaveBeenCalledWith(
      'Existing PIN needed',
      expect.stringMatching(STEP_COPY)
    );
    expect(AccountSecureStorage.setBiometricEnabled).not.toHaveBeenCalled();
    expect(mockImportStandardAccount).not.toHaveBeenCalled();
    expect(navigation.navigate).not.toHaveBeenCalled();
    expect(navigation.reset).not.toHaveBeenCalled();
    expect(screen.getByText(STEP_COPY)).toBeTruthy();
    expect(screen.queryByPlaceholderText('Confirm PIN')).toBeNull();

    jest.mocked(AccountSecureStorage.verifyPin).mockResolvedValue(true);
    await submitExisting(screen, '246810');

    expect(AccountSecureStorage.verifyPin).toHaveBeenCalledWith('246810');
    expect(mockAuthSetupPin).toHaveBeenCalledTimes(1);
    expect(mockImportStandardAccount).toHaveBeenCalledTimes(1);
    expect(getAccountSecret(id)).toBeUndefined();
    expect(navigation.reset).toHaveBeenCalledWith(MAIN_RESET);
    await screen.unmount();
  });

  it('offers restore from a backup file for a forgotten PIN', async () => {
    foundKeyNeedsPin();
    const { screen, navigation } = await renderScreen({
      mnemonicSecretId: storeMnemonicSecret(FAKE_MNEMONIC),
      source: 'create',
    });
    await screen.findByText(STEP_COPY);

    await fireEvent.press(screen.getByText(/restore from a backup file/));

    expect(navigation.navigate).toHaveBeenCalledWith('RestoreWallet', {
      isOnboarding: true,
    });
    expectNothingStored();
    await screen.unmount();
  });

  it("words the I don't know it confirm for a passphrase", async () => {
    foundKeyNeedsPin();
    jest
      .mocked(AccountSecureStorage.getCredentialSource)
      .mockResolvedValue('passphrase');
    const { screen } = await renderScreen({
      mnemonicSecretId: storeMnemonicSecret(FAKE_MNEMONIC),
      source: 'create',
    });
    await screen.findByText(/already has a passphrase/);

    await fireEvent.press(screen.getByText("I don't know it"));

    expect(Alert.alert).toHaveBeenCalledWith(
      'Set a new passphrase?',
      "Accounts found on this device can only be opened with this device's current passphrase. If you set a new passphrase, they won't open in this app, even if you remember the old passphrase later. Recover them from their recovery phrase or a backup instead.",
      [
        { text: 'Cancel', style: 'cancel' },
        expect.objectContaining({
          text: 'Set a new passphrase',
          style: 'destructive',
        }),
      ]
    );
    expect(
      AccountSecureStorage.removeCredentialForForgottenPin
    ).not.toHaveBeenCalled();
    await screen.unmount();
  });

  it('a refused removal keeps the existing-PIN step', async () => {
    foundKeyNeedsPin();
    jest
      .mocked(MultiAccountWalletService.hasKeyBearingAccountStrict)
      .mockResolvedValue(true);
    const { screen } = await renderScreen({
      mnemonicSecretId: storeMnemonicSecret(FAKE_MNEMONIC),
      source: 'create',
    });
    await screen.findByText(STEP_COPY);
    await fireEvent.press(screen.getByText("I don't know it"));
    const buttons = jest.mocked(Alert.alert).mock.calls[0][2]!;
    await act(async () => {
      await buttons[1].onPress?.();
    });

    expect(
      AccountSecureStorage.removeCredentialForForgottenPin
    ).not.toHaveBeenCalled();
    expect(Alert.alert).toHaveBeenLastCalledWith(
      'Error',
      "Nothing was changed. The PIN can't be removed on this device. Enter the existing PIN to continue, or recover the accounts from their recovery phrase or a backup."
    );
    expect(screen.getByText(STEP_COPY)).toBeTruthy();
    expectNothingStored();
    await screen.unmount();
  });

  it('keeps new-PIN setup when the found-key check fails', async () => {
    jest.mocked(AccountSecureStorage.hasPinStrict).mockResolvedValue(true);
    jest
      .mocked(AccountSecureStorage.hasPinWrappedQuarantinedKeyStrict)
      .mockRejectedValue(new Error('private details'));
    const { screen } = await renderScreen({
      mnemonicSecretId: storeMnemonicSecret(FAKE_MNEMONIC),
      source: 'create',
    });
    await waitFor(() =>
      expect(
        AccountSecureStorage.hasPinWrappedQuarantinedKeyStrict
      ).toHaveBeenCalled()
    );
    expect(screen.getByPlaceholderText('Confirm PIN')).toBeTruthy();
    expect(screen.queryByText(STEP_COPY)).toBeNull();
    await screen.unmount();
  });

  it('never asks for an existing PIN while adding an account', async () => {
    foundKeyNeedsPin();
    const { screen } = await renderScreen({
      mnemonicSecretId: storeMnemonicSecret(FAKE_MNEMONIC),
      source: 'create',
      addingAccount: true,
    });
    await act(async () => {});
    expect(
      AccountSecureStorage.hasPinWrappedQuarantinedKeyStrict
    ).not.toHaveBeenCalled();
    expect(screen.queryByText(STEP_COPY)).toBeNull();
    expect(screen.getByPlaceholderText('Confirm PIN')).toBeTruthy();
    await screen.unmount();
  });
});

describe('SecuritySetupScreen: a phrase whose accounts were resolved', () => {
  const RESOLUTION = { decision: { kind: 'ask', couldNotCheck: false } };

  beforeEach(() => {
    mockPeekResolution.mockReturnValue(RESOLUTION);
    mockImportResolved.mockResolvedValue({
      added: [
        { kind: 'standard', address: 'A' },
        { kind: 'post-quantum', address: 'F' },
      ],
      alreadyPresent: [],
    });
  });

  it('onboarding: imports the chosen plan after the PIN is set, through the service', async () => {
    const order: string[] = [];
    mockAuthSetupPin.mockImplementation(async () => {
      order.push('setup');
    });
    mockImportResolved.mockImplementation(async () => {
      order.push('import');
      return {
        added: [{ kind: 'standard', address: 'A' }],
        alreadyPresent: [],
      };
    });
    const id = storeMnemonicSecret(FAKE_MNEMONIC);
    const { navigation, screen } = await renderScreen({
      mnemonicSecretId: id,
      source: 'mnemonic',
      phraseTyped: true,
      postQuantumPlan: 'both',
    });

    await submitPin(screen);

    expect(order).toEqual(['setup', 'import']);
    expect(mockPeekResolution).toHaveBeenCalledWith(id);
    const input = mockImportResolved.mock.calls[0][0];
    expect(input).toMatchObject({
      plan: 'both',
      mnemonic: FAKE_MNEMONIC,
      label: 'Main Account',
      backupVerified: true,
      resolution: RESOLUTION,
    });
    expect(mockImportStandardAccount).not.toHaveBeenCalled();
    await input.importers.importStandard({ mnemonic: 'x' });
    expect(mockImportStandardAccount).toHaveBeenCalledWith({ mnemonic: 'x' });
    expect(getAccountSecret(id)).toBeUndefined();
    expect(mockDropResolution).toHaveBeenCalledWith(id);
    expect(navigation.reset).toHaveBeenCalledWith(MAIN_RESET);
    await screen.unmount();
  });

  it('a failed import keeps the resolved facts for a retry', async () => {
    mockImportResolved.mockRejectedValueOnce(new Error('import boom'));
    const id = storeMnemonicSecret(FAKE_MNEMONIC);
    const { screen } = await renderScreen({
      mnemonicSecretId: id,
      source: 'mnemonic',
      postQuantumPlan: 'both',
    });
    await submitPin(screen);
    expect(mockDropResolution).not.toHaveBeenCalled();
    expect(getAccountSecret(id)).toBeDefined();
    await screen.unmount();
    expect(mockDropResolution).toHaveBeenCalledWith(id);
  });

  it('adding an account: imports through the wallet store', async () => {
    const id = storeMnemonicSecret(FAKE_MNEMONIC);
    const { screen } = await renderScreen({
      mnemonicSecretId: id,
      source: 'mnemonic',
      addingAccount: true,
      postQuantumPlan: 'post-quantum',
    });

    await submitPin(screen);

    const input = mockImportResolved.mock.calls[0][0];
    expect(input.plan).toBe('post-quantum');
    expect(input.backupVerified).toBe(false);
    await input.importers.importStandard({ mnemonic: 'x' });
    expect(mockStoreImportAccount).toHaveBeenCalledWith({ mnemonic: 'x' });
    expect(Alert.alert).toHaveBeenCalledWith(
      'Success',
      'Account imported successfully!'
    );
    await screen.unmount();
  });

  it('a partial import says the post-quantum account was not added', async () => {
    mockImportResolved.mockResolvedValue({
      added: [{ kind: 'standard', address: 'A' }],
      alreadyPresent: [],
      postQuantumFailed: 'no support',
    });
    const id = storeMnemonicSecret(FAKE_MNEMONIC);
    const { screen } = await renderScreen({
      mnemonicSecretId: id,
      source: 'mnemonic',
      addingAccount: true,
      postQuantumPlan: 'both',
    });

    await submitPin(screen);

    expect(Alert.alert).toHaveBeenCalledWith(
      'Account partly added',
      'Your standard account was added, but the post-quantum account was not: no support'
    );
    await screen.unmount();
  });

  it('without a plan the phrase is imported as today', async () => {
    const id = storeMnemonicSecret(FAKE_MNEMONIC);
    const { screen } = await renderScreen({
      mnemonicSecretId: id,
      source: 'mnemonic',
    });
    await submitPin(screen);
    expect(mockImportResolved).not.toHaveBeenCalled();
    expect(mockImportStandardAccount).toHaveBeenCalledTimes(1);
    await screen.unmount();
  });
});

describe('create retry retains the verified draft', () => {
  it.each([false, true])(
    'import failure offers Retry with the same phrase (adding: %s)',
    async (addingAccount) => {
      const importer = addingAccount
        ? mockStoreImportAccount
        : mockImportStandardAccount;
      importer.mockRejectedValueOnce(new Error('write failed'));
      const id = storeMnemonicSecret(FAKE_MNEMONIC);
      const { screen } = await renderScreen({
        source: 'create',
        addingAccount,
        backupVerified: true,
        mnemonicSecretId: id,
      });
      await submitPin(screen);
      expect(getAccountSecret(id)?.mnemonic).toBe(FAKE_MNEMONIC);
      const retry = (Alert.alert as jest.Mock).mock.calls
        .at(-1)[2]
        ?.find((b: any) => b.text === 'Retry');
      expect(retry).toBeDefined();
      await act(async () => {
        retry.onPress();
        retry.onPress();
      });
      expect(importer).toHaveBeenCalledTimes(2);
      expect(importer).toHaveBeenLastCalledWith(
        expect.objectContaining({
          mnemonic: FAKE_MNEMONIC,
          backupVerified: true,
        })
      );
      expect(mockAuthSetupPin).toHaveBeenCalledTimes(1);
    }
  );
  it.each([false, true])(
    'refresh failure retries finalization without importing twice (adding: %s)',
    async (addingAccount) => {
      mockRefresh.mockRejectedValueOnce(new Error('refresh failed'));
      const id = storeMnemonicSecret(FAKE_MNEMONIC);
      const { screen } = await renderScreen({
        source: 'create',
        addingAccount,
        backupVerified: true,
        mnemonicSecretId: id,
      });
      await submitPin(screen);
      const retry = (Alert.alert as jest.Mock).mock.calls
        .at(-1)[2]
        ?.find((b: any) => b.text === 'Retry');
      expect(retry).toBeDefined();
      await act(async () => retry.onPress());
      expect(
        addingAccount ? mockStoreImportAccount : mockImportStandardAccount
      ).toHaveBeenCalledTimes(1);
      expect(mockRefresh).toHaveBeenCalledTimes(2);
    }
  );
});

it.each(['new', 'pin', 'passphrase'] as const)(
  'protects the %s setup fields',
  async (kind) => {
    const input = jest
      .spyOn(
        jest.requireMock<typeof import('@/components/common/GlassInput')>(
          '@/components/common/GlassInput'
        ),
        'GlassInput'
      )
      .mockImplementation(
        jest.requireActual('@/components/common/GlassInput').GlassInput
      );
    try {
      if (kind !== 'new') {
        jest.mocked(AccountSecureStorage.hasPinStrict).mockResolvedValue(true);
        jest
          .mocked(AccountSecureStorage.hasPinWrappedQuarantinedKeyStrict)
          .mockResolvedValue(true);
        jest
          .mocked(AccountSecureStorage.getCredentialSource)
          .mockResolvedValue(kind);
      }
      const { screen } = await renderScreen({
        source: 'create',
        mnemonicSecretId: storeMnemonicSecret(FAKE_MNEMONIC),
      });
      if (kind !== 'new') await screen.findByText(/already has a/);
      const pin = {
        secureTextEntry: true,
        keyboardType: 'numeric' as const,
        maxLength: 6,
      };
      const phrase = {
        secureTextEntry: true,
        autoCorrect: false,
        autoCapitalize: 'none' as const,
        textContentType: kind === 'new' ? ('oneTimeCode' as const) : undefined,
      };
      if (kind !== 'passphrase')
        expectPrivacyProps(screen.getByPlaceholderText('Enter PIN').props, pin);
      if (kind === 'new') {
        expectPrivacyProps(
          screen.getByPlaceholderText('Confirm PIN').props,
          pin
        );
        await fireEvent.press(screen.getByText('Passphrase'));
        expectPrivacyProps(
          screen.getByPlaceholderText('Confirm passphrase').props,
          phrase
        );
      }
      if (kind !== 'pin')
        expectPrivacyProps(
          screen.getByPlaceholderText('Enter passphrase').props,
          phrase
        );
    } finally {
      input.mockRestore();
    }
  }
);

it('keeps the submit button above the keyboard with the focused field', async () => {
  const { default: KeyboardAwareScrollView } = jest.requireActual<
    typeof import('@/components/common/KeyboardAwareScrollView')
  >('@/components/common/KeyboardAwareScrollView');
  const wrapper = jest
    .spyOn(
      jest.requireMock('@/components/common/KeyboardAwareScrollView'),
      'default'
    )
    .mockImplementation((props) => (
      <KeyboardAwareScrollView {...(props as object)} />
    ));
  try {
    const { screen } = await renderScreen({
      source: 'create',
      mnemonicSecretId: storeMnemonicSecret(FAKE_MNEMONIC),
    });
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
    await fireEvent(screen.getByPlaceholderText('Confirm PIN'), 'focus');
    await act(async () => {
      DeviceEventEmitter.emit('keyboardDidShow', {
        endCoordinates: { screenY: 480, height: 320 },
      });
    });
    expect(measure).toHaveBeenCalledTimes(1);
    expect(measure.mock.contexts[0]).toMatchObject({
      props: {
        collapsable: false,
        children: { props: { label: 'Complete Setup' } },
      },
    });
    expect(mockScrollIntoView).toHaveBeenCalledTimes(1);
    const [target, { getScrollPosition }] = mockScrollIntoView.mock.calls[0];
    expect(target).toBe(focused);
    // 100 for the field and 80 for the button.
    expect(
      getScrollPosition(
        { x: 0, y: 100, width: 400, height: 700 },
        { x: 10, y: 500, width: 300, height: 40 },
        { x: 0, y: 0 }
      ).y
    ).toBe(180);
  } finally {
    await act(async () => {
      DeviceEventEmitter.emit('keyboardDidHide', {});
    });
    wrapper.mockRestore();
  }
});

describe('biometric unlock that could not be switched on', () => {
  const TITLE = 'Biometric Unlock';
  const TEXT =
    "Biometric unlock wasn't turned on. You can turn it on in Settings.";
  const alerts = () => jest.mocked(Alert.alert).mock.calls;

  /** Submits a new PIN with the biometric switch on. */
  async function submitWithBiometrics(
    params: Record<string, unknown>,
    works = false
  ) {
    jest
      .mocked(LocalAuthentication.hasHardwareAsync)
      .mockResolvedValueOnce(true);
    jest
      .mocked(LocalAuthentication.isEnrolledAsync)
      .mockResolvedValueOnce(true);
    if (!works)
      jest
        .mocked(AccountSecureStorage.setBiometricSecret)
        .mockRejectedValueOnce(new Error('canceled'));
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    const { screen, navigation } = await renderScreen({
      mnemonicSecretId: storeMnemonicSecret(FAKE_MNEMONIC),
      ...params,
    });
    await fireEvent(screen.getByRole('switch'), 'valueChange', true);
    await submitPin(screen);
    expect(AccountSecureStorage.setBiometricSecret).toHaveBeenCalledTimes(1);
    return { screen, navigation };
  }

  it.each([
    ['create', false, [TITLE, TEXT]],
    [
      'create',
      true,
      ['Success', `New account created successfully!\n\n${TEXT}`],
    ],
    ['mnemonic', false, [TITLE, TEXT]],
    [
      'mnemonic',
      true,
      ['Success', `Account imported successfully!\n\n${TEXT}`],
    ],
    ['ledger', false, [TITLE, TEXT]],
  ] as const)(
    'finishes %s setup (adding: %s) and says it in one alert',
    async (source, addingAccount, alert) => {
      const { screen, navigation } = await submitWithBiometrics({
        source,
        addingAccount,
      });
      expect(navigation.reset).toHaveBeenCalledTimes(1);
      expect(alerts()).toEqual([alert]);
      await screen.unmount();
    }
  );

  it('joins the alert of a partial import instead of replacing it', async () => {
    mockImportResolved.mockResolvedValue({
      added: [{ kind: 'standard', address: 'A' }],
      alreadyPresent: [],
      postQuantumFailed: 'no support',
    });
    const { screen, navigation } = await submitWithBiometrics({
      source: 'mnemonic',
      postQuantumPlan: 'both',
    });
    expect(navigation.reset).toHaveBeenCalledTimes(1);
    expect(alerts()).toEqual([
      ['Account partly added', expect.stringMatching(/: no support\n\n/)],
    ]);
    expect(alerts()[0][1]).toContain(TEXT);
    await screen.unmount();
  });

  it('says it once, at the end, when the import fails first', async () => {
    mockImportStandardAccount.mockRejectedValueOnce(new Error('import boom'));
    const { screen, navigation } = await submitWithBiometrics({
      source: 'mnemonic',
    });
    expect(alerts()).toEqual([
      ['Error', expect.stringContaining('import boom')],
    ]);
    await fireEvent.press(screen.getByTestId('complete-setup'));
    expect(navigation.reset).toHaveBeenCalledTimes(1);
    expect(alerts().slice(1)).toEqual([[TITLE, TEXT]]);
    await screen.unmount();
  });

  it('says it once, at the end, when finishing a create fails first', async () => {
    mockRefresh.mockRejectedValueOnce(new Error('refresh failed'));
    const { screen } = await submitWithBiometrics({ source: 'create' });
    expect(alerts()).toEqual([
      ['Error', expect.any(String), expect.any(Array)],
    ]);
    const buttons = alerts()[0][2] as { text: string; onPress: () => void }[];
    await act(async () => buttons[1].onPress());
    expect(alerts().slice(1)).toEqual([[TITLE, TEXT]]);
    await screen.unmount();
  });

  it.each([true, false])(
    'tells the session before unlocking whether it is on: %s',
    async (works) => {
      const { screen } = await submitWithBiometrics(
        { source: 'mnemonic' },
        works
      );
      expect(mockNoteBiometricsStored.mock.calls).toEqual([[works]]);
      expect(mockNoteBiometricsStored.mock.invocationCallOrder[0]).toBeLessThan(
        mockUnlock.mock.invocationCallOrder[0]
      );
      await screen.unmount();
    }
  );

  it('says nothing when it was switched on', async () => {
    const { screen, navigation } = await submitWithBiometrics(
      { source: 'mnemonic' },
      true
    );
    expect(navigation.reset).toHaveBeenCalledTimes(1);
    expect(alerts()).toEqual([]);
    await screen.unmount();
  });
});
