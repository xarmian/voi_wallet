import React from 'react';
import { Alert, AppState, AppStateStatus } from 'react-native';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import SettingsScreen from '../SettingsScreen';
import ShowRecoveryPhraseScreen from '../ShowRecoveryPhraseScreen';
import { AccountMetadata, AccountType } from '@/types/wallet';
import { AccountSecureStorage } from '@/services/secure/AccountSecureStorage';
import { SecureKeyManager } from '@/services/secure/keyManager';

let mockActive: AccountMetadata;
let mockAccounts: AccountMetadata[];
let mockParams: { accountAddress?: string };
const mockNavigate = jest.fn();
const mockGoBack = jest.fn();
const mockSecureScreen = jest.fn();
const mockNavigation = { navigate: mockNavigate, goBack: mockGoBack };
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
  useWalletStore: (selector: (state: object) => unknown) => selector({}),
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
const mockAuthSignals: (AbortSignal | undefined)[] = [];
let mockAuthFailure: string | null = null;
jest.mock('@/services/secure/freshAuth', () => {
  class FreshAuthError extends Error {
    code: string;
    constructor(code: string) {
      super(code);
      this.code = code;
    }
  }
  return {
    FreshAuthError,
    withFreshAuth: (
      _reason: string,
      fn: (cap: object) => unknown,
      opts?: { signal?: AbortSignal }
    ) => {
      mockAuthSignals.push(opts?.signal);
      if (mockAuthFailure) {
        return Promise.reject(new FreshAuthError(mockAuthFailure));
      }
      return Promise.resolve(fn({}));
    },
  };
});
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
  return function MockMnemonicDisplay({
    isBlurred,
    mnemonic,
  }: {
    isBlurred: boolean;
    mnemonic: string;
  }) {
    return (
      <Text>
        {isBlurred
          ? mnemonic
            ? 'phrase blurred with phrase'
            : 'phrase blurred'
          : `phrase visible ${mnemonic}`}
      </Text>
    );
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
  mockAuthFailure = null;
  mockAuthSignals.length = 0;
  mockActive = account();
  mockAccounts = [mockActive];
  mockParams = {};
  mockGoBack.mockReset();
  mockAllSelf = true;
  mockHintDelegated = false;
  mockFreshCheck.mockReset();
  probe.mockReset();
  probe.mockResolvedValue(false);
  jest.mocked(SecureKeyManager.revealMnemonic).mockResolvedValue('');
});

it('a cancelled prompt shows nothing and returns', async () => {
  mockAuthFailure = 'cancelled';
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const view = await render(<ShowRecoveryPhraseScreen />);
  await waitFor(() => expect(mockGoBack).toHaveBeenCalled());
  expect(alert).not.toHaveBeenCalled();
  expect(SecureKeyManager.revealMnemonic).not.toHaveBeenCalled();
  expect(view.queryByText('phrase blurred with phrase')).toBeNull();
  expect(view.queryByText(/phrase visible/)).toBeNull();
});

it('cancels the pending prompt when the screen unmounts', async () => {
  const view = await render(<ShowRecoveryPhraseScreen />);
  await waitFor(() => expect(mockAuthSignals.length).toBe(1));
  expect(mockAuthSignals[0]?.aborted).toBe(false);
  await view.unmount();
  expect(mockAuthSignals[0]?.aborted).toBe(true);
});

it('keeps the specific message for a non-authentication failure', async () => {
  jest
    .mocked(SecureKeyManager.revealMnemonic)
    .mockRejectedValue(
      new Error('This account type does not have a recovery phrase')
    );
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  await render(<ShowRecoveryPhraseScreen />);
  await waitFor(() =>
    expect(alert).toHaveBeenCalledWith(
      'Error',
      'This account type does not have a recovery phrase.',
      expect.any(Array)
    )
  );
});

it('clears the loaded phrase and returns after the app backgrounds', async () => {
  jest
    .mocked(SecureKeyManager.revealMnemonic)
    .mockResolvedValue('phrase-secret');
  const listeners: ((state: AppStateStatus) => void)[] = [];
  const listenerSpy = jest
    .spyOn(AppState, 'addEventListener')
    .mockImplementation((_event, listener) => {
      listeners.push(listener as (state: AppStateStatus) => void);
      return { remove: jest.fn() } as never;
    });
  const view = await render(<ShowRecoveryPhraseScreen />);
  await waitFor(() =>
    expect(view.getByText('phrase blurred with phrase')).toBeTruthy()
  );
  const readsBeforeBackground = jest.mocked(SecureKeyManager.revealMnemonic)
    .mock.calls.length;
  await act(async () => listeners[listeners.length - 1]('background'));
  expect(view.queryByText(/phrase visible phrase-secret/)).toBeNull();
  expect(view.queryByText('phrase blurred with phrase')).toBeNull();
  expect(mockGoBack).toHaveBeenCalled();
  expect(jest.mocked(SecureKeyManager.revealMnemonic)).toHaveBeenCalledTimes(
    readsBeforeBackground
  );
  listenerSpy.mockRestore();
});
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
    await fireEvent.press(view.getByText('Show Recovery Phrase'));
    expect(alert.mock.calls.length > 0).toBe(available);
    if (available) {
      await act(async () => alert.mock.calls[0][2]?.[1].onPress?.());
      expect(mockNavigate).toHaveBeenCalledWith('ShowRecoveryPhrase', {
        accountAddress: mockActive.address,
      });
    }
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
  const alert = jest.spyOn(Alert, 'alert');
  const view = await render(<SettingsScreen />);
  await fireEvent.press(view.getByText('Show Recovery Phrase'));
  expect(alert.mock.calls.length > 0).toBe(available);
});

it('Settings ignores a stale key probe after switching accounts', async () => {
  let resolve!: (value: boolean) => void;
  probe.mockReturnValueOnce(new Promise((done) => (resolve = done)));
  const view = await render(<SettingsScreen />);
  mockActive = account({ id: 'keyless' });
  await view.rerender(<SettingsScreen />);
  await act(async () => resolve(true));
  const alert = jest.spyOn(Alert, 'alert');
  await fireEvent.press(view.getByText('Show Recovery Phrase'));
  expect(alert).not.toHaveBeenCalled();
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
    const view = await render(<ShowRecoveryPhraseScreen />);
    expect(Boolean(view.queryByText(note))).toBe(type === AccountType.REKEYED);
    expect(SecureKeyManager.revealMnemonic).toHaveBeenCalledWith(
      'TARGET_ADDRESS',
      expect.anything()
    );
    expect(view.getByText('phrase blurred')).toBeTruthy();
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
    const view = await render(<ShowRecoveryPhraseScreen />);
    expect(Boolean(view.queryByText(note))).toBe(shown);
    expect(mockFreshCheck).toHaveBeenCalledWith('ORIGINAL_ADDRESS');
  }
);

it('checks the routed target, not the active account', async () => {
  mockActive = account({ type: AccountType.STANDARD });
  mockAccounts = [
    mockActive,
    account({ address: 'TARGET_ADDRESS', type: AccountType.STANDARD }),
  ];
  mockParams = { accountAddress: 'TARGET_ADDRESS' };
  await render(<ShowRecoveryPhraseScreen />);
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
  const view = await render(<ShowRecoveryPhraseScreen />);
  mockParams = { accountAddress: 'B_ADDRESS' };
  await view.rerender(<ShowRecoveryPhraseScreen />);
  expect(mockFreshCheck).not.toHaveBeenCalledWith('B_ADDRESS');
  expect(SecureKeyManager.revealMnemonic).not.toHaveBeenCalledWith('B_ADDRESS');
  expect(SecureKeyManager.revealMnemonic).toHaveBeenCalledWith(
    'A_ADDRESS',
    expect.anything()
  );
});

const postQuantumNote =
  'This phrase restores a post-quantum account in Voi Wallet. On a new device, set up the wallet first, then turn on Post-quantum accounts in Settings > Experimental Features and import the phrase. Other wallets that restore it will show a different, empty account.';

it('the note names the real toggle and the screen it is on', () => {
  const fs = require('fs');
  const path = require('path');
  const read = (file: string) =>
    fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
  expect(read('ExperimentalFeaturesScreen.tsx')).toContain(
    'label="Post-quantum accounts"'
  );
  expect(read('SettingsScreen.tsx')).toMatch(
    /label="Experimental Features"\s+onPress=\{\(\) => navigation\.navigate\('ExperimentalFeatures'\)\}/
  );
  expect(postQuantumNote).toContain(
    'Post-quantum accounts in Settings > Experimental Features'
  );
});

it('Settings offers the recovery phrase of a post-quantum account without a key probe', async () => {
  mockActive = account({ type: AccountType.FALCON, authAddress: undefined });
  const alert = jest.spyOn(Alert, 'alert');
  const view = await render(<SettingsScreen />);
  await fireEvent.press(view.getByText('Show Recovery Phrase'));
  expect(alert).toHaveBeenCalledTimes(1);
  await act(async () => alert.mock.calls[0][2]?.[1].onPress?.());
  expect(mockNavigate).toHaveBeenCalledWith('ShowRecoveryPhrase', {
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
    const view = await render(<ShowRecoveryPhraseScreen />);
    expect(Boolean(view.queryByText(postQuantumNote))).toBe(shown);
    expect(SecureKeyManager.revealMnemonic).toHaveBeenCalledWith(
      'ORIGINAL_ADDRESS',
      expect.anything()
    );
  }
);
