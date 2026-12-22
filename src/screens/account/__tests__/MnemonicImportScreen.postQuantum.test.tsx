/**
 * On any device but a signer, importing a phrase first resolves which
 * accounts it controls, then imports per the decision or asks. On the airgap
 * signer the flow is the standard one: no resolve and no extra network reads.
 *
 * SECURITY NOTE: obviously-fake words; BIP39 validation and the resolve are
 * mocked. No real key material is involved.
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';

const MOCK_MNEMONIC = Array(25).fill('fake').join(' ');

jest.mock('@/utils/bip39', () => ({
  BIP39Utils: {
    validateMnemonicWords: jest.fn(() => true),
    getMnemonicFromWords: jest.fn(() => MOCK_MNEMONIC),
    isValidWord: jest.fn(() => true),
    getWordSuggestions: jest.fn(() => []),
  },
}));

const mockAssertNotInWallet = jest.fn(async (_m: string) => {});
const mockImportable = jest.fn(async (a: string[]) => a);
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: {
    assertMnemonicNotInWalletStrict: (m: string) => mockAssertNotInWallet(m),
    importableAddressesStrict: (a: string[]) => mockImportable(a),
  },
}));
const mockHasPin = jest.fn(async () => true);
jest.mock('@/services/secure', () => ({
  AccountSecureStorage: { hasPin: () => mockHasPin() },
}));

const mockImportAccount = jest.fn(async (_r: unknown) => ({ id: 'a' }));
const mockImportFalcon = jest.fn();
const mockRepairRekeyed = jest.fn();
jest.mock('@/store/walletStore', () => {
  const state = () => ({
    importAccount: mockImportAccount,
    importFalconAccount: mockImportFalcon,
    repairRekeyedKey: mockRepairRekeyed,
  });
  const useWalletStore = (selector: (s: unknown) => unknown) =>
    selector(state());
  useWalletStore.getState = state;
  return { useWalletStore };
});

let mockSignerMode = false;
jest.mock('@/store/remoteSignerStore', () => ({
  useIsSignerMode: () => mockSignerMode,
}));
jest.mock('@/services/secure/falcon/falconReady', () => ({
  startFalconSelfTest: jest.fn(async () => true),
}));

const mockResolve = jest.fn();
jest.mock('@/services/wallet/phraseResolve', () => ({
  resolvePhrase: (m: string) => mockResolve(m),
  plannedAddresses: jest.requireActual('@/services/wallet/phraseResolve')
    .plannedAddresses,
  PhraseCheckNotReadyError: jest.requireActual(
    '@/services/wallet/phraseResolve'
  ).PhraseCheckNotReadyError,
}));
const mockImportResolved = jest.fn();
const mockPark = jest.fn();
jest.mock('@/services/wallet/postQuantumRestore', () => ({
  importResolvedPhrase: (input: unknown) => mockImportResolved(input),
  parkPhraseResolution: (token: string, r: unknown) => mockPark(token, r),
}));

// Focus as React Navigation runs it: the effect runs when the screen is
// focused (here, on mount); its cleanup runs on blur, which `blur()` fires on
// demand, or on unmount.
const mockBlurs = new Set<() => void>();
jest.mock('@react-navigation/native', () => {
  const { useEffect } = require('react');
  return {
    CommonActions: { reset: jest.fn(), navigate: jest.fn((x) => x) },
    useFocusEffect: (effect: () => void | (() => void)) => {
      useEffect(() => {
        const cleanup = effect();
        if (typeof cleanup !== 'function') return undefined;
        mockBlurs.add(cleanup);
        return () => {
          if (mockBlurs.delete(cleanup)) cleanup();
        };
      }, [effect]);
    },
  };
});
function blur() {
  const cleanups = [...mockBlurs];
  mockBlurs.clear();
  cleanups.forEach((cleanup) => cleanup());
}
jest.mock('@react-navigation/bottom-tabs', () => ({
  BottomTabBarHeightContext: require('react').createContext(undefined),
}));
jest.mock('react-native-safe-area-context', () => {
  const { View } = require('react-native');
  return {
    SafeAreaView: View,
    useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  };
});
jest.mock('@/hooks/useSecureScreen', () => ({ useSecureScreen: () => {} }));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }), {
  virtual: true,
});

import MnemonicImportScreen from '../MnemonicImportScreen';
import { clearAllAccountSecrets } from '@/utils/accountQRParser';
import {
  PHRASE_ASK_COULD_NOT_CHECK_COPY,
  PHRASE_ASK_NO_ACTIVITY_COPY,
  PHRASE_FALCON_NOT_READY_COPY,
  PHRASE_RESOLVING_COPY,
} from '@/services/secure/falcon/postQuantum';
import { PhraseCheckNotReadyError } from '@/services/wallet/phraseResolve';
import { AccountExistsError } from '@/types/wallet';

const none = { status: 'no-state' };
function resolution(decision: unknown) {
  return {
    standard: { address: 'A_ADDR', byNetwork: { v: none } },
    postQuantum: { address: 'F_ADDR', salt: 3, byNetwork: { v: none } },
    postQuantumUnavailable: false,
    discoveryFailed: false,
    rekeyedOffers: [],
    legacy: null,
    decision,
  };
}

function makeNavigation() {
  return {
    navigate: jest.fn(),
    goBack: jest.fn(),
    canGoBack: jest.fn(() => true),
    getParent: jest.fn(() => ({ dispatch: jest.fn() })),
    dispatch: jest.fn(),
    getState: jest.fn(() => ({ type: 'stack', routes: [] })),
  };
}

async function open(params: unknown = { isOnboarding: true }) {
  const navigation = makeNavigation();
  const screen = await render(
    <MnemonicImportScreen
      navigation={navigation as never}
      route={{ params } as never}
    />
  );
  return { navigation, screen };
}

beforeEach(() => {
  mockSignerMode = false;
  mockHasPin.mockResolvedValue(true);
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});
afterEach(() => {
  clearAllAccountSecrets();
  jest.restoreAllMocks();
});

describe('on the airgap signer: the standard flow', () => {
  it('no resolve, the standard hand-off', async () => {
    mockSignerMode = true;
    const { navigation, screen } = await open();
    await fireEvent.press(screen.getByText('Import'));
    expect(mockResolve).not.toHaveBeenCalled();
    expect(navigation.navigate).toHaveBeenCalledWith('SecuritySetup', {
      mnemonicSecretId: expect.any(String),
      source: 'mnemonic',
      accountLabel: undefined,
      phraseTyped: true,
    });
  });

  it('PIN set: imports the standard account directly', async () => {
    mockSignerMode = true;
    const { screen } = await open({});
    await fireEvent.press(screen.getByText('Import'));
    expect(mockResolve).not.toHaveBeenCalled();
    expect(mockImportResolved).not.toHaveBeenCalled();
    expect(mockImportAccount).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'standard', mnemonic: MOCK_MNEMONIC })
    );
    expect(mockRepairRekeyed).not.toHaveBeenCalled();
  });

  describe('PIN set, and the account is already in the wallet', () => {
    const press = async () => {
      mockSignerMode = true;
      mockImportAccount.mockRejectedValueOnce(
        new AccountExistsError('Account already exists in wallet')
      );
      const opened = await open({});
      await fireEvent.press(opened.screen.getByText('Import'));
      return opened;
    };

    it('its key is put back: a success that says so', async () => {
      mockRepairRekeyed.mockResolvedValueOnce({ id: 'a', address: 'A_ADDR' });
      const { navigation } = await press();
      expect(mockRepairRekeyed).toHaveBeenCalledWith({
        mnemonic: MOCK_MNEMONIC,
        backupVerified: true,
      });
      expect(jest.mocked(Alert.alert).mock.calls).toEqual([
        ['Success', 'The key for this account was added.'],
      ]);
      expect(navigation.goBack).toHaveBeenCalled();
    });

    it('there is no key to put back: the duplicate error', async () => {
      mockRepairRekeyed.mockResolvedValueOnce(null);
      const { navigation } = await press();
      expect(jest.mocked(Alert.alert).mock.calls).toEqual([
        ['Import Failed', 'Account already exists in wallet'],
      ]);
      expect(navigation.goBack).not.toHaveBeenCalled();
    });

    it('the repair is refused: its reason is shown', async () => {
      mockRepairRekeyed.mockRejectedValueOnce(new Error('slot in use'));
      const { navigation } = await press();
      expect(jest.mocked(Alert.alert).mock.calls).toEqual([
        ['Import Failed', 'slot in use'],
      ]);
      expect(navigation.goBack).not.toHaveBeenCalled();
    });
  });

  it('PIN set, any other import error: no repair is tried', async () => {
    mockSignerMode = true;
    mockImportAccount.mockRejectedValueOnce(new Error('storage failed'));
    const { screen } = await open({});
    await fireEvent.press(screen.getByText('Import'));
    expect(mockRepairRekeyed).not.toHaveBeenCalled();
    expect(Alert.alert).toHaveBeenCalledWith('Import Failed', 'storage failed');
  });
});

describe('any other device', () => {
  it('with nothing set, the import goes through the resolve step', async () => {
    mockResolve.mockResolvedValue(
      resolution({ kind: 'import', plan: 'standard', why: 'standard-only' })
    );
    const { navigation, screen } = await open();
    await fireEvent.press(screen.getByText('Import'));
    await waitFor(() => expect(mockResolve).toHaveBeenCalledTimes(1));
    expect(navigation.navigate).toHaveBeenCalledWith(
      'SecuritySetup',
      expect.objectContaining({ postQuantumPlan: 'standard' })
    );
  });

  it('shows progress while it checks the phrase', async () => {
    let finish!: (r: unknown) => void;
    mockResolve.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      })
    );
    const { navigation, screen } = await open();
    const pressed = fireEvent.press(screen.getByText('Import'));
    expect(await screen.findByText(PHRASE_RESOLVING_COPY)).toBeTruthy();
    finish(
      resolution({ kind: 'import', plan: 'standard', why: 'standard-only' })
    );
    await pressed;
    await waitFor(() =>
      expect(screen.queryByText(PHRASE_RESOLVING_COPY)).toBeNull()
    );
    expect(navigation.navigate).toHaveBeenCalledWith(
      'SecuritySetup',
      expect.objectContaining({ postQuantumPlan: 'standard' })
    );
  });

  it('onboarding: hands SecuritySetup the decided plan and parks the facts', async () => {
    const r = resolution({
      kind: 'import',
      plan: 'both',
      why: 'rekeyed-to-post-quantum',
    });
    mockResolve.mockResolvedValue(r);
    const { navigation, screen } = await open();
    await fireEvent.press(screen.getByText('Import'));
    expect(mockResolve).toHaveBeenCalledWith(MOCK_MNEMONIC);
    const [routeName, params] = navigation.navigate.mock.calls[0];
    expect(routeName).toBe('SecuritySetup');
    expect(params).toEqual({
      mnemonicSecretId: expect.any(String),
      source: 'mnemonic',
      accountLabel: undefined,
      phraseTyped: true,
      postQuantumPlan: 'both',
    });
    expect(mockPark).toHaveBeenCalledWith(params.mnemonicSecretId, r);
  });

  it('asks when the network could not be checked; nothing preselected; the pick is handed on', async () => {
    mockResolve.mockResolvedValue(
      resolution({ kind: 'ask', couldNotCheck: true })
    );
    const { navigation, screen } = await open();
    const pressed = fireEvent.press(screen.getByText('Import'));
    expect(
      await screen.findByText(PHRASE_ASK_COULD_NOT_CHECK_COPY)
    ).toBeTruthy();
    for (const label of [
      'Standard account',
      'Post-quantum account',
      'Both accounts',
    ]) {
      const option = screen.getByLabelText(label);
      expect(option.props.accessibilityState?.selected).not.toBe(true);
    }
    expect(navigation.navigate).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByLabelText('Post-quantum account'));
    await pressed;
    expect(navigation.navigate).toHaveBeenCalledWith(
      'SecuritySetup',
      expect.objectContaining({ postQuantumPlan: 'post-quantum' })
    );
  });

  it('asks with the no-activity copy when every lookup succeeded', async () => {
    mockResolve.mockResolvedValue(
      resolution({ kind: 'ask', couldNotCheck: false })
    );
    const { screen } = await open();
    const pressed = fireEvent.press(screen.getByText('Import'));
    expect(await screen.findByText(PHRASE_ASK_NO_ACTIVITY_COPY)).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('Cancel'));
    await pressed;
  });

  it('cancelling the choice imports nothing and keeps the words', async () => {
    mockResolve.mockResolvedValue(
      resolution({ kind: 'ask', couldNotCheck: false })
    );
    const { navigation, screen } = await open();
    const pressed = fireEvent.press(screen.getByText('Import'));
    await screen.findByText(PHRASE_ASK_NO_ACTIVITY_COPY);
    await fireEvent.press(screen.getByLabelText('Cancel'));
    await pressed;
    await waitFor(() =>
      expect(screen.queryByText(PHRASE_ASK_NO_ACTIVITY_COPY)).toBeNull()
    );
    expect(navigation.navigate).not.toHaveBeenCalled();
    expect(mockImportResolved).not.toHaveBeenCalled();
    expect(screen.getByText('Import')).toBeTruthy();
  });

  it('with a PIN: imports what was decided through the resolved import', async () => {
    mockResolve.mockResolvedValue(
      resolution({ kind: 'import', plan: 'both', why: 'both-have-state' })
    );
    mockImportResolved.mockResolvedValue({
      added: [
        { kind: 'standard', address: 'A_ADDR' },
        { kind: 'post-quantum', address: 'F_ADDR' },
      ],
      alreadyPresent: [],
      keyRestored: [],
    });
    const { screen } = await open({});
    await fireEvent.press(screen.getByText('Import'));
    await waitFor(() => expect(mockImportResolved).toHaveBeenCalled());
    const input = mockImportResolved.mock.calls[0][0];
    expect(input).toMatchObject({
      plan: 'both',
      mnemonic: MOCK_MNEMONIC,
      backupVerified: true,
    });
    expect(mockImportAccount).not.toHaveBeenCalled();
    expect(Alert.alert).toHaveBeenCalledWith(
      'Success',
      expect.stringContaining('imported')
    );
  });

  it('with a PIN: a key put back counts with the accounts imported', async () => {
    mockResolve.mockResolvedValue(
      resolution({ kind: 'import', plan: 'both', why: 'both-have-state' })
    );
    mockImportResolved.mockResolvedValue({
      added: [{ kind: 'standard', address: 'A_ADDR' }],
      alreadyPresent: [],
      keyRestored: [{ kind: 'post-quantum', address: 'F_ADDR' }],
    });
    const { screen } = await open({});
    await fireEvent.press(screen.getByText('Import'));
    await waitFor(() =>
      expect(Alert.alert).toHaveBeenCalledWith(
        'Success',
        'Accounts imported successfully!'
      )
    );
  });

  it('with a PIN: a pasted phrase imports with backupVerified false', async () => {
    mockResolve.mockResolvedValue(
      resolution({ kind: 'import', plan: 'standard', why: 'standard-only' })
    );
    mockImportResolved.mockResolvedValue({
      added: [{ kind: 'standard', address: 'A_ADDR' }],
      alreadyPresent: [],
      keyRestored: [],
    });
    const { screen } = await open({});
    // Several words in one onChangeText: a paste or autofill.
    await fireEvent.changeText(
      screen.getByPlaceholderText('Word 1'),
      MOCK_MNEMONIC
    );
    await fireEvent.press(screen.getByText('Import'));
    await waitFor(() => expect(mockImportResolved).toHaveBeenCalled());
    expect(mockImportResolved.mock.calls[0][0]).toMatchObject({
      plan: 'standard',
      backupVerified: false,
    });
  });

  it('onboarding: a pasted phrase hands SecuritySetup phraseTyped false', async () => {
    mockResolve.mockResolvedValue(
      resolution({ kind: 'import', plan: 'standard', why: 'standard-only' })
    );
    const { navigation, screen } = await open();
    await fireEvent.changeText(
      screen.getByPlaceholderText('Word 1'),
      MOCK_MNEMONIC
    );
    await fireEvent.press(screen.getByText('Import'));
    await waitFor(() => expect(navigation.navigate).toHaveBeenCalled());
    expect(navigation.navigate).toHaveBeenCalledWith(
      'SecuritySetup',
      expect.objectContaining({
        phraseTyped: false,
        postQuantumPlan: 'standard',
      })
    );
  });

  it('with a PIN: a partial import says the post-quantum account was not added', async () => {
    mockResolve.mockResolvedValue(
      resolution({ kind: 'import', plan: 'both', why: 'both-have-state' })
    );
    mockImportResolved.mockResolvedValue({
      added: [{ kind: 'standard', address: 'A_ADDR' }],
      alreadyPresent: [],
      keyRestored: [],
      postQuantumFailed: 'no support',
    });
    const { screen } = await open({});
    await fireEvent.press(screen.getByText('Import'));
    await waitFor(() =>
      expect(Alert.alert).toHaveBeenCalledWith(
        'Account partly added',
        'Your standard account was added, but the post-quantum account was not: no support'
      )
    );
  });

  it('with a PIN: the importers go through the wallet store', async () => {
    mockResolve.mockResolvedValue(
      resolution({ kind: 'import', plan: 'both', why: 'both-have-state' })
    );
    mockImportResolved.mockResolvedValue({
      added: [{ kind: 'standard', address: 'A_ADDR' }],
      alreadyPresent: [],
      keyRestored: [],
    });
    const { screen } = await open({});
    await fireEvent.press(screen.getByText('Import'));
    await waitFor(() => expect(mockImportResolved).toHaveBeenCalled());
    const { importers } = mockImportResolved.mock.calls[0][0];
    const record = { address: 'A_ADDR' };
    mockRepairRekeyed.mockResolvedValueOnce(record);
    await expect(importers.repairRekeyed({ mnemonic: 'x' })).resolves.toBe(
      record
    );
    expect(mockRepairRekeyed).toHaveBeenCalledWith({ mnemonic: 'x' });
    await importers.importStandard({ mnemonic: 'y' });
    expect(mockImportAccount).toHaveBeenCalledWith({ mnemonic: 'y' });
    await importers.importPostQuantum({ mnemonic: 'z' });
    expect(mockImportFalcon).toHaveBeenCalledWith({ mnemonic: 'z' });
  });

  it.each([
    [
      "only the standard account's key put back",
      { added: [], keyRestored: [{ kind: 'standard', address: 'A_ADDR' }] },
      'Success',
      'The key for this account was added.',
    ],
    [
      'the key put back and the post-quantum account added',
      {
        added: [{ kind: 'post-quantum', address: 'F_ADDR' }],
        keyRestored: [{ kind: 'standard', address: 'A_ADDR' }],
      },
      'Success',
      'Accounts imported successfully!',
    ],
    [
      'the key put back and the post-quantum account not added',
      {
        added: [],
        keyRestored: [{ kind: 'standard', address: 'A_ADDR' }],
        postQuantumFailed: 'no support',
      },
      'Account partly added',
      'The key for your standard account was added, but the post-quantum account was not: no support',
    ],
    [
      'the post-quantum account added and the key not put back',
      {
        added: [{ kind: 'post-quantum', address: 'F_ADDR' }],
        keyRestored: [],
        standardKeyFailed: 'slot in use',
      },
      'Account partly added',
      'Your post-quantum account is in this wallet, but the key for your standard account was not added: slot in use',
    ],
  ])('with a PIN: %s', async (_name, result, title, message) => {
    mockResolve.mockResolvedValue(
      resolution({ kind: 'import', plan: 'both', why: 'both-have-state' })
    );
    mockImportResolved.mockResolvedValue({ alreadyPresent: [], ...result });
    const { screen } = await open({});
    await fireEvent.press(screen.getByText('Import'));
    await waitFor(() => expect(Alert.alert).toHaveBeenCalled());
    // One alert: a partial result never shows the success one as well.
    expect(jest.mocked(Alert.alert).mock.calls).toEqual([[title, message]]);
  });

  it('without a PIN: checks only the planned addresses, then sets a PIN with the plan', async () => {
    mockHasPin.mockResolvedValue(false);
    mockResolve.mockResolvedValue(
      resolution({
        kind: 'import',
        plan: 'post-quantum',
        why: 'post-quantum-only',
      })
    );
    const { navigation, screen } = await open({});
    await fireEvent.press(screen.getByText('Import'));
    await waitFor(() => expect(navigation.navigate).toHaveBeenCalled());
    expect(mockImportable).toHaveBeenCalledWith(['F_ADDR']);
    expect(mockAssertNotInWallet).not.toHaveBeenCalled();
    expect(navigation.navigate).toHaveBeenCalledWith(
      'SecuritySetup',
      expect.objectContaining({
        addingAccount: true,
        postQuantumPlan: 'post-quantum',
      })
    );
  });

  it.each([
    ['onboarding', { isOnboarding: true }, true],
    ['with a PIN', {}, true],
    ['without a PIN', {}, false],
  ])(
    '%s: leaving during the check imports nothing and goes nowhere',
    async (_name, params, hasPin) => {
      mockHasPin.mockResolvedValue(hasPin);
      const secrets = jest.spyOn(
        require('@/utils/accountQRParser'),
        'storeMnemonicSecret'
      );
      let finish!: (r: unknown) => void;
      mockResolve.mockReturnValue(
        new Promise((resolve) => {
          finish = resolve;
        })
      );
      const { navigation, screen } = await open(params);
      const pressed = fireEvent.press(screen.getByText('Import'));
      await screen.findByText(PHRASE_RESOLVING_COPY);
      await screen.unmount();
      finish(
        resolution({ kind: 'import', plan: 'both', why: 'both-have-state' })
      );
      await pressed;
      await new Promise((resolve) => setImmediate(resolve));
      expect(mockImportResolved).not.toHaveBeenCalled();
      expect(mockImportable).not.toHaveBeenCalled();
      expect(mockPark).not.toHaveBeenCalled();
      expect(secrets).not.toHaveBeenCalled();
      expect(navigation.navigate).not.toHaveBeenCalled();
      expect(navigation.getParent).not.toHaveBeenCalled();
      expect(Alert.alert).not.toHaveBeenCalled();
    }
  );

  it.each([
    ['onboarding', { isOnboarding: true }, true],
    ['with a PIN', {}, true],
    ['without a PIN', {}, false],
  ])(
    '%s: losing focus during the check imports nothing and goes nowhere',
    async (_name, params, hasPin) => {
      mockHasPin.mockResolvedValue(hasPin);
      const secrets = jest.spyOn(
        require('@/utils/accountQRParser'),
        'storeMnemonicSecret'
      );
      let finish!: (r: unknown) => void;
      mockResolve.mockReturnValue(
        new Promise((resolve) => {
          finish = resolve;
        })
      );
      const { navigation, screen } = await open(params);
      const pressed = fireEvent.press(screen.getByText('Import'));
      await screen.findByText(PHRASE_RESOLVING_COPY);
      await act(async () => blur());
      finish(
        resolution({ kind: 'import', plan: 'both', why: 'both-have-state' })
      );
      await pressed;
      await new Promise((resolve) => setImmediate(resolve));
      expect(mockImportResolved).not.toHaveBeenCalled();
      expect(mockImportable).not.toHaveBeenCalled();
      expect(mockPark).not.toHaveBeenCalled();
      expect(secrets).not.toHaveBeenCalled();
      expect(navigation.navigate).not.toHaveBeenCalled();
      expect(navigation.getParent).not.toHaveBeenCalled();
      expect(Alert.alert).not.toHaveBeenCalled();
    }
  );

  it('losing focus with the choice open closes it and imports nothing', async () => {
    mockResolve.mockResolvedValue(
      resolution({ kind: 'ask', couldNotCheck: false })
    );
    const { navigation, screen } = await open({});
    const pressed = fireEvent.press(screen.getByText('Import'));
    await screen.findByText(PHRASE_ASK_NO_ACTIVITY_COPY);
    await act(async () => blur());
    await waitFor(() =>
      expect(screen.queryByText(PHRASE_ASK_NO_ACTIVITY_COPY)).toBeNull()
    );
    await pressed;
    expect(mockImportResolved).not.toHaveBeenCalled();
    expect(mockImportAccount).not.toHaveBeenCalled();
    expect(navigation.navigate).not.toHaveBeenCalled();
    expect(navigation.getParent).not.toHaveBeenCalled();
    expect(Alert.alert).not.toHaveBeenCalled();
  });

  it('with a PIN: losing focus while the PIN is read imports nothing', async () => {
    let pinRead!: (set: boolean) => void;
    mockHasPin.mockReturnValueOnce(
      new Promise<boolean>((resolve) => {
        pinRead = resolve;
      })
    );
    mockResolve.mockResolvedValue(
      resolution({ kind: 'import', plan: 'both', why: 'both-have-state' })
    );
    const { navigation, screen } = await open({});
    const pressed = fireEvent.press(screen.getByText('Import'));
    await waitFor(() => expect(mockHasPin).toHaveBeenCalled());
    await act(async () => blur());
    pinRead(true);
    await pressed;
    await new Promise((resolve) => setImmediate(resolve));
    expect(mockImportResolved).not.toHaveBeenCalled();
    expect(mockImportAccount).not.toHaveBeenCalled();
    expect(navigation.getParent).not.toHaveBeenCalled();
    expect(Alert.alert).not.toHaveBeenCalled();
  });

  it('a resolve that throws shows Import Failed and imports nothing', async () => {
    mockResolve.mockRejectedValue(new Error('Invalid mnemonic phrase'));
    const { navigation, screen } = await open();
    await fireEvent.press(screen.getByText('Import'));
    expect(Alert.alert).toHaveBeenCalledWith(
      'Import Failed',
      'Invalid mnemonic phrase'
    );
    expect(navigation.navigate).not.toHaveBeenCalled();
  });

  it.each([
    ['losing focus', () => act(async () => blur())],
    ['leaving', (screen: { unmount: () => unknown }) => screen.unmount()],
  ])(
    '%s before post-quantum support is ready shows no alert and imports nothing',
    async (_name, leave) => {
      let fail!: (e: unknown) => void;
      mockResolve.mockReturnValue(
        new Promise((_resolve, reject) => {
          fail = reject;
        })
      );
      const { navigation, screen } = await open({});
      const pressed = fireEvent.press(screen.getByText('Import'));
      await screen.findByText(PHRASE_RESOLVING_COPY);
      await leave(screen);
      fail(new PhraseCheckNotReadyError());
      await pressed;
      await new Promise((resolve) => setImmediate(resolve));
      expect(Alert.alert).not.toHaveBeenCalled();
      expect(mockImportResolved).not.toHaveBeenCalled();
      expect(mockImportAccount).not.toHaveBeenCalled();
      expect(navigation.navigate).not.toHaveBeenCalled();
      expect(navigation.getParent).not.toHaveBeenCalled();
    }
  );

  it('post-quantum support not ready while still here asks to try again in a moment', async () => {
    mockResolve.mockRejectedValue(new PhraseCheckNotReadyError());
    const { navigation, screen } = await open();
    await fireEvent.press(screen.getByText('Import'));
    expect(Alert.alert).toHaveBeenCalledWith(
      'Try again in a moment',
      PHRASE_FALCON_NOT_READY_COPY
    );
    expect(Alert.alert).not.toHaveBeenCalledWith(
      'Import Failed',
      expect.anything()
    );
    expect(navigation.navigate).not.toHaveBeenCalled();
  });

  it('with a PIN: a write that fails after losing focus still shows Import Failed', async () => {
    mockResolve.mockResolvedValue(
      resolution({ kind: 'import', plan: 'both', why: 'both-have-state' })
    );
    let fail!: (e: unknown) => void;
    mockImportResolved.mockReturnValueOnce(
      new Promise((_resolve, reject) => {
        fail = reject;
      })
    );
    const { screen } = await open({});
    const pressed = fireEvent.press(screen.getByText('Import'));
    await waitFor(() => expect(mockImportResolved).toHaveBeenCalled());
    await act(async () => blur());
    fail(new Error('Could not save the account'));
    await pressed;
    await new Promise((resolve) => setImmediate(resolve));
    expect(Alert.alert).toHaveBeenCalledWith(
      'Import Failed',
      'Could not save the account'
    );
  });
});
