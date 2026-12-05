/**
 * The existing-PIN step's way out for a user who does not know the PIN: after
 * a confirm, only the PIN credential is removed and new-PIN setup runs on the
 * same screen. Real AccountSecureStorage, orphan-PIN service and wallet
 * service; only the platform and the screen's UI pieces are mocked.
 */

import React from 'react';
import { render, fireEvent, act, waitFor } from '@testing-library/react-native';

jest.mock('@/platform', () =>
  require('@/services/secure/__tests__/fixtures/task478Platform').createTask478Platform()
);
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async () => null),
    setItem: jest.fn(async () => {}),
    removeItem: jest.fn(async () => {}),
    multiRemove: jest.fn(async () => {}),
    multiSet: jest.fn(async () => {}),
    getAllKeys: jest.fn(async () => []),
  },
}));
jest.mock('@/store/walletStore', () => ({
  removePersistedBalanceCaches: jest.fn(async () => {}),
  useWalletStore: { getState: () => ({ refresh: jest.fn(async () => {}) }) },
}));
jest.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({
    setupPin: (secret: string, source?: 'pin' | 'passphrase') =>
      jest
        .requireActual('@/services/secure/AccountSecureStorage')
        .AccountSecureStorage.setupPin(secret, source),
  }),
}));
jest.mock('expo-local-authentication', () => ({
  hasHardwareAsync: jest.fn(async () => false),
  isEnrolledAsync: jest.fn(async () => false),
}));
jest.mock('react-native-safe-area-context', () => {
  const { View } = require('react-native');
  return { SafeAreaView: View };
});
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }), {
  virtual: true,
});
jest.mock('@/components/common/NFTBackground', () => {
  const { View } = require('react-native');
  return { NFTBackground: ({ children }: never) => <View>{children}</View> };
});
jest.mock('@/components/common/KeyboardAwareScrollView', () => {
  const { View } = require('react-native');
  return {
    __esModule: true,
    default: ({ children }: never) => <View>{children}</View>,
  };
});
jest.mock('@/components/common/UniversalHeader', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@/components/common/GlassCard', () => {
  const { View } = require('react-native');
  return { GlassCard: ({ children }: never) => <View>{children}</View> };
});
jest.mock('@/components/common/PassphraseStrengthMeter', () => ({
  PassphraseStrengthMeter: () => null,
}));
jest.mock('@/components/common/GlassInput', () => {
  const { TextInput } = require('react-native');
  return {
    GlassInput: (props: {
      placeholder: string;
      value: string;
      onChangeText: (t: string) => void;
    }) => (
      <TextInput
        placeholder={props.placeholder}
        value={props.value}
        onChangeText={props.onChangeText}
      />
    ),
  };
});
jest.mock('@/components/common/GlassButton', () => {
  const { Text, TouchableOpacity } = require('react-native');
  return {
    GlassButton: (props: { label: string; onPress: () => void }) => (
      <TouchableOpacity testID="complete-setup" onPress={props.onPress}>
        <Text>{props.label}</Text>
      </TouchableOpacity>
    ),
  };
});

import { Alert, type AlertButton } from 'react-native';
import { AccountSecureStorage } from '@/services/secure/AccountSecureStorage';
import { SessionKeyVault } from '@/services/secure/SessionKeyVault';
import { MultiAccountWalletService } from '@/services/wallet';
import { AccountType } from '@/types/wallet';
import { storeMnemonicSecret } from '@/utils/accountQRParser';
import {
  PIN,
  SECRET,
  addLedger,
  mockPlatform,
  pinWrappedRegistryOnlyOrphan,
  readRegistry,
  resetAll,
  unlock,
} from '@/services/secure/__tests__/fixtures/task478Helpers';
import SecuritySetupScreen from '../SecuritySetupScreen';

// Each test drives real PIN key derivation and storage through the screen,
// which can pass jest's 5 s default on a loaded machine.
jest.setTimeout(15000);

const NEW_PIN = '654321';
const STEP_COPY = /already has a PIN, and accounts found on this device/;
const MNEMONIC = require('algosdk').secretKeyToMnemonic(
  require('algosdk').generateAccount().sk
);

let alertSpy: jest.SpyInstance;
let removeSpy: jest.SpyInstance;

beforeEach(() => {
  resetAll();
  jest.restoreAllMocks();
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
  alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  removeSpy = jest.spyOn(
    AccountSecureStorage,
    'removeCredentialForForgottenPin'
  );
});

/** PIN set, the given wallet setup, and a registry-only PIN-wrapped key. */
async function deviceWithFoundKey(withLedger = false) {
  await AccountSecureStorage.setupPin(PIN, 'pin');
  unlock();
  if (withLedger) await addLedger();
  await pinWrappedRegistryOnlyOrphan();
  return mockPlatform.__secure.get(SECRET('orphan-v2'));
}

async function renderAtStep(params: Record<string, unknown>) {
  const navigation = {
    navigate: jest.fn(),
    goBack: jest.fn(),
    setOptions: jest.fn(),
    reset: jest.fn(),
    addListener: jest.fn(() => () => {}),
  };
  const screen = await render(
    <SecuritySetupScreen
      navigation={navigation as never}
      route={{ key: 'SecuritySetup', name: 'SecuritySetup', params } as never}
    />
  );
  await screen.findByText(STEP_COPY);
  return { screen, navigation };
}

/** Presses the exit and returns the confirm's buttons. */
async function openExit(screen: Awaited<ReturnType<typeof render>>) {
  await fireEvent.press(screen.getByText("I don't know it"));
  expect(alertSpy).toHaveBeenCalledTimes(1);
  const [title, body, buttons] = alertSpy.mock.calls[0] as [
    string,
    string,
    AlertButton[],
  ];
  expect(title).toBe('Set a new PIN?');
  expect(body).toBe(
    "Accounts found on this device can only be opened with this device's current PIN. If you set a new PIN, they won't open in this app, even if you remember the old PIN later. Recover them from their recovery phrase or a backup instead."
  );
  expect(buttons.map((b) => [b.text, b.style])).toEqual([
    ['Cancel', 'cancel'],
    ['Set a new PIN', 'destructive'],
  ]);
  return buttons;
}

async function setNewPin(screen: Awaited<ReturnType<typeof render>>) {
  await waitFor(() => screen.getByPlaceholderText('Confirm PIN'));
  await fireEvent.changeText(screen.getByPlaceholderText('Enter PIN'), NEW_PIN);
  await fireEvent.changeText(
    screen.getByPlaceholderText('Confirm PIN'),
    NEW_PIN
  );
  await fireEvent.press(screen.getByTestId('complete-setup'));
}

// A finished onboarding create replaces the stack, so no back reaches the phrase.
const MAIN_RESET = { index: 0, routes: [{ name: 'Main' }] };

describe("SecuritySetup: I don't know the existing PIN", () => {
  it('asks first; Cancel removes nothing and stays on the step', async () => {
    const slot = await deviceWithFoundKey();
    const { screen } = await renderAtStep({
      mnemonicSecretId: storeMnemonicSecret(MNEMONIC),
      source: 'create',
      backupVerified: true,
    });

    const [cancel] = await openExit(screen);
    expect(removeSpy).not.toHaveBeenCalled();
    await act(async () => {
      cancel.onPress?.();
    });

    expect(removeSpy).not.toHaveBeenCalled();
    expect(await AccountSecureStorage.verifyPin(PIN)).toBe(true);
    expect(mockPlatform.__secure.get(SECRET('orphan-v2'))).toBe(slot);
    expect(screen.getByText(STEP_COPY)).toBeTruthy();
    expect(screen.queryByPlaceholderText('Confirm PIN')).toBeNull();
    await screen.unmount();
  });

  it('confirmed, it removes only the PIN, then a new PIN is set and the account imported', async () => {
    const slot = await deviceWithFoundKey();
    const { screen, navigation } = await renderAtStep({
      mnemonicSecretId: storeMnemonicSecret(MNEMONIC),
      source: 'create',
      backupVerified: true,
    });

    const [, confirm] = await openExit(screen);
    await act(async () => {
      await confirm.onPress?.();
    });

    expect(removeSpy).toHaveBeenCalledTimes(1);
    expect(await AccountSecureStorage.hasPinStrict()).toBe(false);
    expect(mockPlatform.__secure.get(SECRET('orphan-v2'))).toBe(slot);
    expect(screen.queryByText(STEP_COPY)).toBeNull();

    await setNewPin(screen);

    await waitFor(() =>
      expect(navigation.reset).toHaveBeenCalledWith(MAIN_RESET)
    );
    expect(await AccountSecureStorage.verifyPin(NEW_PIN)).toBe(true);
    const wallet = await MultiAccountWalletService.readWalletStrict();
    expect(wallet?.accounts.map((account) => account.type)).toEqual([
      AccountType.STANDARD,
    ]);
    expect(mockPlatform.__secure.get(SECRET('orphan-v2'))).toBe(slot);
    expect(readRegistry()).toEqual(['orphan-v2']);
    await screen.unmount();
  });

  it('after a Ledger import that kept the PIN, the exit works and setup completes', async () => {
    const slot = await deviceWithFoundKey(true);
    const { screen, navigation } = await renderAtStep({ source: 'ledger' });

    const [, confirm] = await openExit(screen);
    await act(async () => {
      await confirm.onPress?.();
    });
    await setNewPin(screen);

    await waitFor(() =>
      expect(navigation.navigate).toHaveBeenCalledWith('Main')
    );
    expect(await AccountSecureStorage.verifyPin(NEW_PIN)).toBe(true);
    const wallet = await MultiAccountWalletService.readWalletStrict();
    expect(wallet?.accounts.map((account) => account.id)).toEqual(['ledger-1']);
    expect(mockPlatform.__secure.get(SECRET('orphan-v2'))).toBe(slot);
    await screen.unmount();
  });

  it('after the existing PIN was verified and the import failed, the exit leads to a new PIN', async () => {
    const slot = await deviceWithFoundKey();
    const { screen, navigation } = await renderAtStep({
      mnemonicSecretId: storeMnemonicSecret(MNEMONIC),
      source: 'create',
      backupVerified: true,
    });
    const importSpy = jest
      .spyOn(MultiAccountWalletService, 'importStandardAccount')
      .mockRejectedValueOnce(new Error('import failed'));
    const setupSpy = jest.spyOn(AccountSecureStorage, 'setupPin');

    await fireEvent.changeText(screen.getByPlaceholderText('Enter PIN'), PIN);
    await fireEvent.press(screen.getByTestId('complete-setup'));
    await waitFor(() =>
      expect(alertSpy).toHaveBeenCalledWith(
        'Error',
        'Failed to create new account. Your recovery phrase is still available.',
        expect.any(Array)
      )
    );
    expect(setupSpy).not.toHaveBeenCalled();
    expect(screen.getByText(STEP_COPY)).toBeTruthy();

    alertSpy.mockClear();
    const [, confirm] = await openExit(screen);
    await act(async () => {
      await confirm.onPress?.();
    });
    expect(await AccountSecureStorage.hasPinStrict()).toBe(false);

    alertSpy.mockClear();
    await setNewPin(screen);
    expect(alertSpy).not.toHaveBeenCalled();

    await waitFor(() =>
      expect(navigation.reset).toHaveBeenCalledWith(MAIN_RESET)
    );
    expect(setupSpy).toHaveBeenCalledTimes(1);
    expect(setupSpy).toHaveBeenCalledWith(NEW_PIN, 'pin');
    expect(importSpy).toHaveBeenCalledTimes(2);
    expect(await AccountSecureStorage.hasPinStrict()).toBe(true);
    expect(await AccountSecureStorage.verifyPin(NEW_PIN)).toBe(true);
    expect(await AccountSecureStorage.verifyPin(PIN)).toBe(false);

    const wallet = await MultiAccountWalletService.readWalletStrict();
    expect(wallet?.accounts.map((account) => account.type)).toEqual([
      AccountType.STANDARD,
    ]);
    const [account] = wallet!.accounts;
    // Stored with a PIN in place: its key opens only through the PIN gate.
    const stored = JSON.parse(mockPlatform.__secure.get(SECRET(account.id))!);
    expect(stored.authMethod).toBe('pin');
    SessionKeyVault.clear();
    AccountSecureStorage.clearPrivateKeyCache();
    const inspect = async () =>
      (
        await AccountSecureStorage.inspectSecretSlot(
          account.id,
          account.address,
          'ed25519'
        )
      ).state;
    expect(await inspect()).toBe('occupied-unreadable');
    SessionKeyVault.set(NEW_PIN, 'pin');
    expect(await inspect()).toBe('key-matches');
    expect(mockPlatform.__secure.get(SECRET('orphan-v2'))).toBe(slot);
    await screen.unmount();
  });

  it('a removal with an unknown outcome drops the verified PIN, so the next Continue verifies again', async () => {
    await deviceWithFoundKey();
    const { screen, navigation } = await renderAtStep({
      mnemonicSecretId: storeMnemonicSecret(MNEMONIC),
      source: 'create',
      backupVerified: true,
    });
    const importSpy = jest
      .spyOn(MultiAccountWalletService, 'importStandardAccount')
      .mockRejectedValueOnce(new Error('import failed'));
    const verifySpy = jest.spyOn(AccountSecureStorage, 'verifyPin');

    await fireEvent.changeText(screen.getByPlaceholderText('Enter PIN'), PIN);
    await fireEvent.press(screen.getByTestId('complete-setup'));
    await waitFor(() =>
      expect(alertSpy).toHaveBeenCalledWith(
        'Error',
        'Failed to create new account. Your recovery phrase is still available.',
        expect.any(Array)
      )
    );
    expect(verifySpy).toHaveBeenCalledTimes(1);

    // The removal deletes the PIN, then fails, and the read-back that would
    // show it is gone fails too: the outcome is unknown to the screen.
    removeSpy.mockImplementationOnce(async () => {
      // The once-implementation is spent, so this runs the real removal.
      await AccountSecureStorage.removeCredentialForForgottenPin();
      jest
        .spyOn(AccountSecureStorage, 'hasPinStrict')
        .mockRejectedValueOnce(new Error('keystore read timed out'));
      throw new Error('keystore write outcome unknown');
    });
    alertSpy.mockClear();
    const [, confirm] = await openExit(screen);
    await act(async () => {
      await confirm.onPress?.();
    });
    expect(alertSpy).toHaveBeenLastCalledWith(
      'Error',
      'The PIN was not removed. Try again.'
    );
    expect(screen.getByText(STEP_COPY)).toBeTruthy();
    expect(screen.getByPlaceholderText('Enter PIN').props.value).toBe('');

    // Retry with the old PIN: it is checked again and, with no credential
    // left, refused. Nothing is imported.
    alertSpy.mockClear();
    await fireEvent.changeText(screen.getByPlaceholderText('Enter PIN'), PIN);
    await fireEvent.press(screen.getByTestId('complete-setup'));
    await waitFor(() =>
      expect(alertSpy).toHaveBeenCalledWith(
        'Incorrect PIN',
        "That isn't this device's PIN. Try again."
      )
    );
    expect(verifySpy).toHaveBeenCalledTimes(2);
    expect(importSpy).toHaveBeenCalledTimes(1);
    expect(navigation.reset).not.toHaveBeenCalledWith(MAIN_RESET);
    expect(await AccountSecureStorage.hasPinStrict()).toBe(false);
    expect(
      (await MultiAccountWalletService.readWalletStrict())?.accounts ?? []
    ).toEqual([]);

    // The exit still leads out: with no PIN left, a second removal reads
    // back as done and new-PIN setup completes the import under a PIN.
    alertSpy.mockClear();
    const [, confirmAgain] = await openExit(screen);
    await act(async () => {
      await confirmAgain.onPress?.();
    });
    expect(screen.queryByText(STEP_COPY)).toBeNull();
    alertSpy.mockClear();
    await setNewPin(screen);
    await waitFor(() =>
      expect(navigation.reset).toHaveBeenCalledWith(MAIN_RESET)
    );
    expect(alertSpy).not.toHaveBeenCalled();
    expect(importSpy).toHaveBeenCalledTimes(2);
    expect(await AccountSecureStorage.verifyPin(NEW_PIN)).toBe(true);
    const wallet = await MultiAccountWalletService.readWalletStrict();
    expect(wallet?.accounts.map((account) => account.type)).toEqual([
      AccountType.STANDARD,
    ]);
    const stored = JSON.parse(
      mockPlatform.__secure.get(SECRET(wallet!.accounts[0].id))!
    );
    expect(stored.authMethod).toBe('pin');
    await screen.unmount();
  });

  it('a mount check still in flight does not bring the step back after the exit', async () => {
    await deviceWithFoundKey();
    let resolveMountRead: (source: 'pin') => void = () => {};
    const sourceSpy = jest
      .spyOn(AccountSecureStorage, 'getCredentialSource')
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveMountRead = resolve;
          })
      );
    const navigation = {
      navigate: jest.fn(),
      goBack: jest.fn(),
      setOptions: jest.fn(),
      reset: jest.fn(),
      addListener: jest.fn(() => () => {}),
    };
    const screen = await render(
      <SecuritySetupScreen
        navigation={navigation as never}
        route={
          {
            key: 'SecuritySetup',
            name: 'SecuritySetup',
            params: {
              mnemonicSecretId: storeMnemonicSecret(MNEMONIC),
              source: 'create',
              backupVerified: true,
            },
          } as never
        }
      />
    );
    await waitFor(() => expect(sourceSpy).toHaveBeenCalledTimes(1));

    // A new-PIN submit meets the found key and switches to the step.
    await setNewPin(screen);
    await screen.findByText(STEP_COPY);

    alertSpy.mockClear();
    const [, confirm] = await openExit(screen);
    await act(async () => {
      await confirm.onPress?.();
    });
    expect(await AccountSecureStorage.hasPinStrict()).toBe(false);

    await act(async () => {
      resolveMountRead('pin');
    });

    expect(screen.queryByText(STEP_COPY)).toBeNull();
    expect(screen.getByPlaceholderText('Confirm PIN')).toBeTruthy();
    await screen.unmount();
  });
});
