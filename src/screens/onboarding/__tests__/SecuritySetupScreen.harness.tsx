/**
 * Shared render harness for security setup tests that exercise the real submit handler.
 * SECURITY NOTE: Only test PINs and fake phrases are used, with no real key material.
 */
import React from 'react';
import { render, fireEvent } from '@testing-library/react-native';

export const mockRefresh = jest.fn();
export const mockStoreImportAccount = jest.fn();
export const mockSetActiveAccount = jest.fn();
export const mockStoreRepairRekeyed = jest.fn();
jest.mock('@/store/walletStore', () => ({
  useWalletStore: {
    getState: () => ({
      refresh: mockRefresh,
      importAccount: mockStoreImportAccount,
      setActiveAccount: mockSetActiveAccount,
      repairRekeyedKey: mockStoreRepairRekeyed,
      wallet: { accounts: [{ label: 'Main Account' }, { label: 'Savings' }] },
    }),
  },
}));
export const mockImportStandardAccount = jest.fn();
export const mockDeleteAccount = jest.fn();
export const mockServiceRepairRekeyed = jest.fn();
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: {
    importStandardAccount: (...args: unknown[]) =>
      mockImportStandardAccount(...args),
    repairRekeyedKeyFromPhrase: (...args: unknown[]) =>
      mockServiceRepairRekeyed(...args),
    addWatchAccount: jest.fn(),
    deleteAccount: (...args: unknown[]) => mockDeleteAccount(...args),
    readWalletStrict: jest.fn(),
    hasKeyBearingAccountStrict: jest.fn(),
  },
}));

jest.mock('@/services/secure', () => ({
  FoundKeyNeedsPinError: class FoundKeyNeedsPinError extends Error {},
  PinRemovalRefusedError: class PinRemovalRefusedError extends Error {},
  AccountSecureStorage: {
    PASSPHRASE_MIN_LENGTH: 12,
    hasPinStrict: jest.fn(),
    hasPinWrappedQuarantinedKeyStrict: jest.fn(),
    deletePin: jest.fn(),
    readAccountListStrict: jest.fn(),
    readPendingCreatesStrict: jest.fn(),
    probeSecretPresenceStrict: jest.fn(),
    clearBiometricSecret: jest.fn(),
    setBiometricEnabled: jest.fn(async () => {}),
    setBiometricSecret: jest.fn(async () => {}),
    verifyPin: jest.fn(),
    getCredentialSource: jest.fn(),
    getPinThrottleState: jest.fn(),
    removeCredentialForForgottenPin: jest.fn(),
  },
}));

jest.mock('@/services/secure/AccountSecureStorage', () =>
  jest.requireMock('@/services/secure')
);

export const mockImportResolved = jest.fn();
export const mockPeekResolution = jest.fn();
export const mockDropResolution = jest.fn();
jest.mock('@/services/wallet/postQuantumRestore', () => ({
  importResolvedPhrase: (input: unknown) => mockImportResolved(input),
  peekPhraseResolution: (token: unknown) => mockPeekResolution(token),
  dropPhraseResolution: (token: unknown) => mockDropResolution(token),
}));

jest.mock('@/services/wallet/crossStoreReconcile', () => ({
  reconcileCrossStoreHalfState: jest.fn(),
}));

export const mockAuthSetupPin = jest.fn();
export const mockUnlock = jest.fn();
export const mockRecheckAuthState = jest.fn();
// Latest Complete-Setup handler, so a test can fire two taps in ONE tick.
export const mockCompleteOnPress: { current: null | (() => unknown) } = {
  current: null,
};
jest.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({
    setupPin: mockAuthSetupPin,
    unlock: mockUnlock,
    recheckAuthState: mockRecheckAuthState,
  }),
}));

jest.mock('expo-local-authentication', () => ({
  hasHardwareAsync: jest.fn(async () => false),
  isEnrolledAsync: jest.fn(async () => false),
}));

jest.mock('react-native-safe-area-context', () => {
  const { View } = require('react-native');
  return {
    SafeAreaView: View,
    useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  };
});

jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));

jest.mock(
  '@expo/vector-icons',
  () => ({
    Ionicons: () => null,
  }),
  { virtual: true }
);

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

jest.mock('@/components/common/UniversalHeader', () => {
  const { Text, TouchableOpacity } = require('react-native');
  return {
    __esModule: true,
    default: ({
      showBackButton,
      onBackPress,
    }: {
      showBackButton?: boolean;
      onBackPress: () => void;
    }) =>
      showBackButton ? (
        <TouchableOpacity testID="header-back" onPress={onBackPress}>
          <Text>back</Text>
        </TouchableOpacity>
      ) : null,
  };
});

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
    GlassInput: ({
      placeholder,
      value,
      onChangeText,
    }: {
      placeholder: string;
      value: string;
      onChangeText: (t: string) => void;
    }) => (
      <TextInput
        placeholder={placeholder}
        value={value}
        onChangeText={onChangeText}
      />
    ),
  };
});

jest.mock('@/components/common/GlassButton', () => {
  const { Text, TouchableOpacity } = require('react-native');
  return {
    GlassButton: ({
      label,
      onPress,
    }: {
      label: string;
      onPress: () => void;
    }) => {
      mockCompleteOnPress.current = onPress;
      return (
        <TouchableOpacity testID="complete-setup" onPress={onPress}>
          <Text>{label}</Text>
        </TouchableOpacity>
      );
    },
  };
});

import { Alert } from 'react-native';
import { AccountSecureStorage } from '@/services/secure';
import { MultiAccountWalletService } from '@/services/wallet';
import { reconcileCrossStoreHalfState } from '@/services/wallet/crossStoreReconcile';
import SecuritySetupScreen from '../SecuritySetupScreen';
import { clearAllAccountSecrets } from '@/utils/accountQRParser';

export const FAKE_MNEMONIC = Array(25).fill('fake-word-not-real').join(' ');
// A finished setup replaces the stack with Main (TASK-800: a pushed Main kept
// the import screen, and its FLAG_SECURE, mounted under Home).
export const MAIN_RESET = { index: 0, routes: [{ name: 'Main' }] };
type BeforeRemove = (e: { preventDefault: () => void }) => void;

function makeNavigation() {
  let beforeRemove: BeforeRemove[] = [];
  return {
    isFocused: jest.fn(() => true),
    navigate: jest.fn(),
    goBack: jest.fn(),
    setOptions: jest.fn(),
    reset: jest.fn(),
    addListener: jest.fn((event: string, cb: BeforeRemove) => {
      if (event === 'beforeRemove') beforeRemove.push(cb);
      return () => {
        beforeRemove = beforeRemove.filter((l) => l !== cb);
      };
    }),
    /** Simulate a pop (hardware back / swipe / programmatic). */
    emitBeforeRemove(): boolean {
      let prevented = false;
      beforeRemove.forEach((cb) =>
        cb({
          preventDefault: () => {
            prevented = true;
          },
        })
      );
      return prevented;
    },
  };
}

export function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

export async function enterPin(
  screen: Awaited<ReturnType<typeof render>>,
  value = '123456'
) {
  await fireEvent.changeText(screen.getByPlaceholderText('Enter PIN'), value);
  await fireEvent.changeText(screen.getByPlaceholderText('Confirm PIN'), value);
}

export async function renderScreen(params: Record<string, unknown>) {
  const navigation = makeNavigation();
  const screen = await render(
    <SecuritySetupScreen
      navigation={navigation as never}
      route={
        {
          key: 'SecuritySetup',
          name: 'SecuritySetup',
          params: { backupVerified: true, ...params },
        } as never
      }
    />
  );
  return { navigation, screen };
}

export async function submitPin(
  screen: Awaited<ReturnType<typeof render>>,
  value = '123456'
) {
  await enterPin(screen, value);
  await fireEvent.press(screen.getByTestId('complete-setup'));
}

beforeEach(() => {
  mockRefresh.mockReset().mockResolvedValue(undefined);
  jest.mocked(reconcileCrossStoreHalfState).mockResolvedValue({
    ran: true,
    orphanSecretsDeleted: [],
    orphanSecretsQuarantined: [],
    phantomAccountsPruned: [],
    phantomAccountsSkippedLive: [],
    staleJournalDropped: [],
  });
  jest
    .mocked(AccountSecureStorage.readAccountListStrict)
    .mockResolvedValue(['listed']);
  jest
    .mocked(AccountSecureStorage.readPendingCreatesStrict)
    .mockResolvedValue({ journaled: 'attempt' });
  jest
    .mocked(AccountSecureStorage.probeSecretPresenceStrict)
    .mockResolvedValue(false);
  jest
    .mocked(AccountSecureStorage.hasPinWrappedQuarantinedKeyStrict)
    .mockResolvedValue(false);
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.mocked(AccountSecureStorage.hasPinStrict).mockResolvedValue(false);
  jest.mocked(AccountSecureStorage.deletePin).mockResolvedValue(undefined);
  jest
    .mocked(AccountSecureStorage.clearBiometricSecret)
    .mockResolvedValue(undefined);
  jest
    .mocked(MultiAccountWalletService.hasKeyBearingAccountStrict)
    .mockResolvedValue(false);
  mockAuthSetupPin.mockResolvedValue(undefined);
  mockUnlock.mockReset().mockResolvedValue(true);
  mockRecheckAuthState.mockReset().mockResolvedValue(undefined);
  mockImportStandardAccount.mockResolvedValue({ address: 'FAKEADDRESS' });
  mockStoreImportAccount.mockResolvedValue({
    id: 'added-account-id',
    address: 'FAKEADDRESS',
  });
  mockSetActiveAccount.mockResolvedValue(undefined);
  jest.mocked(AccountSecureStorage.verifyPin).mockResolvedValue(false);
  jest
    .mocked(AccountSecureStorage.getCredentialSource)
    .mockResolvedValue('pin');
  jest
    .mocked(AccountSecureStorage.getPinThrottleState)
    .mockResolvedValue({ lockedUntil: null, attemptsRemaining: 4 });
});

afterEach(() => {
  clearAllAccountSecrets();
  jest.restoreAllMocks();
  jest.clearAllMocks();
  mockAuthSetupPin.mockReset();
  mockImportStandardAccount.mockReset();
});
