import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';
import SettingsScreen from '../SettingsScreen';
import RecoveryPhraseScreen from '@/screens/wallet/RecoveryPhraseScreen';
import { AccountMetadata, AccountType } from '@/types/wallet';
import { AccountSecureStorage } from '@/services/secure/AccountSecureStorage';
import { SecureKeyManager } from '@/services/secure/keyManager';

let mockActive: AccountMetadata;
let mockAccounts: AccountMetadata[];
let mockParams: { accountAddress?: string };
const mockNavigate = jest.fn();
const mockGoBack = jest.fn();
const mockSecureScreen = jest.fn();
const mockNavigation = {
  navigate: mockNavigate,
  goBack: mockGoBack,
  addListener: () => () => {},
};
// TASK-478: the found-accounts row reads storage on focus; not under test here.
jest.mock('@/hooks/useFoundAccountsSummary', () => ({
  useFoundAccountsSummary: () => ({
    summary: null,
    error: false,
    reload: jest.fn(),
  }),
}));
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => mockNavigation,
  useRoute: () => ({ params: mockParams }),
}));
jest.mock('@/store/walletStore', () => ({
  useActiveAccount: () => mockActive,
  useAccounts: () => mockAccounts,
  useWalletSettings: () => ({}),
  useWalletStore: (selector: (state: object) => unknown) =>
    selector({ wallet: { accounts: mockAccounts } }),
}));
let mockAllSelf: boolean;
let mockHintDelegated: boolean;
const mockFreshCheck = jest.fn();
jest.mock('@/store/useFreshRekeyCheck', () => ({
  useFreshRekeyCheck: (address: string | undefined) => {
    mockFreshCheck(address);
    return { allSelf: mockAllSelf };
  },
}));
jest.mock('@/store/rekeyDisplayStatus', () => ({
  useRekeyDisplayDelegatedAnywhere: () => mockHintDelegated,
}));
jest.mock('@/store/networkStore', () => ({
  useIsCurrentNetworkHealthy: () => true,
}));
jest.mock('@/services/secure/AccountSecureStorage', () => ({
  AccountSecureStorage: { probeSecretPresenceStrict: jest.fn() },
}));
jest.mock('@/services/secure/keyManager', () => ({
  SecureKeyManager: { revealMnemonic: jest.fn() },
}));
jest.mock('@/services/secure/freshAuth', () => ({
  withFreshAuth: async (_reason: string, fn: (cap: object) => unknown) =>
    fn({}),
}));
jest.mock('@/hooks/useSecureScreen', () => ({
  useSecureScreen: () => mockSecureScreen(),
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('@/components/common/UniversalHeader', () => () => null);
jest.mock('@/components/account/AccountListModal', () => () => null);
jest.mock('@/components/account/AddAccountModal', () => () => null);
jest.mock('@/components/account/RenameAccountModal', () => () => null);
jest.mock('@/components/network/NetworkIndicator', () => () => null);
jest.mock('@/components/common/NFTBackground', () => ({
  NFTBackground: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/components/common/GlassCard', () => ({
  GlassCard: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/components/wallet/MnemonicDisplay', () => {
  const { Text } = require('react-native');
  return function MockMnemonicDisplay({ mnemonic }: { mnemonic: string }) {
    return <Text>{`phrase visible ${mnemonic}`}</Text>;
  };
});

const probe = jest.mocked(AccountSecureStorage.probeSecretPresenceStrict);
const note =
  "This phrase restores this account's original key. It does not recover the current signing authority on networks where the account is rekeyed.";
const account = (overrides: object = {}): AccountMetadata =>
  ({
    id: 'original',
    address: 'ORIGINAL_ADDRESS',
    type: AccountType.REKEYED,
    authAddress: 'SIGNER_ADDRESS',
    originalOwner: false,
    ...overrides,
  }) as AccountMetadata;

beforeEach(() => {
  mockActive = account();
  mockAccounts = [mockActive];
  mockParams = {};
  mockAllSelf = true;
  mockHintDelegated = false;
  mockFreshCheck.mockReset();
  probe.mockReset();
  probe.mockResolvedValue(false);
  jest
    .mocked(SecureKeyManager.revealMnemonic)
    .mockResolvedValue('fixture phrase');
});

const openPhrase = async () => {
  const view = await render(<RecoveryPhraseScreen />);
  await fireEvent.press(view.getByLabelText('Show my phrase'));
  expect(view.getByText(/phrase visible/)).toBeTruthy();
  return view;
};
afterEach(() => jest.restoreAllMocks());

// originalOwner can outlive the key and a probe error is not custody, so
// only a present probe opens the phrase (TASK-425 U4; TASK-430).
it.each([
  ['owner', true, true, true],
  ['stale owner', true, false, false],
  ['owner error', true, new Error('locked'), false],
  ['present', false, true, true],
  ['absent', false, false, false],
  ['error', false, new Error('locked'), false],
] as const)(
  'Settings phrase access for REKEYED %s',
  async (_name, owner, result, available) => {
    mockActive = account({ originalOwner: owner });
    if (result instanceof Error) probe.mockRejectedValue(result);
    else probe.mockResolvedValue(result);
    const alert = jest.spyOn(Alert, 'alert');
    const view = await render(<SettingsScreen />);
    await fireEvent.press(view.getByText('Recovery Phrase'));
    expect(mockNavigate.mock.calls).toEqual(
      available
        ? [['RecoveryPhrase', { accountAddress: mockActive.address }]]
        : []
    );
    // The screen itself says to find a private spot, so nothing asks first.
    expect(alert).not.toHaveBeenCalled();
    expect(probe).toHaveBeenCalledWith(mockActive.id);
  }
);

it.each([
  [AccountType.STANDARD, true],
  [AccountType.WATCH, false],
  [AccountType.LEDGER, false],
  [AccountType.REMOTE_SIGNER, false],
])('Settings keeps %s phrase access unchanged', async (type, available) => {
  mockActive = account({ type });
  const view = await render(<SettingsScreen />);
  await fireEvent.press(view.getByText('Recovery Phrase'));
  expect(mockNavigate).toHaveBeenCalledTimes(available ? 1 : 0);
});

it('Settings ignores a stale key probe after switching accounts', async () => {
  let resolve!: (value: boolean) => void;
  probe.mockReturnValueOnce(new Promise((done) => (resolve = done)));
  const view = await render(<SettingsScreen />);
  mockActive = account({ id: 'keyless' });
  await view.rerender(<SettingsScreen />);
  await act(async () => resolve(true));
  await fireEvent.press(view.getByText('Recovery Phrase'));
  expect(mockNavigate).not.toHaveBeenCalled();
});

it.each([AccountType.REKEYED, AccountType.STANDARD])(
  'reveal wording follows the targeted %s account',
  async (type) => {
    // Explicit route targets another account, independent of the active type.
    mockActive = account({
      type:
        type === AccountType.REKEYED
          ? AccountType.STANDARD
          : AccountType.REKEYED,
    });
    mockAccounts = [mockActive, account({ address: 'TARGET_ADDRESS', type })];
    mockParams = { accountAddress: 'TARGET_ADDRESS' };
    const view = await openPhrase();
    expect(Boolean(view.queryByText(note))).toBe(type === AccountType.REKEYED);
    expect(SecureKeyManager.revealMnemonic).toHaveBeenCalledWith(
      'TARGET_ADDRESS',
      expect.anything(),
      'reveal_recovery_phrase'
    );
    expect(mockSecureScreen).toHaveBeenCalled();
  }
);

// TASK-458: a pending rekey that lands later leaves the record STANDARD, so
// the warning follows fresh chain reads per network, not only the persisted
// type. Only a fresh 'self' on every network hides it (useFreshRekeyCheck
// owns that rule; its own test covers pending, failed and empty lists).
it.each([
  ['fresh reads all self, no hint', AccountType.STANDARD, true, false, false],
  ['fresh reads not all self', AccountType.STANDARD, false, false, true],
  // The display hint can only add the warning, never hide it.
  [
    'all self but the hint says delegated',
    AccountType.STANDARD,
    true,
    true,
    true,
  ],
  ['not all self, hint absent', AccountType.STANDARD, false, false, true],
  // The persisted REKEYED branch still shows it on its own.
  [
    'a REKEYED record whose fresh reads are all self',
    AccountType.REKEYED,
    true,
    false,
    true,
  ],
] as const)(
  '%s: warning shown = %s',
  async (_name, type, allSelf, hint, shown) => {
    mockActive = account({ type, authAddress: undefined });
    mockAccounts = [mockActive];
    mockAllSelf = allSelf;
    mockHintDelegated = hint;
    const view = await render(<RecoveryPhraseScreen />);
    // The check starts with the unlock, so each one reads again.
    expect(mockFreshCheck).not.toHaveBeenCalledWith('ORIGINAL_ADDRESS');
    await fireEvent.press(view.getByLabelText('Show my phrase'));
    expect(mockFreshCheck).toHaveBeenCalledWith('ORIGINAL_ADDRESS');
    expect(Boolean(view.queryByText(note))).toBe(shown);
    const order = JSON.stringify(view.toJSON());
    if (shown)
      expect(order.indexOf('original key')).toBeLessThan(
        order.indexOf('phrase visible')
      );
  }
);

it('checks the routed target, not the active account', async () => {
  mockActive = account({ type: AccountType.STANDARD });
  mockAccounts = [
    mockActive,
    account({ address: 'TARGET_ADDRESS', type: AccountType.STANDARD }),
  ];
  mockParams = { accountAddress: 'TARGET_ADDRESS' };
  await openPhrase();
  expect(mockFreshCheck).toHaveBeenCalledWith('TARGET_ADDRESS');
  expect(mockFreshCheck).not.toHaveBeenCalledWith('ORIGINAL_ADDRESS');
});

// Codex pass A M2: a later route change must not pair one account's phrase
// with another account's warning decision. The target is pinned at mount.
it('pins the target for the screen lifetime', async () => {
  mockActive = account({ type: AccountType.STANDARD });
  mockAccounts = [
    mockActive,
    account({ address: 'A_ADDRESS', type: AccountType.STANDARD }),
    account({ address: 'B_ADDRESS', type: AccountType.STANDARD }),
  ];
  mockParams = { accountAddress: 'A_ADDRESS' };
  const view = await render(<RecoveryPhraseScreen />);
  mockParams = { accountAddress: 'B_ADDRESS' };
  await view.rerender(<RecoveryPhraseScreen />);
  await fireEvent.press(view.getByLabelText('Show my phrase'));
  expect(mockFreshCheck).not.toHaveBeenCalledWith('B_ADDRESS');
  expect(SecureKeyManager.revealMnemonic).not.toHaveBeenCalledWith(
    'B_ADDRESS',
    expect.anything(),
    expect.anything()
  );
  expect(SecureKeyManager.revealMnemonic).toHaveBeenCalledWith(
    'A_ADDRESS',
    expect.anything(),
    'reveal_recovery_phrase'
  );
});

const postQuantumNote =
  'This phrase restores a post-quantum account in Voi Wallet, on a device that supports post-quantum accounts. Other wallets that restore it will show a different, empty account.';

it('Settings offers the recovery phrase of a post-quantum account without a key probe', async () => {
  mockActive = account({ type: AccountType.FALCON, authAddress: undefined });
  const view = await render(<SettingsScreen />);
  await fireEvent.press(view.getByText('Recovery Phrase'));
  expect(mockNavigate).toHaveBeenCalledWith('RecoveryPhrase', {
    accountAddress: mockActive.address,
  });
  expect(probe).not.toHaveBeenCalled();
});

it.each([
  [AccountType.FALCON, true],
  [AccountType.STANDARD, false],
])(
  'the recovery-phrase screen of a %s account shows the post-quantum note: %s',
  async (type, shown) => {
    mockActive = account({ type, authAddress: undefined });
    mockAccounts = [mockActive];
    const view = await openPhrase();
    expect(Boolean(view.queryByText(postQuantumNote))).toBe(shown);
    const order = JSON.stringify(view.toJSON());
    if (shown)
      expect(order.indexOf(postQuantumNote)).toBeLessThan(
        order.indexOf('phrase visible')
      );
    expect(SecureKeyManager.revealMnemonic).toHaveBeenCalledWith(
      'ORIGINAL_ADDRESS',
      expect.anything(),
      'reveal_recovery_phrase'
    );
  }
);
