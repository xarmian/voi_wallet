/** TASK-417: screen contracts, with the strict onboarding decision mocked at
 * its module boundary, plus real strict-reader regressions. Only fake secrets. */
import {
  expectPinnedAction,
  formScroll,
} from '@/__tests__/fixtures/mockKeyboardAwareScrollView';
import React from 'react';
import { expectTabKeyboardSpacer } from '@/__tests__/fixtures/expectTabKeyboardSpacer';
import { Alert, KeyboardAvoidingView, Platform } from 'react-native';
import { TabBarInsets } from '@/components/navigation/TabBarInsets';
import type { LedgerAccountImportProps } from '@/components/ledger/AccountImport';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';

const mockNavigation = {
  navigate: jest.fn(),
  replace: jest.fn(),
  goBack: jest.fn(),
  setOptions: jest.fn(),
};
const mockFocusEffect = jest.fn();
let mockParams: { isOnboarding?: boolean } = {};
const mockAddWatchAccount = jest.fn();
const mockRefresh = jest.fn();
const mockLedgerDiscovery = jest.fn();
const mockExistingAccounts: never[] = [];
jest.mock('@react-navigation/native', () => ({
  NavigationContext: require('react').createContext(undefined),
  useNavigation: () => mockNavigation,
  useRoute: () => ({ params: mockParams }),
  useFocusEffect: (effect: () => void) => {
    mockFocusEffect(effect);
  },
}));
jest.mock('@/store/walletStore', () => ({
  useWalletStore: Object.assign(
    (selector: (state: unknown) => unknown) =>
      selector({ addWatchAccount: mockAddWatchAccount, refresh: mockRefresh }),
    { getState: () => ({ refresh: mockRefresh }) }
  ),
  useAccounts: () => mockExistingAccounts,
}));
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: {
    deleteAccount: jest.fn(),
    readWalletStrict: jest.fn(),
    importStandardAccount: jest.fn(),
    addWatchAccount: jest.fn(),
    importLedgerAccount: jest.fn(),
    detectLedgerAccounts: jest.fn(),
    hasWalletWithAccountsStrict: jest.fn(),
    hasKeyBearingAccountStrict: jest.fn(),
  },
}));
jest.mock('@/services/secure', () => ({
  FoundKeyNeedsPinError: class FoundKeyNeedsPinError extends Error {},
  PinRemovalRefusedError: class PinRemovalRefusedError extends Error {},
  AccountSecureStorage: {
    hasPin: jest.fn(),
    hasPinStrict: jest.fn(),
    hasPinWrappedQuarantinedKeyStrict: jest.fn(),
    deletePin: jest.fn(),
    setupPin: jest.fn(),
    probeSecretPresenceStrict: jest.fn(),
  },
}));
jest.mock('@/platform', () => ({
  storage: { getItem: jest.fn() },
  secureStorage: { getItem: jest.fn() },
}));
jest.mock('@/services/secure/AccountSecureStorage', () =>
  jest.requireMock('@/services/secure')
);
jest.mock('@/services/secure/orphanPin', () => ({
  ...jest.requireActual('@/services/secure/orphanPin'),
  onboardingNeedsSecuritySetup: jest.fn(),
  clearOrphanPin: jest.fn(),
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: require('react-native').View,
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('@/components/common/KeyboardAwareScrollView', () =>
  require('@/__tests__/fixtures/mockKeyboardAwareScrollView')
);
jest.mock('react-native-keyboard-aware-scroll-view', () => ({
  KeyboardAwareScrollView: require('react-native').ScrollView,
}));
jest.mock('@/utils/clipboard', () => ({ getFromClipboard: jest.fn() }));
jest.mock('@/components/account/AccountAvatar', () => () => null);
jest.mock('@/components/common/ThemedSwitch', () => ({
  ThemedSwitch: () => null,
}));
jest.mock('@/services/ledger/transport', () => ({
  ledgerTransportService: {
    getConnectedDevice: () => ({ id: 'fake-ledger', name: 'Test Ledger' }),
  },
}));
jest.mock('@/services/ledger/algorand', () => ({ ledgerAlgorandService: {} }));
jest.mock('@/components/ledger/ConnectionModal', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@/components/ledger/AccountImport', () => {
  const { Button } = require('react-native');
  return {
    __esModule: true,
    default: ({ list, footerComponent }: LedgerAccountImportProps) => (
      <>
        {list.accounts[1] && (
          <Button
            title="Select second account"
            onPress={() => list.onToggleSelect(list.accounts[1])}
          />
        )}
        {footerComponent}
      </>
    ),
  };
});
jest.mock('@/components/ledger/AccountPreview', () => {
  const { Button } = require('react-native');
  return {
    __esModule: true,
    default: ({
      onImportAccounts,
      isImporting,
      importDisabled,
    }: {
      onImportAccounts: () => void;
      isImporting: boolean;
      importDisabled: boolean;
    }) => (
      <Button
        title="Import Ledger selection"
        onPress={onImportAccounts}
        disabled={isImporting || importDisabled}
      />
    ),
  };
});
jest.mock('@/components/auth-account/AuthAccountDiscovery', () => {
  const { Button } = require('react-native');
  return {
    __esModule: true,
    default: ({
      ledgerAccounts,
      onSkip,
      onImportComplete,
    }: {
      ledgerAccounts: LedgerAccountDiscoveryResult[];
      onSkip: () => void;
      onImportComplete: (count: number) => void;
    }) => {
      mockLedgerDiscovery(ledgerAccounts);
      return (
        <>
          <Button title="Skip discovery" onPress={onSkip} />
          <Button
            title="Complete discovery"
            onPress={() => onImportComplete(1)}
          />
        </>
      );
    },
  };
});
jest.mock('expo-camera', () => {
  const { View } = require('react-native');
  return {
    useCameraPermissions: () => [{ granted: true }, jest.fn()],
    CameraView: (props: Record<string, unknown>) => (
      <View {...props} testID="camera" />
    ),
  };
});

import { storage } from '@/platform';
import AccountImportPreviewScreen from '../AccountImportPreviewScreen';
import AddWatchAccountScreen from '../AddWatchAccountScreen';
import LedgerAccountImportScreen from '../LedgerAccountImportScreen';
import QRAccountImportScreen from '../QRAccountImportScreen';
import { AccountSecureStorage } from '@/services/secure';
import { FoundKeyNeedsPinError } from '@/services/secure/AccountSecureStorage';
import {
  clearOrphanPin,
  onboardingNeedsSecuritySetup,
  ORPHAN_PIN_UNVERIFIABLE_MESSAGE,
} from '@/services/secure/orphanPin';
import { MultiAccountWalletService } from '@/services/wallet';
import {
  AccountDeletionPreconditionError,
  AccountType,
  type LedgerAccountDiscoveryResult,
  type Wallet,
} from '@/types/wallet';
import {
  AccountQRParser,
  clearAllAccountSecrets,
  getAccountSecret,
  ScannedAccount,
  storeMnemonicSecret,
} from '@/utils/accountQRParser';

const FAKE_MNEMONIC = Array(25).fill('fake-word-not-real').join(' ');
// Algorand's valid zero address; no corresponding private key is used.
const WATCH_ADDRESS =
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAY5HFKQ';
const mockLedgerAccount = {
  derivationIndex: 0,
  derivationPath: "m/44'/283'/0'/0/0",
  address: WATCH_ADDRESS,
  publicKey: '00'.repeat(32),
  existsInWallet: false,
};

beforeEach(() => {
  jest.resetAllMocks();
  mockParams = {};
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.mocked(AccountSecureStorage.hasPin).mockResolvedValue(true);
  jest.mocked(onboardingNeedsSecuritySetup).mockResolvedValue(true);
  jest
    .mocked(MultiAccountWalletService.detectLedgerAccounts)
    .mockResolvedValue([mockLedgerAccount]);
});
afterEach(() => {
  jest.restoreAllMocks();
  clearAllAccountSecrets();
});

async function pressAlert(title: string, button: string) {
  const call = jest
    .mocked(Alert.alert)
    .mock.calls.findLast(([t]) => t === title);
  expect(call).toBeDefined();
  const action = call?.[2]?.find((item) => item.text === button)?.onPress;
  expect(action).toEqual(expect.any(Function));
  await act(async () => {
    await action?.();
  });
}
function expectNoDirectImport() {
  expect(
    MultiAccountWalletService.importStandardAccount
  ).not.toHaveBeenCalled();
  expect(MultiAccountWalletService.addWatchAccount).not.toHaveBeenCalled();
  expect(mockAddWatchAccount).not.toHaveBeenCalled();
}

async function renderQRPreview(isOnboarding?: boolean) {
  const accounts: ScannedAccount[] = [
    {
      id: 'qr-standard',
      type: 'standard',
      name: 'QR account',
      address: WATCH_ADDRESS,
      secretId: storeMnemonicSecret(FAKE_MNEMONIC),
      isValid: true,
      isDuplicate: false,
    },
  ];
  const screen = await render(
    <AccountImportPreviewScreen
      navigation={mockNavigation as never}
      route={{ params: { accounts, isOnboarding } } as never}
    />
  );
  await fireEvent.press(screen.getByText('Import Selected'));
  return { screen, accounts };
}

it.each(['android', 'ios'] as const)(
  'keeps Import Selected above the keyboard when editing account names in tabs on %s',
  async (os) => {
    jest.replaceProperty(Platform, 'OS', os);
    const avoidingView = jest.spyOn(KeyboardAvoidingView.prototype, 'render');
    const accounts: ScannedAccount[] = [
      {
        id: 'qr-watch',
        name: 'QR account',
        type: 'watch',
        address: WATCH_ADDRESS,
        isValid: true,
        isDuplicate: false,
      },
    ];
    const view = await render(
      <TabBarInsets bottom={34}>
        <AccountImportPreviewScreen
          navigation={mockNavigation as never}
          route={{ params: { accounts, source: 'qr' } } as never}
        />
      </TabBarInsets>
    );
    expect(view.getByDisplayValue('QR account')).toBeTruthy();
    expect(view.getByText('Import Selected')).toBeTruthy();
    expect(avoidingView.mock.contexts.at(-1)).toMatchObject({
      props: { behavior: os === 'ios' ? 'padding' : 'height' },
    });
    await expectTabKeyboardSpacer(110);
  }
);

describe('QR preview onboarding decision', () => {
  it('reuses QR secrets on Import again and releases them when preview unmounts (TASK-422)', async () => {
    const { screen, accounts } = await renderQRPreview(true);
    await pressAlert('Import Accounts', 'Import');
    expect(getAccountSecret(accounts[0].secretId!)?.mnemonic).toBe(
      FAKE_MNEMONIC
    );
    // Preview stays mounted while SecuritySetup is pushed and popped.
    await fireEvent.press(screen.getByText('Import Selected'));
    await pressAlert('Import Accounts', 'Import');
    expect(mockNavigation.navigate).toHaveBeenCalledTimes(2);
    for (const call of mockNavigation.navigate.mock.calls) {
      expect(call).toEqual(['SecuritySetup', { source: 'qr', accounts }]);
    }
    expect(getAccountSecret(accounts[0].secretId!)?.mnemonic).toBe(
      FAKE_MNEMONIC
    );
    await screen.unmount();
    expect(getAccountSecret(accounts[0].secretId!)).toBeUndefined();
  });

  it('routes an orphan PIN to SecuritySetup with selected accounts', async () => {
    const { accounts } = await renderQRPreview(true);
    await pressAlert('Import Accounts', 'Import');
    expect(mockNavigation.navigate).toHaveBeenCalledTimes(1);
    expect(mockNavigation.navigate).toHaveBeenCalledWith('SecuritySetup', {
      accounts,
      source: 'qr',
    });
    expect(onboardingNeedsSecuritySetup).toHaveBeenCalledTimes(1);
    expect(AccountSecureStorage.hasPin).not.toHaveBeenCalled();
    expectNoDirectImport();
  });

  it('directly imports with a key-bearing PIN and continues to Main', async () => {
    jest.mocked(onboardingNeedsSecuritySetup).mockResolvedValue(false);
    await renderQRPreview(true);
    await pressAlert('Import Accounts', 'Import');
    expect(
      MultiAccountWalletService.importStandardAccount
    ).toHaveBeenCalledTimes(1);
    expect(
      MultiAccountWalletService.importStandardAccount
    ).toHaveBeenCalledWith({
      type: AccountType.STANDARD,
      label: 'QR account',
      mnemonic: FAKE_MNEMONIC,
    });
    expect(onboardingNeedsSecuritySetup).toHaveBeenCalledTimes(1);
    expect(AccountSecureStorage.hasPin).not.toHaveBeenCalled();
    await pressAlert('Import Complete', 'OK');
    expect(mockNavigation.navigate).toHaveBeenCalledTimes(1);
    expect(mockNavigation.navigate).toHaveBeenCalledWith('Main', {
      screen: 'Home',
    });
  });

  it('alerts on a rejected check, imports nothing, and releases loading', async () => {
    jest
      .mocked(onboardingNeedsSecuritySetup)
      .mockRejectedValueOnce(new Error('strict read failed'));
    const { screen } = await renderQRPreview(true);
    await pressAlert('Import Accounts', 'Import');
    expect(Alert.alert).toHaveBeenCalledWith(
      'Import Error',
      'An unexpected error occurred during import. Please try again.',
      [{ text: 'OK' }]
    );
    expectNoDirectImport();
    expect(mockNavigation.navigate).not.toHaveBeenCalled();
    expect(screen.queryByText('Importing...')).toBeNull();
    // A second real press reaches the decision again: the button was released.
    await fireEvent.press(screen.getByText('Import Selected'));
    await pressAlert('Import Accounts', 'Import');
    expect(onboardingNeedsSecuritySetup).toHaveBeenCalledTimes(2);
    expect(mockNavigation.navigate).toHaveBeenCalledWith(
      'SecuritySetup',
      expect.anything()
    );
  });

  it('outside onboarding, a failed PIN read alerts and never routes to SecuritySetup (TASK-455)', async () => {
    jest
      .mocked(AccountSecureStorage.hasPin)
      .mockRejectedValueOnce(new Error('keychain unavailable'));
    await renderQRPreview(false);
    await pressAlert('Import Accounts', 'Import');
    expect(Alert.alert).toHaveBeenCalledWith(
      'Import Error',
      'An unexpected error occurred during import. Please try again.',
      [{ text: 'OK' }]
    );
    expectNoDirectImport();
    expect(mockNavigation.navigate).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    'outside onboarding uses hasPin() = %s',
    async (hasPin) => {
      jest.mocked(AccountSecureStorage.hasPin).mockResolvedValue(hasPin);
      const { accounts } = await renderQRPreview(false);
      await pressAlert('Import Accounts', 'Import');
      expect(AccountSecureStorage.hasPin).toHaveBeenCalledTimes(1);
      expect(onboardingNeedsSecuritySetup).not.toHaveBeenCalled();
      if (hasPin) {
        expect(
          MultiAccountWalletService.importStandardAccount
        ).toHaveBeenCalledTimes(1);
      } else {
        // TASK-522: outside onboarding SecuritySetup adds, never heals.
        expect(mockNavigation.navigate).toHaveBeenCalledWith('SecuritySetup', {
          accounts,
          source: 'qr',
          addingAccount: true,
        });
        expectNoDirectImport();
      }
    }
  );
});

describe('QR watch upgrades with an existing PIN', () => {
  const deleteAccount = jest.mocked(MultiAccountWalletService.deleteAccount);
  const readWalletStrict = jest.mocked(
    MultiAccountWalletService.readWalletStrict
  );
  const importAccount = jest.mocked(
    MultiAccountWalletService.importStandardAccount
  );

  beforeEach(() => {
    const listed = new Set(['watch-id', 'other-watch']);
    deleteAccount.mockImplementation(async (id) => {
      if (!listed.delete(id)) throw new AccountDeletionPreconditionError();
    });
    readWalletStrict.mockResolvedValue({
      accounts: [{ id: 'unrelated', address: 'C'.repeat(58) }],
    } as Wallet);
    importAccount.mockResolvedValue({} as never);
  });

  function upgradeAccount(
    existingAccountId: string,
    address: string
  ): ScannedAccount {
    return {
      id: `qr-${existingAccountId}`,
      type: 'standard',
      name: existingAccountId,
      address,
      secretId: storeMnemonicSecret(FAKE_MNEMONIC),
      isValid: true,
      isDuplicate: true,
      isUpgrade: true,
      existingAccountId,
    };
  }

  async function renderUpgrades(accounts: ScannedAccount[]) {
    const screen = await render(
      <AccountImportPreviewScreen
        navigation={mockNavigation as never}
        route={{ params: { accounts, isOnboarding: false } } as never}
      />
    );
    return async () => {
      await fireEvent.press(screen.getByText('Import Selected'));
      await pressAlert('Import & Upgrade Accounts', 'Upgrade');
    };
  }

  it('imports after returning from SecuritySetup with the watch entry already removed', async () => {
    jest.mocked(AccountSecureStorage.hasPin).mockResolvedValueOnce(false);
    const accounts = [upgradeAccount('watch-id', WATCH_ADDRESS)];
    const pressImport = await renderUpgrades(accounts);

    await pressImport();
    expect(mockNavigation.navigate).toHaveBeenCalledWith('SecuritySetup', {
      accounts,
      source: 'qr',
      addingAccount: true,
    });
    expect(deleteAccount).not.toHaveBeenCalled();

    // Setup committed the PIN and deleted the watch entry before import failed.
    deleteAccount.mockRejectedValueOnce(new AccountDeletionPreconditionError());
    await pressImport();

    expect(importAccount).toHaveBeenCalledTimes(1);
    expect(readWalletStrict).toHaveBeenCalledTimes(1);
    expect(Alert.alert).toHaveBeenLastCalledWith(
      'Import Complete',
      'Successfully imported 1 account',
      expect.any(Array)
    );
  });

  it('refuses the upgrade when another account occupies the address', async () => {
    deleteAccount.mockRejectedValueOnce(new AccountDeletionPreconditionError());
    readWalletStrict.mockResolvedValueOnce({
      accounts: [{ id: 'replacement', address: WATCH_ADDRESS }],
    } as Wallet);
    const pressImport = await renderUpgrades([
      upgradeAccount('watch-id', WATCH_ADDRESS),
    ]);

    await pressImport();

    expect(readWalletStrict).toHaveBeenCalledTimes(1);
    expect(importAccount).not.toHaveBeenCalled();
    expect(Alert.alert).toHaveBeenLastCalledWith(
      'Import Failed',
      expect.any(String),
      expect.any(Array)
    );
  });

  it('retries the import after confirming the watch entry is gone', async () => {
    importAccount.mockRejectedValueOnce(new Error('keychain write failed'));
    const pressImport = await renderUpgrades([
      upgradeAccount('watch-id', WATCH_ADDRESS),
    ]);

    await pressImport();

    expect(Alert.alert).toHaveBeenLastCalledWith(
      'Import Failed',
      expect.any(String),
      expect.any(Array)
    );
    expect(importAccount).toHaveBeenCalledTimes(1);

    await pressImport();

    expect(deleteAccount).toHaveBeenCalledTimes(2);
    expect(readWalletStrict).toHaveBeenCalledTimes(1);
    expect(deleteAccount).toHaveBeenCalledWith('watch-id', {
      address: WATCH_ADDRESS,
      type: AccountType.WATCH,
      keyless: true,
    });
    expect(importAccount).toHaveBeenCalledTimes(2);
    expect(Alert.alert).toHaveBeenLastCalledWith(
      'Import Complete',
      'Successfully imported 1 account',
      expect.any(Array)
    );
  });

  it('retries both watch deletes when two upgrades fail', async () => {
    deleteAccount.mockRejectedValueOnce(new Error('delete failed'));
    importAccount.mockRejectedValueOnce(new Error('keychain write failed'));
    const pressImport = await renderUpgrades([
      upgradeAccount('watch-id', WATCH_ADDRESS),
      upgradeAccount('other-watch', 'B'.repeat(58)),
    ]);

    await pressImport();

    expect(Alert.alert).toHaveBeenLastCalledWith(
      'Import Failed',
      expect.any(String),
      expect.any(Array)
    );
    expect(importAccount).toHaveBeenCalledTimes(1);
    expect(importAccount).toHaveBeenCalledWith(
      expect.objectContaining({ label: 'other-watch' })
    );

    await pressImport();

    expect(deleteAccount.mock.calls.map(([id]) => id)).toEqual([
      'watch-id',
      'other-watch',
      'watch-id',
      'other-watch',
    ]);
    expect(readWalletStrict).toHaveBeenCalledTimes(1);
    expect(deleteAccount.mock.invocationCallOrder[2]).toBeLessThan(
      importAccount.mock.invocationCallOrder[1]
    );
    expect(importAccount).toHaveBeenCalledTimes(3);
    expect(Alert.alert).toHaveBeenLastCalledWith(
      'Import Complete',
      'Successfully imported 2 accounts',
      expect.any(Array)
    );
  });
});

async function renderWatch(isOnboarding?: boolean) {
  mockParams = { isOnboarding };
  const screen = await render(<AddWatchAccountScreen />);
  await fireEvent.changeText(
    screen.getByPlaceholderText('Enter address (58 characters)'),
    WATCH_ADDRESS
  );
  await fireEvent.changeText(
    screen.getByPlaceholderText('e.g., Trading Account, Cold Storage'),
    'My watch'
  );
  return screen;
}
async function submitWatch(screen: Awaited<ReturnType<typeof render>>) {
  await fireEvent.press(screen.getAllByText('Add Watch Account').at(-1)!);
}

it('pins Add Watch Account, requires a valid address and ignores presses while adding', async () => {
  let finish!: () => void;
  mockAddWatchAccount.mockReturnValueOnce(
    new Promise<void>((resolve) => {
      finish = resolve;
    })
  );
  const view = await render(
    <TabBarInsets bottom={34}>
      <AddWatchAccountScreen />
    </TabBarInsets>
  );
  const input = view.getByPlaceholderText('Enter address (58 characters)');
  const add = () => view.getByRole('button', { name: 'Add Watch Account' });
  expectPinnedAction(
    input,
    view.getByTestId('add-watch-account-footer'),
    add(),
    undefined
  );
  expect(add()).toBeDisabled();
  await fireEvent.changeText(input, WATCH_ADDRESS);
  expect(add()).toBeEnabled();
  await act(async () => {
    void fireEvent.press(add());
  });
  expect(add()).toBeDisabled();
  await fireEvent.press(add());
  expect(mockAddWatchAccount).toHaveBeenCalledTimes(1);
  expect(mockAddWatchAccount).toHaveBeenCalledWith(
    expect.objectContaining({ address: WATCH_ADDRESS })
  );
  await act(async () => finish());
});

it('keeps Add Watch Account inline during onboarding outside tabs', async () => {
  // Exercise the real wrapper because the shared mock always separates the footer.
  const module = '@/components/common/KeyboardAwareScrollView';
  jest.replaceProperty(
    jest.requireMock(module),
    'default',
    jest.requireActual(module).default
  );
  const view = await renderWatch(true);
  const scroll = formScroll(
    view.getByPlaceholderText('Enter address (58 characters)')
  );
  expect(scroll).toContainElement(
    view.getByRole('button', { name: 'Add Watch Account' })
  );
  expect(view.queryByTestId('add-watch-account-footer')).toBeNull();
  expect(view.queryByTestId('tab-keyboard-spacer')).toBeNull();
});

describe('watch onboarding decision', () => {
  it('routes an orphan PIN to SecuritySetup with one watch account', async () => {
    const screen = await renderWatch(true);
    await submitWatch(screen);
    expect(mockNavigation.navigate).toHaveBeenCalledTimes(1);
    expect(mockNavigation.navigate).toHaveBeenCalledWith('SecuritySetup', {
      source: 'watch',
      accounts: [
        {
          id: expect.stringMatching(/^watch-/),
          address: WATCH_ADDRESS,
          name: 'My watch',
          type: 'watch',
          isValid: true,
          isDuplicate: false,
        },
      ],
    });
    expect(onboardingNeedsSecuritySetup).toHaveBeenCalledTimes(1);
    expect(AccountSecureStorage.hasPin).not.toHaveBeenCalled();
    expectNoDirectImport();
  });

  it('adds the watch account with a key-bearing PIN and continues to Main', async () => {
    jest.mocked(onboardingNeedsSecuritySetup).mockResolvedValue(false);
    const screen = await renderWatch(true);
    await submitWatch(screen);
    expect(mockAddWatchAccount).toHaveBeenCalledTimes(1);
    expect(mockAddWatchAccount).toHaveBeenCalledWith({
      type: AccountType.WATCH,
      address: WATCH_ADDRESS,
      label: 'My watch',
      notes: undefined,
    });
    expect(onboardingNeedsSecuritySetup).toHaveBeenCalledTimes(1);
    expect(AccountSecureStorage.hasPin).not.toHaveBeenCalled();
    await pressAlert('Success', 'OK');
    expect(mockNavigation.navigate).toHaveBeenCalledTimes(1);
    expect(mockNavigation.navigate).toHaveBeenCalledWith('Main');
  });

  it('keeps the PIN of a real watch-only wallet reached with isOnboarding:true and adds directly', async () => {
    const existing = {
      id: 'existing-watch',
      type: AccountType.WATCH,
      address: 'existing-address',
    };
    const wallet = { accounts: [existing] };
    const pin = 'fake-existing-pin';
    jest
      .mocked(AccountSecureStorage.hasPinStrict)
      .mockImplementation(async () => Boolean(pin));
    jest
      .mocked(storage.getItem)
      .mockImplementation(async () => JSON.stringify(wallet));
    const realWallet =
      jest.requireActual('@/services/wallet').MultiAccountWalletService;
    jest
      .mocked(MultiAccountWalletService.hasWalletWithAccountsStrict)
      .mockImplementation(() => realWallet.hasWalletWithAccountsStrict());
    jest
      .mocked(MultiAccountWalletService.hasKeyBearingAccountStrict)
      .mockImplementation(() => realWallet.hasKeyBearingAccountStrict());
    jest
      .mocked(onboardingNeedsSecuritySetup)
      .mockImplementation(
        jest.requireActual('@/services/secure/orphanPin')
          .onboardingNeedsSecuritySetup
      );
    mockAddWatchAccount.mockImplementation(async (request) => {
      wallet.accounts.push({
        id: 'added-watch',
        type: request.type,
        address: request.address,
      });
    });
    const screen = await renderWatch(true);
    await submitWatch(screen);
    expect(mockAddWatchAccount).toHaveBeenCalledTimes(1);
    expect(wallet.accounts).toEqual([
      existing,
      { id: 'added-watch', type: AccountType.WATCH, address: WATCH_ADDRESS },
    ]);
    expect(AccountSecureStorage.deletePin).not.toHaveBeenCalled();
    expect(AccountSecureStorage.setupPin).not.toHaveBeenCalled();
    await pressAlert('Success', 'OK');
    expect(mockNavigation.navigate).toHaveBeenCalledWith('Main');
    expect(mockNavigation.navigate).not.toHaveBeenCalledWith(
      'SecuritySetup',
      expect.anything()
    );
  });

  it('alerts on a rejected check, imports nothing, and releases loading', async () => {
    jest
      .mocked(onboardingNeedsSecuritySetup)
      .mockRejectedValueOnce(new Error('strict read failed'));
    const screen = await renderWatch(true);
    await submitWatch(screen);
    expect(Alert.alert).toHaveBeenCalledWith(
      'Error',
      'strict read failed',
      undefined
    );
    expectNoDirectImport();
    expect(mockNavigation.navigate).not.toHaveBeenCalled();
    await submitWatch(screen);
    expect(onboardingNeedsSecuritySetup).toHaveBeenCalledTimes(2);
    expect(mockNavigation.navigate).toHaveBeenCalledWith(
      'SecuritySetup',
      expect.anything()
    );
  });

  it('outside onboarding preserves direct add and back without a PIN check', async () => {
    const screen = await renderWatch(false);
    await submitWatch(screen);
    expect(mockAddWatchAccount).toHaveBeenCalledTimes(1);
    expect(onboardingNeedsSecuritySetup).not.toHaveBeenCalled();
    expect(AccountSecureStorage.hasPin).not.toHaveBeenCalled();
    await pressAlert('Success', 'OK');
    expect(mockNavigation.goBack).toHaveBeenCalledTimes(1);
    expect(mockNavigation.navigate).not.toHaveBeenCalled();
  });
});

async function renderLedger(
  isOnboarding: boolean,
  secondAccount?: LedgerAccountDiscoveryResult
) {
  if (secondAccount) {
    jest
      .mocked(MultiAccountWalletService.detectLedgerAccounts)
      .mockResolvedValueOnce([mockLedgerAccount, secondAccount]);
  }
  const screen = await render(
    <LedgerAccountImportScreen
      navigation={mockNavigation as never}
      route={{ params: { isOnboarding } } as never}
    />
  );
  await waitFor(() =>
    expect(
      MultiAccountWalletService.detectLedgerAccounts
    ).toHaveBeenCalledTimes(1)
  );
  if (secondAccount) {
    await fireEvent.press(screen.getByText('Select second account'));
  }
  await fireEvent.press(screen.getByText('Import Ledger selection'));
  return screen;
}
function expectOnlyLedgerImport() {
  expectNoDirectImport();
  // Ledger imports before completion; finishing must never import again.
  expect(MultiAccountWalletService.importLedgerAccount).toHaveBeenCalledTimes(
    1
  );
}

describe('Ledger onboarding completion decision', () => {
  const secondAccount = {
    ...mockLedgerAccount,
    derivationIndex: 1,
    derivationPath: "m/44'/283'/1'/0/0",
    address: 'B'.repeat(58),
    publicKey: '01'.repeat(32),
  };
  let pinPresent: boolean;
  let accountCount: number;
  let events: string[];

  beforeEach(() => {
    pinPresent = true;
    accountCount = 0;
    events = [];
    jest
      .mocked(AccountSecureStorage.hasPinStrict)
      .mockImplementation(async () => pinPresent);
    jest
      .mocked(MultiAccountWalletService.hasWalletWithAccountsStrict)
      .mockImplementation(async () => accountCount > 0);
    jest
      .mocked(onboardingNeedsSecuritySetup)
      .mockImplementation(
        jest.requireActual('@/services/secure/orphanPin')
          .onboardingNeedsSecuritySetup
      );
    jest.mocked(clearOrphanPin).mockImplementation(async () => {
      events.push('heal');
      pinPresent = false;
    });
    jest
      .mocked(MultiAccountWalletService.importLedgerAccount)
      .mockImplementation(async () => {
        events.push('import');
        accountCount += 1;
        return {} as never;
      });
  });

  it('searches only for the accounts that were imported', async () => {
    jest
      .mocked(MultiAccountWalletService.importLedgerAccount)
      .mockRejectedValueOnce(new Error('import failed'));

    await renderLedger(true, secondAccount);
    await pressAlert('Ledger Import Complete', 'Search for Rekeyed Accounts');

    expect(mockLedgerDiscovery).toHaveBeenLastCalledWith([secondAccount]);
  });

  it('offers only OK and skips rescanning when both Ledger imports fail', async () => {
    jest
      .mocked(MultiAccountWalletService.importLedgerAccount)
      .mockRejectedValue(new Error('import failed'));

    await renderLedger(true, secondAccount);

    expect(Alert.alert).toHaveBeenLastCalledWith(
      'Import Failed',
      'None of the 2 selected Ledger accounts could be imported. They are still selected, so you can try again.',
      [{ text: 'OK' }]
    );
    expect(mockRefresh).toHaveBeenCalledTimes(1);
    expect(
      MultiAccountWalletService.detectLedgerAccounts
    ).toHaveBeenCalledTimes(1);
  });

  it('heals an orphan PIN before importing, then replaces with SecuritySetup', async () => {
    await renderLedger(true);
    expect(events).toEqual(['heal', 'import']);
    expect(pinPresent).toBe(false);
    expect(clearOrphanPin).toHaveBeenCalledTimes(1);
    expect(mockNavigation.replace).not.toHaveBeenCalled();
    await pressAlert('Ledger Import Complete', 'Continue');
    expect(mockNavigation.replace).toHaveBeenCalledTimes(1);
    expect(mockNavigation.replace).toHaveBeenCalledWith('SecuritySetup', {
      source: 'ledger',
    });
    expect(mockNavigation.navigate).not.toHaveBeenCalled();
    expectOnlyLedgerImport();
  });

  it.each(['Continue', 'discovery complete'])(
    'keeps a PIN that a found key needs, imports, then asks for it in SecuritySetup (%s)',
    async (completion) => {
      jest.mocked(clearOrphanPin).mockImplementation(async () => {
        events.push('heal');
        throw new FoundKeyNeedsPinError();
      });
      const screen = await renderLedger(true);
      expect(events).toEqual(['heal', 'import']);
      expect(pinPresent).toBe(true);
      expect(Alert.alert).not.toHaveBeenCalledWith(
        'Import Failed',
        expect.anything()
      );
      if (completion === 'Continue') {
        await pressAlert('Ledger Import Complete', 'Continue');
      } else {
        await pressAlert(
          'Ledger Import Complete',
          'Search for Rekeyed Accounts'
        );
        await fireEvent.press(screen.getByText('Complete discovery'));
        await pressAlert('All Done!', 'Continue');
      }
      expect(mockNavigation.replace).toHaveBeenCalledTimes(1);
      expect(mockNavigation.replace).toHaveBeenCalledWith('SecuritySetup', {
        source: 'ledger',
      });
      expect(mockNavigation.navigate).not.toHaveBeenCalled();
      expect(AccountSecureStorage.deletePin).not.toHaveBeenCalled();
      expect(AccountSecureStorage.setupPin).not.toHaveBeenCalled();
      expectOnlyLedgerImport();
    }
  );

  it('imports a fresh no-PIN wallet without invoking the healer', async () => {
    pinPresent = false;
    await renderLedger(true);
    expect(clearOrphanPin).not.toHaveBeenCalled();
    await pressAlert('Ledger Import Complete', 'Continue');
    expect(mockNavigation.replace).toHaveBeenCalledWith('SecuritySetup', {
      source: 'ledger',
    });
    expectOnlyLedgerImport();
  });

  it('a second batch uses normal no-PIN setup after the first batch heals', async () => {
    const screen = await renderLedger(true);
    await pressAlert('Ledger Import Complete', 'Search for Rekeyed Accounts');
    await fireEvent.press(screen.getByLabelText('Back'));
    await fireEvent.press(screen.getByText('Import Ledger selection'));
    expect(accountCount).toBe(2);
    expect(pinPresent).toBe(false);
    expect(events).toEqual(['heal', 'import', 'import']);
    expect(clearOrphanPin).toHaveBeenCalledTimes(1);
    await pressAlert('Ledger Import Complete', 'Continue');
    expect(mockNavigation.replace).toHaveBeenCalledWith('SecuritySetup', {
      source: 'ledger',
    });
    expect(mockNavigation.navigate).not.toHaveBeenCalled();
  });

  it('an interrupted completion can resume from persisted no-PIN state', async () => {
    const screen = await renderLedger(true);
    await screen.unmount();
    jest.mocked(MultiAccountWalletService.detectLedgerAccounts).mockClear();
    await renderLedger(true);
    expect(clearOrphanPin).toHaveBeenCalledTimes(1);
    expect(pinPresent).toBe(false);
    await pressAlert('Ledger Import Complete', 'Continue');
    expect(mockNavigation.replace).toHaveBeenCalledWith('SecuritySetup', {
      source: 'ledger',
    });
  });

  it.each([true, false])(
    'never heals a wallet with accounts (PIN present: %s)',
    async (hasPin) => {
      pinPresent = hasPin;
      accountCount = 1;
      await renderLedger(true);
      expect(clearOrphanPin).not.toHaveBeenCalled();
      await pressAlert('Ledger Import Complete', 'Continue');
      if (hasPin) {
        expect(mockNavigation.navigate).toHaveBeenCalledWith('Main');
        expect(mockNavigation.replace).not.toHaveBeenCalled();
      } else {
        expect(mockNavigation.replace).toHaveBeenCalledWith('SecuritySetup', {
          source: 'ledger',
        });
      }
      expectOnlyLedgerImport();
    }
  );

  it.each<
    [
      string,
      (screen: Awaited<ReturnType<typeof renderLedger>>) => Promise<void>,
    ]
  >([
    [
      'Continue after the import',
      () => pressAlert('Ledger Import Complete', 'Continue'),
    ],
    [
      'Continue after the search',
      async (screen) => {
        await pressAlert(
          'Ledger Import Complete',
          'Search for Rekeyed Accounts'
        );
        await fireEvent.press(screen.getByText('Complete discovery'));
        await pressAlert('All Done!', 'Continue');
      },
    ],
    [
      'Skip and Continue',
      async (screen) => {
        await pressAlert(
          'Ledger Import Complete',
          'Search for Rekeyed Accounts'
        );
        await fireEvent.press(screen.getByText('Skip discovery'));
        await pressAlert('Skip Auth Discovery', 'Skip and Continue');
      },
    ],
  ])(
    '%s says when the next step cannot be opened, and Try Again opens it',
    async (_name, proceed) => {
      jest.spyOn(console, 'error').mockImplementation(() => {});
      const screen = await renderLedger(true);
      jest
        .mocked(onboardingNeedsSecuritySetup)
        .mockRejectedValueOnce(new Error('strict read failed'));
      await proceed(screen);
      expect(mockNavigation.replace).not.toHaveBeenCalled();
      const [title, message, buttons] = jest
        .mocked(Alert.alert)
        .mock.calls.at(-1)!;
      expect([title, message]).toEqual([
        "Couldn't Continue",
        "The next step couldn't be opened. Accounts you imported are saved. Try again.",
      ]);
      expect(buttons?.map(({ text }) => text)).toEqual(['Cancel', 'Try Again']);

      await pressAlert("Couldn't Continue", 'Try Again');
      expect(mockNavigation.replace).toHaveBeenCalledWith('SecuritySetup', {
        source: 'ledger',
      });
      expectOnlyLedgerImport();
    }
  );

  it('healer rejection imports nothing and shows the unverifiable message', async () => {
    jest
      .mocked(clearOrphanPin)
      .mockRejectedValueOnce(new Error(ORPHAN_PIN_UNVERIFIABLE_MESSAGE));
    const screen = await renderLedger(true);
    expect(
      MultiAccountWalletService.importLedgerAccount
    ).not.toHaveBeenCalled();
    expect(mockRefresh).not.toHaveBeenCalled();
    expect(pinPresent).toBe(true);
    expect(Alert.alert).toHaveBeenCalledWith(
      'Import Failed',
      ORPHAN_PIN_UNVERIFIABLE_MESSAGE
    );
    expect(mockNavigation.replace).not.toHaveBeenCalled();
    expect(mockNavigation.navigate).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByText('Import Ledger selection'));
    expect(events).toEqual(['heal', 'import']);
  });

  it('a rejected pre-import check imports nothing and releases loading for retry', async () => {
    jest
      .mocked(onboardingNeedsSecuritySetup)
      .mockRejectedValueOnce(new Error('strict read failed'));
    const screen = await renderLedger(true);
    expect(
      MultiAccountWalletService.importLedgerAccount
    ).not.toHaveBeenCalled();
    expect(clearOrphanPin).not.toHaveBeenCalled();
    expect(mockRefresh).not.toHaveBeenCalled();
    expect(Alert.alert).toHaveBeenCalledWith(
      'Import Failed',
      'strict read failed'
    );
    expect(mockNavigation.replace).not.toHaveBeenCalled();
    expect(mockNavigation.navigate).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByText('Import Ledger selection'));
    expectOnlyLedgerImport();
  });

  it.each(['Continue', 'Skip and Continue', 'discovery complete'])(
    'uses persisted no-PIN state through %s',
    async (completion) => {
      const screen = await renderLedger(true);
      if (completion === 'Continue') {
        await pressAlert('Ledger Import Complete', 'Continue');
      } else {
        await pressAlert(
          'Ledger Import Complete',
          'Search for Rekeyed Accounts'
        );
        if (completion === 'Skip and Continue') {
          await fireEvent.press(screen.getByText('Skip discovery'));
          await pressAlert('Skip Auth Discovery', 'Skip and Continue');
        } else {
          await fireEvent.press(screen.getByText('Complete discovery'));
          await pressAlert('All Done!', 'Continue');
        }
      }
      expect(mockNavigation.replace).toHaveBeenCalledWith('SecuritySetup', {
        source: 'ledger',
      });
      expect(mockNavigation.navigate).not.toHaveBeenCalled();
      expect(events).toEqual(['heal', 'import']);
      expectOnlyLedgerImport();
    }
  );

  it('outside onboarding preserves back without checking or healing the PIN', async () => {
    const screen = await renderLedger(false);
    await pressAlert('Ledger Import Complete', 'Search for Rekeyed Accounts');
    await fireEvent.press(screen.getByText('Skip discovery'));
    await pressAlert('Skip Auth Discovery', 'Skip');
    expect(mockNavigation.goBack).toHaveBeenCalledTimes(1);
    expect(mockNavigation.navigate).not.toHaveBeenCalled();
    expect(mockNavigation.replace).not.toHaveBeenCalled();
    expect(onboardingNeedsSecuritySetup).not.toHaveBeenCalled();
    expect(clearOrphanPin).not.toHaveBeenCalled();
    expect(AccountSecureStorage.hasPin).not.toHaveBeenCalled();
    expectOnlyLedgerImport();
  });
});

describe('QR camera handoff', () => {
  it.each([true, false, undefined])(
    'forwards isOnboarding = %s to preview',
    async (isOnboarding) => {
      const accounts: ScannedAccount[] = [
        {
          id: 'scanned-watch',
          type: 'watch',
          address: WATCH_ADDRESS,
          isValid: true,
        },
      ];
      jest.spyOn(AccountQRParser, 'parseQRContent').mockResolvedValue({
        isAccountData: true,
        accounts,
      });
      const screen = await render(
        <QRAccountImportScreen
          navigation={mockNavigation as never}
          route={{ params: { isOnboarding } } as never}
        />
      );
      await fireEvent(screen.getByTestId('camera'), 'barcodeScanned', {
        data: 'fake-qr-content',
      });
      expect(AccountQRParser.parseQRContent).toHaveBeenCalledWith(
        'fake-qr-content',
        mockExistingAccounts
      );
      expect(mockNavigation.navigate).toHaveBeenCalledTimes(1);
      expect(mockNavigation.navigate).toHaveBeenCalledWith(
        'AccountImportPreview',
        { accounts, source: 'qr', isOnboarding }
      );
      expect(
        screen.getByTestId('camera').props.onBarcodeScanned
      ).toBeUndefined();
      await act(async () => {
        mockFocusEffect.mock.calls.at(-1)?.[0]();
      });
      await fireEvent(screen.getByTestId('camera'), 'barcodeScanned', {
        data: 'second-fake-qr-content',
      });
      expect(AccountQRParser.parseQRContent).toHaveBeenCalledTimes(2);
      expect(mockNavigation.navigate).toHaveBeenCalledTimes(2);
    }
  );
});

it('TASK-514: direct QR import awaits refresh before Home', async () => {
  const events: string[] = [];
  let resolve!: () => void;
  const pending = new Promise<void>((done) => {
    resolve = done;
  });
  jest.mocked(onboardingNeedsSecuritySetup).mockResolvedValue(false);
  jest
    .mocked(MultiAccountWalletService.importStandardAccount)
    .mockImplementation(async () => {
      events.push('import');
      return {} as never;
    });
  mockRefresh.mockImplementation(() => {
    events.push('refresh');
    return pending;
  });
  mockNavigation.navigate.mockImplementation(() => {
    events.push('navigate');
  });
  await renderQRPreview(true);
  await pressAlert('Import Accounts', 'Import');
  const action = jest
    .mocked(Alert.alert)
    .mock.calls.findLast(
      ([title]) => title === 'Import Complete'
    )?.[2]?.[0].onPress;
  expect(action).toEqual(expect.any(Function));
  await act(async () => {
    void action?.();
  });
  expect(events).toEqual(['import', 'refresh']);
  expect(mockNavigation.navigate).not.toHaveBeenCalled();
  await act(async () => {
    resolve();
  });
  expect(events).toEqual(['import', 'refresh', 'navigate']);
  expect(mockNavigation.navigate).toHaveBeenCalledWith('Main', {
    screen: 'Home',
  });
});
