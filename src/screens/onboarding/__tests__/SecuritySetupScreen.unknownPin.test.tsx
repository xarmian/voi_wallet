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

describe("SecuritySetup: I don't know the existing PIN", () => {
  it('asks first; Cancel removes nothing and stays on the step', async () => {
    const slot = await deviceWithFoundKey();
    const { screen } = await renderAtStep({
      mnemonicSecretId: storeMnemonicSecret(MNEMONIC),
      source: 'create',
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
      expect(navigation.navigate).toHaveBeenCalledWith('Main')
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
});
