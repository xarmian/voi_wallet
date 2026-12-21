import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import {
  PHRASE_ASK_NO_ACTIVITY_COPY,
  PHRASE_RESOLVING_COPY,
} from '@/services/secure/falcon/postQuantum';
import * as accountQRParser from '@/utils/accountQRParser';
import { resetCoverForTests, setCovered } from '@/utils/lockCover';
import MnemonicImportScreen from '../MnemonicImportScreen';

// Synthetic tokens only. Require every field to be filled before import.
const words = Array.from({ length: 25 }, (_, i) => `fixture${i}`);
jest.mock('@/utils/bip39', () => ({
  BIP39Utils: {
    validateMnemonicWords: (values: string[]) => values.every(Boolean),
    getMnemonicFromWords: (values: string[]) => values.join(' '),
    isValidWord: () => true,
    getWordSuggestions: () => [],
  },
}));

jest.mock('@/services/wallet', () => ({}));
jest.mock('@/services/secure', () => ({
  AccountSecureStorage: { hasPin: jest.fn(async () => true) },
}));
const mockImportAccount = jest.fn();
jest.mock('@/store/walletStore', () => ({
  useWalletStore: (selector: (state: unknown) => unknown) =>
    selector({ importAccount: mockImportAccount }),
}));
jest.mock('@/store/remoteSignerStore', () => ({
  useIsSignerMode: () => false,
}));
jest.mock('@/services/secure/falcon/falconReady', () => ({
  startFalconSelfTest: jest.fn(async () => true),
}));
const mockResolve = jest.fn();
jest.mock('@/services/wallet/phraseResolve', () => ({
  resolvePhrase: (value: string) => mockResolve(value),
  PhraseCheckNotReadyError: jest.requireActual(
    '@/services/wallet/phraseResolve'
  ).PhraseCheckNotReadyError,
}));
const mockImportResolved = jest.fn();
const mockPark = jest.fn();
jest.mock('@/services/wallet/postQuantumRestore', () => ({
  importResolvedPhrase: (input: unknown) => mockImportResolved(input),
  parkPhraseResolution: (token: string, resolution: unknown) =>
    mockPark(token, resolution),
}));

jest.mock('@react-navigation/native', () => ({
  CommonActions: { reset: jest.fn(), navigate: jest.fn() },
  useFocusEffect: () => {},
}));
jest.mock('@react-navigation/bottom-tabs', () => ({
  BottomTabBarHeightContext: require('react').createContext(undefined),
}));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: require('react-native').View,
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('@/hooks/useSecureScreen', () => ({ useSecureScreen: () => {} }));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));

// Render the entire grid without a native layout pass, as in the entry tests.
jest.mock('react-native/Libraries/Lists/FlatList', () => {
  const ReactActual = jest.requireActual('react');
  const ActualFlatList = jest.requireActual(
    'react-native/Libraries/Lists/FlatList'
  ).default;
  const FullFlatList = ReactActual.forwardRef(
    (props: { data?: unknown[] }, ref: unknown) =>
      ReactActual.createElement(ActualFlatList, {
        ...props,
        ref,
        initialNumToRender: props.data?.length ?? 10,
      })
  );
  return { __esModule: true, default: FullFlatList };
});

const resolution = { decision: { kind: 'import', plan: 'standard' } };
const imported = { added: ['account'], keyRestored: [] };
const navigation = {
  navigate: jest.fn(),
  goBack: jest.fn(),
  canGoBack: () => true,
  getParent: () => undefined,
  dispatch: jest.fn(),
};

beforeEach(() => {
  jest.useFakeTimers();
  mockResolve.mockResolvedValue(resolution);
  mockImportResolved.mockResolvedValue(imported);
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  jest.spyOn(accountQRParser, 'storeMnemonicSecret').mockReturnValue('test-id');
});

afterEach(async () => {
  await act(async () => resetCoverForTests());
  jest.useRealTimers();
  jest.restoreAllMocks();
});

async function open(isOnboarding = false) {
  await render(
    <MnemonicImportScreen
      navigation={navigation as never}
      route={{ params: { isOnboarding } } as never}
    />
  );
}

async function lockAndUnlock() {
  await act(async () => setCovered(true));
  await act(async () => setCovered(false));
}

const field = (index: number) =>
  screen.getByPlaceholderText(`Word ${index + 1}`);
const paste = () => fireEvent.changeText(field(0), words.join(' '));

async function typeWords() {
  for (const [index, word] of words.entries()) {
    await fireEvent.changeText(field(index), word);
  }
}

// Flush the press without waiting for the pending resolution, choice, or write.
async function startImport() {
  let pressed!: Promise<void>;
  await act(async () => {
    pressed = fireEvent.press(screen.getByText('Import'));
  });
  return { pressed };
}

function expectNoImport() {
  expect(mockImportResolved.mock.calls.length).toBe(0);
  expect(mockImportAccount.mock.calls.length).toBe(0);
  expect(mockPark.mock.calls.length).toBe(0);
  expect(
    jest.mocked(accountQRParser.storeMnemonicSecret).mock.calls.length
  ).toBe(0);
  expect(navigation.navigate.mock.calls.length).toBe(0);
  expect(navigation.goBack.mock.calls.length).toBe(0);
  expect(navigation.dispatch.mock.calls.length).toBe(0);
  expect(jest.mocked(Alert.alert).mock.calls.length).toBe(0);
}

it('clears all 25 typed words on lock', async () => {
  await open();
  await typeWords();
  expect(words.every((word, i) => field(i).props.value === word)).toBe(true);
  await lockAndUnlock();
  expect(words.every((_, i) => field(i).props.value === '')).toBe(true);
});

it('counts words typed after unlock as verified even after an earlier paste', async () => {
  await open();
  await paste();
  await lockAndUnlock();
  await typeWords();
  await fireEvent.press(screen.getByText('Import'));
  expect(mockImportResolved.mock.calls.length).toBe(1);
  expect(mockImportResolved.mock.calls[0][0].backupVerified).toBe(true);
});

it.each([true, false])(
  'stops an import resolving during a lock (onboarding %s)',
  async (onboarding) => {
    const check = Promise.withResolvers<typeof resolution>();
    mockResolve.mockReturnValueOnce(check.promise);
    await open(onboarding);
    await paste();
    const { pressed } = await startImport();
    expect(screen.queryByText(PHRASE_RESOLVING_COPY) !== null).toBe(true);
    await lockAndUnlock();
    await act(async () => {
      check.resolve(resolution);
      await pressed;
    });
    expectNoImport();
  }
);

it('closes the open plan choice on lock and cancels the import', async () => {
  mockResolve.mockResolvedValueOnce({
    decision: { kind: 'ask', couldNotCheck: false },
  });
  await open();
  await paste();
  const { pressed } = await startImport();
  expect(screen.queryByText(PHRASE_ASK_NO_ACTIVITY_COPY) !== null).toBe(true);
  await act(async () => setCovered(true));
  expect(screen.queryByText(PHRASE_ASK_NO_ACTIVITY_COPY) === null).toBe(true);
  await pressed;
  await act(async () => setCovered(false));
  expectNoImport();
});

it('keeps the account label across a lock', async () => {
  await open();
  const label = () => screen.getByPlaceholderText('Imported account name');
  await fireEvent.changeText(label(), 'Savings');
  await lockAndUnlock();
  expect(label().props.value).toBe('Savings');
});

it('finishes an import that was already writing when the wallet locked', async () => {
  const write = Promise.withResolvers<typeof imported>();
  mockImportResolved.mockReturnValueOnce(write.promise);
  await open();
  await paste();
  const { pressed } = await startImport();
  expect(mockImportResolved.mock.calls.length).toBe(1);
  await lockAndUnlock();
  await act(async () => {
    write.resolve(imported);
    await pressed;
  });
  expect(navigation.goBack.mock.calls.length).toBe(1);
  expect(jest.mocked(Alert.alert).mock.calls[0]?.[0] === 'Success').toBe(true);
});
