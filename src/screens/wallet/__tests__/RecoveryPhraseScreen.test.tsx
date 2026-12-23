/**
 * RecoveryPhraseScreen: one unlock for the whole flow, the pinned account, and
 * when the phrase is dropped.
 *
 * The screen loads the phrase itself from the gated key store (the route carries
 * only an address), so the account it marks as backed up must be the one whose
 * phrase was shown. The store is live: if the account were resolved again on
 * every render, switching accounts midway could mark account B using account A's
 * phrase.
 *
 * SECURITY NOTE: the phrase here is a made-up fixture from a mocked key store.
 */
import React from 'react';
import {
  Alert,
  AppState,
  AppStateStatus,
  Share,
  StyleSheet,
} from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { act, fireEvent, render, within } from '@testing-library/react-native';

const PHRASE = 'abandon ability able abandon absent absorb abandon abstract';
const WORDS = PHRASE.split(' ');

const mockReveal = jest.fn();
jest.mock('@/services/secure/keyManager', () => ({
  SecureKeyManager: {
    revealMnemonic: (...args: unknown[]) => mockReveal(...args),
  },
}));

type Auth = (
  reason: string,
  fn: (cap: object) => Promise<string>,
  opts?: { signal?: AbortSignal }
) => Promise<string>;
const mockWithFreshAuth = jest.fn<ReturnType<Auth>, Parameters<Auth>>();
jest.mock('@/services/secure/freshAuth', () => ({
  withFreshAuth: (...args: Parameters<Auth>) => mockWithFreshAuth(...args),
}));

const mockMarkBackupVerified = jest.fn();
type Account = { id: string; address: string; type: string; label?: string };
let mockAccounts: Account[] | undefined;
let mockActiveAccountId: string;
let mockWalletHydrated: boolean;
jest.mock('@/store/walletStore', () => ({
  useActiveAccount: () =>
    mockAccounts?.find((a) => a.id === mockActiveAccountId) ?? null,
  useWalletStore: (selector: (state: unknown) => unknown) =>
    selector({
      markBackupVerified: mockMarkBackupVerified,
      // `undefined` accounts models the store before the wallet is loaded.
      wallet:
        mockAccounts === undefined || !mockWalletHydrated
          ? undefined
          : { accounts: mockAccounts },
    }),
}));
const mockRekeyCheck = jest.fn();
jest.mock('@/store/useFreshRekeyCheck', () => ({
  useFreshRekeyCheck: (...args: unknown[]) => {
    mockRekeyCheck(...args);
    return { allSelf: true };
  },
}));
jest.mock('@/store/rekeyDisplayStatus', () => ({
  useRekeyDisplayDelegatedAnywhere: () => false,
}));

const mockBlurListeners = new Set<() => void>();
const mockNavigation = {
  goBack: jest.fn(),
  setParams: jest.fn(),
  addListener: (event: string, listener: () => void) => {
    if (event === 'blur') mockBlurListeners.add(listener);
    return () => mockBlurListeners.delete(listener);
  },
};
let mockRouteParams: Record<string, unknown> | undefined;
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => mockNavigation,
  useRoute: () => ({ params: mockRouteParams }),
}));

let mockCovered = false;
jest.mock('@/hooks/useCoverPaused', () => ({
  useCoverPaused: () => mockCovered,
}));
// Counts the blocks in force, and how often the last one was lifted.
let mockBlocks = 0;
let mockBlockLapses = 0;
jest.mock('@/hooks/useSecureScreen', () => ({
  useSecureScreen: () =>
    require('react').useEffect(() => {
      mockBlocks += 1;
      return () => {
        mockBlocks -= 1;
        if (mockBlocks === 0) mockBlockLapses += 1;
      };
    }, []),
}));
let mockTheme: 'lightTheme' | 'darkTheme' = 'lightTheme';
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes')[mockTheme] }),
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('@/components/common/NFTBackground', () => ({
  NFTBackground: require('react-native').View,
}));
jest.mock('@/utils/haptics', () => ({ hapticImpact: jest.fn() }));
jest.mock('react-native-reanimated', () => {
  const mock = jest.requireActual('react-native-reanimated/mock');
  return { ...mock, __esModule: true, default: mock.default ?? mock };
});

import { TabBarInsets } from '@/components/navigation/TabBarInsets';
import { tabBarHeight } from '@/components/navigation/tabBarGeometry';
import { MAX_MISTAKES } from '@/components/wallet/mnemonicQuiz';
import { resetCoverForTests, setCovered } from '@/utils/lockCover';
import {
  completeQuiz,
  pressWrongQuizOption,
} from '@/__tests__/fixtures/mnemonicQuiz';
import RecoveryPhraseScreen from '../RecoveryPhraseScreen';

const SHOW = 'Show my phrase';
const HAVE_IT = 'I already have it written down';
const WRITTEN = "I've written it down";
const AGAIN = 'Show it again';
const DONE = "You're all set";
const FAILED = "We couldn't open your recovery phrase. Please try again.";
const NO_PHRASE = 'This account has no recovery phrase.';
const MISMATCH = "That didn't match. Compare your copy with these words.";
const PREFIX = 'backup-verification';
const QUIZ = `${PREFIX}-root`;

type View = Awaited<ReturnType<typeof render>>;
const open = () => render(<RecoveryPhraseScreen />);
const refresh = (view: View) => view.rerender(<RecoveryPhraseScreen />);
/** Every string rendered, for "is a word of the phrase anywhere" checks. */
const tree = (view: View) => JSON.stringify(view.toJSON());
const authSignal = (call = 0) =>
  mockWithFreshAuth.mock.calls[call][2]?.signal as AbortSignal;

function expectChoose(view: View) {
  expect(view.getByLabelText(SHOW)).toBeEnabled();
  expect(view.getByLabelText(HAVE_IT)).toBeEnabled();
  expect(tree(view)).not.toContain('abandon');
}
async function openPhrase() {
  const view = await open();
  await fireEvent.press(view.getByLabelText(SHOW));
  expect(view.getByText('absorb')).toBeTruthy();
  return view;
}
async function openCheck() {
  const view = await open();
  await fireEvent.press(view.getByLabelText(HAVE_IT));
  expect(view.getByTestId(QUIZ)).toBeTruthy();
  return view;
}
async function failCheck(view: View) {
  for (let mistake = 0; mistake <= MAX_MISTAKES; mistake++)
    await pressWrongQuizOption(view, PREFIX, WORDS);
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
const authError = (code: string) =>
  Object.assign(new Error(`auth ${code} detail`), { code });
/** Press without waiting for the handler, which waits for the unlock. */
const startPress = (view: View, label: string) =>
  act(async () => {
    void fireEvent.press(view.getByLabelText(label));
  });

const appStateListeners = new Set<(state: AppStateStatus) => void>();
const appState = (state: AppStateStatus) =>
  act(async () => [...appStateListeners].forEach((listen) => listen(state)));
async function lock(view: View) {
  mockCovered = true;
  await refresh(view);
}
async function unlock(view: View) {
  mockCovered = false;
  await refresh(view);
}

const logs: jest.SpyInstance[] = [];
beforeEach(() => {
  resetCoverForTests();
  mockCovered = false;
  mockBlocks = 0;
  mockBlockLapses = 0;
  mockTheme = 'lightTheme';
  mockWalletHydrated = true;
  mockAccounts = [
    { id: 'acc-a', address: 'ADDRESS_A', type: 'standard', label: 'Savings' },
    { id: 'acc-b', address: 'ADDRESS_B', type: 'standard', label: 'Spending' },
  ];
  mockActiveAccountId = 'acc-a';
  mockRouteParams = { accountAddress: 'ADDRESS_A' };
  mockReveal.mockReset().mockResolvedValue(PHRASE);
  mockMarkBackupVerified.mockReset().mockResolvedValue(undefined);
  mockWithFreshAuth.mockReset().mockImplementation((_reason, fn) => fn({}));
  appStateListeners.clear();
  mockBlurListeners.clear();
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, on) => {
    const listener = on as (state: AppStateStatus) => void;
    appStateListeners.add(listener);
    return { remove: () => appStateListeners.delete(listener) } as never;
  });
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  logs.splice(
    0,
    logs.length,
    ...(['log', 'warn', 'error'] as const).map((level) =>
      jest.spyOn(console, level).mockImplementation(() => {})
    )
  );
});
afterEach(() => {
  // Nothing on this screen logs the phrase or a key-store error, on any path.
  const logged = logs.flatMap((spy) => spy.mock.calls.flat().map(String));
  jest.restoreAllMocks();
  expect(logged.join('\n')).not.toMatch(/abandon|SecureStore|auth .* detail/);
});

describe('the two choices', () => {
  it('names the account and asks for nothing yet', async () => {
    const view = await open();
    expect(view.getByText('Back up your recovery phrase')).toBeTruthy();
    expect(
      view.getByText(
        'Your recovery phrase is 25 words that can bring this account back if you lose your phone. Anyone who has them can use the account too, so find a private spot first.'
      )
    ).toBeTruthy();
    expect(view.getByText('Savings')).toBeTruthy();
    expect(view.getByText('ADDRESS_A')).toBeTruthy();
    expectChoose(view);
    expect(mockWithFreshAuth).not.toHaveBeenCalled();
  });

  it.each([
    [SHOW, 'reveal_recovery_phrase'],
    [HAVE_IT, 'verify_backup'],
  ])(
    '"%s" reads the phrase of the routed address through the %s gate',
    async (label, reason) => {
      const view = await open();
      await fireEvent.press(view.getByLabelText(label));
      expect(mockWithFreshAuth.mock.calls.map(([asked]) => asked)).toEqual([
        reason,
      ]);
      expect(mockReveal).toHaveBeenCalledTimes(1);
      expect(mockReveal).toHaveBeenCalledWith(
        'ADDRESS_A',
        expect.anything(),
        reason
      );
      // The phrase never enters navigation.
      expect(mockRouteParams).toEqual({ accountAddress: 'ADDRESS_A' });
      expect(mockNavigation.setParams).not.toHaveBeenCalled();
    }
  );

  it('opens the phrase readable at once, and the check with no phrase', async () => {
    const phrase = await openPhrase();
    expect(phrase.queryByText('Reveal')).toBeNull();
    expect(
      phrase.getByText(
        'Write these down in order and keep them somewhere safe.'
      )
    ).toBeTruthy();
    // Said once: nothing stands between the words and the next step.
    expect(phrase.queryByText('Security Tips:')).toBeNull();
    expect(phrase.queryByText(/Never share/)).toBeNull();
    await phrase.unmount();
    const check = await openCheck();
    expect(check.queryByTestId('mnemonic-grid')).toBeNull();
  });

  it('disables both buttons while the unlock runs, and a double tap starts one', async () => {
    const pending = deferred<string>();
    mockWithFreshAuth.mockReturnValue(pending.promise);
    const view = await open();
    const button = view.getByLabelText(SHOW);
    await act(async () => {
      void fireEvent.press(button);
      void fireEvent.press(button);
    });
    expect(mockWithFreshAuth).toHaveBeenCalledTimes(1);
    expect(view.getByLabelText(SHOW)).toBeDisabled();
    expect(view.getByLabelText(SHOW)).toHaveProp(
      'accessibilityState',
      expect.objectContaining({ busy: true })
    );
    expect(view.getByLabelText(HAVE_IT)).toBeDisabled();
    await act(async () => pending.resolve(PHRASE));
    expect(view.getByText('absorb')).toBeTruthy();
  });

  it.each([SHOW, HAVE_IT])(
    'a cancelled unlock after "%s" shows nothing, reads nothing and can be retried',
    async (label) => {
      mockWithFreshAuth.mockRejectedValueOnce(authError('cancelled'));
      const view = await open();
      await fireEvent.press(view.getByLabelText(label));
      expectChoose(view);
      expect(view.queryByRole('alert')).toBeNull();
      expect(Alert.alert).not.toHaveBeenCalled();
      expect(mockReveal).not.toHaveBeenCalled();
      expect(mockNavigation.goBack).not.toHaveBeenCalled();
      await fireEvent.press(view.getByLabelText(label));
      expect(mockReveal).toHaveBeenCalledTimes(1);
    }
  );

  it.each(['failed', 'timeout', 'busy', 'unavailable'])(
    'stays with a short message when the unlock is %s',
    async (code) => {
      mockWithFreshAuth.mockRejectedValueOnce(authError(code));
      const view = await open();
      await fireEvent.press(view.getByLabelText(SHOW));
      expectChoose(view);
      expect(view.getByText(FAILED)).toBeTruthy();
      expect(mockNavigation.goBack).not.toHaveBeenCalled();
      expect(mockReveal).not.toHaveBeenCalled();
      // The message goes away with the next try.
      await fireEvent.press(view.getByLabelText(SHOW));
      expect(view.queryByText(FAILED)).toBeNull();
    }
  );

  it.each(['standard', 'rekeyed'])(
    'fails closed when the %s phrase cannot load, without the detail',
    async (type) => {
      mockAccounts![0].type = type;
      mockReveal.mockRejectedValueOnce(
        new Error('keychain item SecureStore/voi_sk_acc-a is corrupt')
      );
      const view = await open();
      await fireEvent.press(view.getByLabelText(HAVE_IT));
      expectChoose(view);
      expect(view.getByText(FAILED)).toBeTruthy();
      expect(tree(view)).not.toContain('SecureStore');
      expect(Alert.alert).not.toHaveBeenCalled();
      expect(mockMarkBackupVerified).not.toHaveBeenCalled();
    }
  );
});

describe('the account', () => {
  it.each(['standard', 'rekeyed'])(
    'stays the %s one it opened with after the active account changes',
    async (type) => {
      mockAccounts![0].type = type;
      // No address param: the active account is the entry default.
      mockRouteParams = undefined;
      const view = await openCheck();
      // The store hooks are mocked, so the render has to be forced: otherwise
      // this would pass even if the target were resolved again on each update.
      mockActiveAccountId = 'acc-b';
      await refresh(view);
      expect(mockReveal).toHaveBeenCalledTimes(1);
      await completeQuiz(view, PREFIX, WORDS);
      expect(mockMarkBackupVerified.mock.calls).toEqual([
        ['acc-a', 'ADDRESS_A'],
      ]);
    }
  );

  it('stays the one it opened with before anything is unlocked', async () => {
    mockRouteParams = undefined;
    const view = await open();
    mockActiveAccountId = 'acc-b';
    mockRouteParams = { accountAddress: 'ADDRESS_B' };
    await refresh(view);
    expect(view.getByText('Savings')).toBeTruthy();
    await fireEvent.press(view.getByLabelText(SHOW));
    expect(mockReveal.mock.calls.map(([address]) => address)).toEqual([
      'ADDRESS_A',
    ]);
  });

  it('is the routed one, not the active one', async () => {
    mockRouteParams = { accountAddress: 'ADDRESS_B' };
    const view = await openCheck();
    await completeQuiz(view, PREFIX, WORDS);
    expect(mockReveal.mock.calls.map(([address]) => address)).toEqual([
      'ADDRESS_B',
    ]);
    expect(mockMarkBackupVerified.mock.calls).toEqual([['acc-b', 'ADDRESS_B']]);
  });

  it.each([{ accountAddress: 'ADDRESS_A' }, undefined])(
    'can be post-quantum (route %p)',
    async (params) => {
      mockAccounts![0].type = 'falcon';
      mockRouteParams = params;
      const view = await openCheck();
      expect(mockReveal.mock.calls[0][0]).toBe('ADDRESS_A');
      await completeQuiz(view, PREFIX, WORDS);
      expect(mockMarkBackupVerified.mock.calls).toEqual([
        ['acc-a', 'ADDRESS_A'],
      ]);
    }
  );

  it('waits for the wallet to load instead of saying there is no phrase', async () => {
    mockAccounts = undefined;
    const view = await open();
    expect(view.getByTestId('recovery-phrase-loading')).toBeTruthy();
    expect(view.queryByText(NO_PHRASE)).toBeNull();
    expect(view.queryByLabelText(SHOW)).toBeNull();
    mockAccounts = [{ id: 'acc-a', address: 'ADDRESS_A', type: 'standard' }];
    await refresh(view);
    expectChoose(view);
    expect(view.queryByText(NO_PHRASE)).toBeNull();
  });

  it('keeps one unlock when the wallet loads after the account was pinned', async () => {
    mockRouteParams = {};
    mockWalletHydrated = false;
    const pending = deferred<string>();
    mockWithFreshAuth.mockReturnValue(pending.promise);
    const view = await open();
    await startPress(view, SHOW);
    mockWalletHydrated = true;
    await refresh(view);
    expect(authSignal().aborted).toBe(false);
    await act(async () => pending.resolve(PHRASE));
    expect(view.getByText('absorb')).toBeTruthy();
    expect(mockWithFreshAuth).toHaveBeenCalledTimes(1);
  });

  it.each(['watch', 'ledger', 'remote_signer'])(
    'has no phrase when it is %s',
    async (type) => {
      mockAccounts = [{ id: 'acc-w', address: 'ADDRESS_W', type }];
      mockRouteParams = { accountAddress: 'ADDRESS_W' };
      const view = await open();
      expect(view.getByText(NO_PHRASE)).toBeTruthy();
      expect(view.queryByLabelText(SHOW)).toBeNull();
      expect(view.queryByLabelText(HAVE_IT)).toBeNull();
      expect(mockWithFreshAuth).not.toHaveBeenCalled();
    }
  );
});

describe('one unlock for the whole flow', () => {
  it('goes phrase, check, "Show it again", check and done on one unlock', async () => {
    const view = await openPhrase();
    await fireEvent.press(view.getByText(WRITTEN));
    expect(view.getByTestId(QUIZ)).toBeTruthy();
    await fireEvent.press(view.getByText(AGAIN));
    expect(view.getByText('absorb')).toBeTruthy();
    await fireEvent.press(view.getByText(WRITTEN));
    expect(mockMarkBackupVerified).not.toHaveBeenCalled();
    await completeQuiz(view, PREFIX, WORDS);
    expect(view.getByText(DONE)).toBeTruthy();
    expect(mockWithFreshAuth).toHaveBeenCalledTimes(1);
    expect(mockReveal).toHaveBeenCalledTimes(1);
  });

  it('shows the phrase from a check that was opened directly, with no new unlock', async () => {
    const view = await openCheck();
    await fireEvent.press(view.getByText(AGAIN));
    expect(view.getByText('absorb')).toBeTruthy();
    expect(mockWithFreshAuth).toHaveBeenCalledTimes(1);
  });

  it('returns to the phrase after too many wrong answers and marks nothing', async () => {
    const view = await openCheck();
    await failCheck(view);
    expect(view.getByText('absorb')).toBeTruthy();
    expect(view.getByText(MISMATCH)).toBeTruthy();
    expect(Alert.alert).not.toHaveBeenCalled();
    expect(mockNavigation.goBack).not.toHaveBeenCalled();
    expect(mockMarkBackupVerified).not.toHaveBeenCalled();
    expect(mockWithFreshAuth).toHaveBeenCalledTimes(1);
  });

  it('Back leaves from the choices, the phrase and a direct check, and returns from a later check', async () => {
    const choices = await open();
    await fireEvent.press(choices.getByLabelText('Go back'));
    expect(mockNavigation.goBack).toHaveBeenCalledTimes(1);
    await choices.unmount();

    const check = await openCheck();
    await fireEvent.press(check.getByLabelText('Go back'));
    expect(mockNavigation.goBack).toHaveBeenCalledTimes(2);
    await check.unmount();

    const view = await openPhrase();
    await fireEvent.press(view.getByText(WRITTEN));
    await fireEvent.press(view.getByLabelText('Back to recovery phrase'));
    expect(view.getByText('absorb')).toBeTruthy();
    expect(mockNavigation.goBack).toHaveBeenCalledTimes(2);
    await fireEvent.press(view.getByLabelText('Go back'));
    expect(mockNavigation.goBack).toHaveBeenCalledTimes(3);
    expect(mockMarkBackupVerified).not.toHaveBeenCalled();
  });
});

describe('screenshots', () => {
  it('are blocked from the unlock to the end of the check, and at no other time', async () => {
    const pending = deferred<string>();
    mockWithFreshAuth.mockReturnValueOnce(pending.promise);
    const view = await open();
    expect(mockBlocks).toBe(0);
    // Already on while the unlock runs, so before any word is drawn.
    await startPress(view, SHOW);
    expect(mockBlocks).toBe(1);
    await act(async () => pending.resolve(PHRASE));
    expect(mockBlocks).toBeGreaterThan(0);
    await fireEvent.press(view.getByText(WRITTEN));
    await fireEvent.press(view.getByText(AGAIN));
    await fireEvent.press(view.getByText(WRITTEN));
    expect(mockBlocks).toBeGreaterThan(0);
    expect(mockBlockLapses).toBe(0);
    await completeQuiz(view, PREFIX, WORDS);
    expect(view.getByText(DONE)).toBeTruthy();
    expect(mockBlocks).toBe(0);
  });

  it('are allowed again after a cancelled unlock', async () => {
    mockWithFreshAuth.mockRejectedValueOnce(authError('cancelled'));
    const view = await open();
    await fireEvent.press(view.getByLabelText(SHOW));
    expect(mockBlocks).toBe(0);
  });
});

describe('done', () => {
  it('comes only after the account is marked, once, and the phrase is gone', async () => {
    const write = deferred<void>();
    mockMarkBackupVerified.mockReturnValue(write.promise);
    const view = await openCheck();
    await completeQuiz(view, PREFIX, WORDS);
    expect(view.queryByText(DONE)).toBeNull();
    // Passing the check again while the write runs does not write twice.
    await completeQuiz(view, PREFIX, WORDS);
    await act(async () => write.resolve());
    expect(mockMarkBackupVerified.mock.calls).toEqual([['acc-a', 'ADDRESS_A']]);
    expect(view.getByText(DONE)).toBeTruthy();
    expect(
      view.getByText(
        'Your recovery phrase is backed up. Keep your copy somewhere safe.'
      )
    ).toBeTruthy();
    expect(tree(view)).not.toContain('abandon');
    expect(Alert.alert).not.toHaveBeenCalled();
    await fireEvent.press(view.getByLabelText('Done'));
    expect(mockNavigation.goBack).toHaveBeenCalledTimes(1);
  });

  it('stays on the check with an alert when the write fails, and can be tried again', async () => {
    mockMarkBackupVerified.mockRejectedValueOnce(new Error('write failed'));
    const view = await openCheck();
    await completeQuiz(view, PREFIX, WORDS);
    expect(Alert.alert).toHaveBeenCalledWith(
      'Could not save',
      'We could not record the confirmation. Please try again.'
    );
    expect(view.queryByText(DONE)).toBeNull();
    expect(view.getByTestId(QUIZ)).toBeTruthy();
    expect(mockNavigation.goBack).not.toHaveBeenCalled();
    await completeQuiz(view, PREFIX, WORDS);
    expect(view.getByText(DONE)).toBeTruthy();
  });

  it('stays through a lock and the background', async () => {
    const view = await openCheck();
    await completeQuiz(view, PREFIX, WORDS);
    await lock(view);
    await unlock(view);
    await appState('background');
    expect(view.getByText(DONE)).toBeTruthy();
    expect(mockNavigation.goBack).not.toHaveBeenCalled();
  });
});

const interruptions = [
  [
    'a lock',
    async (view: View) => {
      await lock(view);
      expect(tree(view)).not.toContain('abandon');
      await unlock(view);
    },
  ],
  ['going to the background', () => appState('background')],
  [
    'switching to another tab',
    () => act(async () => mockBlurListeners.forEach((leave) => leave())),
  ],
] as const;

describe.each(interruptions)('%s', (_name, interrupt) => {
  it('drops a shown phrase, stays open, and needs a new unlock', async () => {
    const view = await openPhrase();
    await interrupt(view);
    expectChoose(view);
    // The app is not left blocked by a screen that shows no secret.
    expect(mockBlocks).toBe(0);
    expect(mockNavigation.goBack).not.toHaveBeenCalled();
    expect(mockReveal).toHaveBeenCalledTimes(1);
    const checked = mockRekeyCheck.mock.lastCall;
    await fireEvent.press(view.getByLabelText(SHOW));
    expect(mockWithFreshAuth).toHaveBeenCalledTimes(2);
    expect(view.getByText('absorb')).toBeTruthy();
    // The new unlock asks for new rekey reads of the same account.
    const [address, visit] = mockRekeyCheck.mock.lastCall!;
    expect(address).toBe('ADDRESS_A');
    expect(visit).not.toBe(checked![1]);
  });

  it('drops the check and marks nothing', async () => {
    const view = await openCheck();
    await interrupt(view);
    expectChoose(view);
    expect(view.queryByTestId(QUIZ)).toBeNull();
    expect(mockMarkBackupVerified).not.toHaveBeenCalled();
  });

  it.each([
    ['success', (p: ReturnType<typeof deferred<string>>) => p.resolve(PHRASE)],
    [
      'failure',
      (p: ReturnType<typeof deferred<string>>) => p.reject(authError('failed')),
    ],
  ] as const)(
    'aborts a pending unlock and ignores its late %s',
    async (_kind, settle) => {
      const pending = deferred<string>();
      mockWithFreshAuth.mockReturnValueOnce(pending.promise);
      const view = await open();
      await startPress(view, SHOW);
      expect(authSignal().aborted).toBe(false);
      await interrupt(view);
      expect(authSignal().aborted).toBe(true);
      expectChoose(view);
      await act(async () => settle(pending));
      expectChoose(view);
      expect(view.queryByText(FAILED)).toBeNull();
    }
  );

  it('a late result does not end a newer unlock', async () => {
    const first = deferred<string>();
    const second = deferred<string>();
    mockWithFreshAuth
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const view = await open();
    await startPress(view, SHOW);
    await interrupt(view);
    await startPress(view, HAVE_IT);
    await act(async () => first.resolve(PHRASE));
    expect(view.queryByText('absorb')).toBeNull();
    expect(view.getByLabelText(HAVE_IT)).toBeDisabled();
    await act(async () => second.resolve(PHRASE));
    expect(view.getByTestId(QUIZ)).toBeTruthy();
  });

  it('a write that finishes afterwards changes nothing on screen', async () => {
    for (const settle of ['resolve', 'reject'] as const) {
      const write = deferred<void>();
      mockMarkBackupVerified.mockReturnValueOnce(write.promise);
      const view = await openCheck();
      await completeQuiz(view, PREFIX, WORDS);
      await interrupt(view);
      await act(async () =>
        settle === 'resolve' ? write.resolve() : write.reject(new Error('no'))
      );
      expectChoose(view);
      expect(Alert.alert).not.toHaveBeenCalled();
      await view.unmount();
    }
  });
});

it('drops a phrase that arrives under the cover, before the cover renders', async () => {
  const pending = deferred<string>();
  mockWithFreshAuth.mockReturnValueOnce(pending.promise);
  const view = await open();
  await startPress(view, SHOW);
  // Only the synchronous cover flag is set; the hook has not reported it yet.
  setCovered(true);
  await act(async () => pending.resolve(PHRASE));
  setCovered(false);
  expectChoose(view);
});

it('keeps the phrase on inactive (the Face ID sheet makes the app inactive)', async () => {
  const pending = deferred<string>();
  mockWithFreshAuth.mockReturnValueOnce(pending.promise);
  const view = await open();
  await startPress(view, SHOW);
  await appState('inactive');
  expect(authSignal().aborted).toBe(false);
  await act(async () => pending.resolve(PHRASE));
  await appState('inactive');
  expect(view.getByText('absorb')).toBeTruthy();
});

it('cancels the pending unlock when the screen unmounts', async () => {
  const pending = deferred<string>();
  mockWithFreshAuth.mockReturnValueOnce(pending.promise);
  const view = await open();
  await startPress(view, SHOW);
  expect(authSignal().aborted).toBe(false);
  await view.unmount();
  expect(authSignal().aborted).toBe(true);
  await act(async () => pending.resolve(PHRASE));
  expect(mockMarkBackupVerified).not.toHaveBeenCalled();
});

describe.each(['lightTheme', 'darkTheme'] as const)('in %s', (theme) => {
  it('clears the tab bar, names every button and uses plain words on each step', async () => {
    mockTheme = theme;
    const inTabs = () => (
      <TabBarInsets bottom={34}>
        <RecoveryPhraseScreen />
      </TabBarInsets>
    );
    const view = await render(inTabs());
    const checkStep = () => {
      expect(tree(view)).not.toMatch(/authenticat|verif(y|ied)\b|transaction/i);
      for (const button of view.getAllByRole('button')) {
        // A button is named by its label, or by the text inside it.
        const named =
          !!button.props.accessibilityLabel ||
          within(button).queryAllByText(/\w/).length > 0;
        expect(named).toBe(true);
      }
      const [scroller] = view.container.queryAll(
        (node) => node.type === ('RCTScrollView' as never)
      );
      const { paddingBottom } = StyleSheet.flatten(
        scroller.props.contentContainerStyle
      );
      expect(paddingBottom).toBeGreaterThan(tabBarHeight(34));
    };
    checkStep();
    await fireEvent.press(view.getByLabelText(SHOW));
    checkStep();
    await fireEvent.press(view.getByText(WRITTEN));
    checkStep();
    await completeQuiz(view, PREFIX, WORDS);
    expect(view.getByText(DONE)).toBeTruthy();
    checkStep();
  });

  it('offers Share only with the phrase, after a warning, and never Copy', async () => {
    mockTheme = theme;
    const share = jest.spyOn(Share, 'share').mockResolvedValue({
      action: Share.dismissedAction,
      activityType: undefined,
    });
    const copy = jest
      .spyOn(Clipboard, 'setStringAsync')
      .mockResolvedValue(true);
    const view = await open();
    const expectNoCopy = () => {
      expect(view.queryByLabelText(/^cop(y|ied)/i)).toBeNull();
      expect(view.queryByText(/^cop(y|ied)/i)).toBeNull();
    };
    expectNoCopy();
    expect(view.queryByLabelText('Share')).toBeNull();

    await fireEvent.press(view.getByLabelText(SHOW));
    expectNoCopy();
    await fireEvent.press(view.getByLabelText('Share'));
    expect(share).not.toHaveBeenCalled();
    const warning = jest
      .mocked(Alert.alert)
      .mock.calls.find(([title]) => title === 'Security Warning');
    await act(async () =>
      warning?.[2]?.find(({ text }) => text === 'Share Anyway')?.onPress?.()
    );
    expect(share).toHaveBeenCalledTimes(1);
    expect(share).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining(PHRASE) })
    );

    await fireEvent.press(view.getByText(WRITTEN));
    expectNoCopy();
    await completeQuiz(view, PREFIX, WORDS);
    expect(view.getByText(DONE)).toBeTruthy();
    expectNoCopy();
    expect(copy).not.toHaveBeenCalled();
  });
});
