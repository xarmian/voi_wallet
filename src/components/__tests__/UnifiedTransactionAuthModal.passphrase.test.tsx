/**
 * A wallet secured with a passphrase approves a transaction by typing it: the
 * sheet shows a masked text field and a Confirm button instead of the PIN dots
 * and keypad, and reads which one the wallet uses each time it opens.
 *
 * SECURITY NOTE: the passphrases below are throwaway test strings.
 */
import React from 'react';
import {
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  TextInput,
} from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';
import type { TestInstance } from 'test-renderer';
import { AccountSecureStorage } from '@/services/secure';
import { hapticNotify } from '@/utils/haptics';
import { resetCoverForTests, setCovered } from '@/utils/lockCover';

jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/services/secure', () => ({
  AccountSecureStorage: {
    getCredentialSource: jest.fn(),
    getPinThrottleState: jest.fn(),
  },
}));
jest.mock('@/services/auth/transactionAuthController', () => ({}));
jest.mock('@/services/transactions/unifiedSigner', () => ({}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('@/components/remoteSigner', () => ({}));
jest.mock('@/services/remoteSigner', () => ({ RemoteSignerService: {} }));
jest.mock('@/types/remoteSigner', () => ({}));
jest.mock('@/utils/haptics', () => ({ hapticNotify: jest.fn() }));

import UnifiedTransactionAuthModal from '../UnifiedTransactionAuthModal';

const PASSPHRASE = ' a throwaway test phrase ';
const PLACEHOLDER = 'Enter your passphrase';
const getCredentialSource = jest.mocked(
  AccountSecureStorage.getCredentialSource
);
const getThrottle = jest.mocked(AccountSecureStorage.getPinThrottleState);
type View = Awaited<ReturnType<typeof render>>;
type Source = Awaited<
  ReturnType<typeof AccountSecureStorage.getCredentialSource>
>;

const idle = {
  state: 'idle',
  error: null as Error | null,
  biometricAvailable: false,
  isLedgerFlow: false,
  isRemoteSignerFlow: false,
  pinRefused: false,
  pinUnreadable: false,
  ledgerStatus: 'idle',
};
type State = typeof idle;

function makeController(overrides: Partial<State> = {}) {
  let state: State = idle;
  const listeners = new Set<(next: State) => void>();
  const publish = (next: State) => {
    state = next;
    listeners.forEach((listener) => listener(state));
  };
  return {
    getState: () => state,
    subscribe: (listener: (next: State) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    initializeSigningFlow: jest.fn(async () =>
      publish({ ...idle, state: 'authenticating', ...overrides })
    ),
    authenticateWithPin: jest.fn(async (_secret: string) => true),
    authenticateWithBiometrics: jest.fn(async () => false),
    cancel: jest.fn(),
    resetAfterDismiss: jest.fn(() => publish(idle)),
    update: (changes: Partial<State>) => publish({ ...state, ...changes }),
  };
}

async function open({
  source = 'passphrase' as Source | Promise<Source>,
  state = {} as Partial<State>,
  biometricOnOpen = false,
  visible = true,
} = {}) {
  getCredentialSource.mockImplementation(async () => source);
  const controller = makeController(state);
  const onCancel = jest.fn();
  const request = { type: 'voi_transfer' } as never;
  const sheet = (shown: boolean) => (
    <UnifiedTransactionAuthModal
      visible={shown}
      controller={controller as never}
      request={request}
      onComplete={jest.fn()}
      onCancel={onCancel}
      biometricOnOpen={biometricOnOpen}
    />
  );
  const view = await render(sheet(visible));
  return {
    view,
    controller,
    onCancel,
    show: (shown: boolean) => view.rerender(sheet(shown)),
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

const field = (view: View) => view.getByPlaceholderText(PLACEHOLDER);
const type = (view: View, text: string) =>
  fireEvent.changeText(field(view), text);
const confirm = (view: View) => fireEvent.press(view.getByText('Confirm'));

function expectPassphraseField(view: View) {
  expect(field(view)).toBeTruthy();
  expect(view.getByText('Confirm')).toBeTruthy();
  expect(view.queryByTestId('pin-keypad')).toBeNull();
  for (const digit of '0123456789') expect(view.queryByText(digit)).toBeNull();
}

function expectKeypad(view: View) {
  expect(view.queryByPlaceholderText(PLACEHOLDER)).toBeNull();
  expect(view.queryByText('Confirm')).toBeNull();
  for (const digit of '0123456789') expect(view.getByText(digit)).toBeTruthy();
}

function scrollAncestor(node: TestInstance) {
  for (let n = node.parent; n; n = n.parent) {
    if (n.type === 'RCTScrollView') return n;
  }
  return null;
}

beforeEach(() => {
  resetCoverForTests();
  getThrottle.mockResolvedValue({ lockedUntil: null, attemptsRemaining: 5 });
  jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  resetCoverForTests();
  jest.restoreAllMocks();
});

describe('a passphrase wallet', () => {
  it('shows a masked field and Confirm instead of the keypad', async () => {
    const { view } = await open();
    expectPassphraseField(view);
    expect(field(view).props).toMatchObject({
      secureTextEntry: true,
      autoCapitalize: 'none',
      autoCorrect: false,
      value: '',
    });
  });

  it('never submits while typing, then Confirm submits the exact text once', async () => {
    const { view, controller } = await open();
    expect(view.getByText('Confirm')).toBeDisabled();
    for (let end = 1; end <= PASSPHRASE.length; end++) {
      await type(view, PASSPHRASE.slice(0, end));
    }
    expect(field(view).props.value).toBe(PASSPHRASE);
    expect(controller.authenticateWithPin).not.toHaveBeenCalled();
    await confirm(view);
    expect(controller.authenticateWithPin.mock.calls).toEqual([[PASSPHRASE]]);
  });

  it('submits from the keyboard, but not an empty field', async () => {
    const { view, controller } = await open();
    await fireEvent(field(view), 'submitEditing');
    expect(controller.authenticateWithPin).not.toHaveBeenCalled();
    await type(view, PASSPHRASE);
    await fireEvent(field(view), 'submitEditing');
    expect(controller.authenticateWithPin.mock.calls).toEqual([[PASSPHRASE]]);
  });

  it('submits once when the keyboard and Confirm fire together', async () => {
    const check = deferred<boolean>();
    const { view, controller } = await open();
    controller.authenticateWithPin.mockReturnValue(check.promise);
    await type(view, PASSPHRASE);
    // Both handlers of one commit: neither sees the state the other one set.
    const { onSubmitEditing } = field(view).props;
    await act(async () => {
      onSubmitEditing({});
      onSubmitEditing({});
    });
    expect(controller.authenticateWithPin).toHaveBeenCalledTimes(1);
    expect(view.getByText('Confirm')).toBeDisabled();
    expect(field(view).props.editable).toBe(false);
    await confirm(view);
    await fireEvent(field(view), 'submitEditing');
    expect(controller.authenticateWithPin).toHaveBeenCalledTimes(1);

    await act(async () => check.resolve(false));
    await type(view, PASSPHRASE);
    await confirm(view);
    expect(controller.authenticateWithPin).toHaveBeenCalledTimes(2);
  });

  it('does not submit once the app is covered', async () => {
    const { view, controller } = await open();
    await type(view, PASSPHRASE);
    const { onSubmitEditing, onChangeText } = field(view).props;
    await act(async () => {
      setCovered(true);
      onSubmitEditing({});
    });
    // The keyboard can hand over its last text as it closes.
    await act(async () => onChangeText(PASSPHRASE));
    expect(controller.authenticateWithPin).not.toHaveBeenCalled();
    await act(async () => setCovered(false));
    expect(field(view).props.value).toBe('');
  });

  it('blocks the field and Confirm during a lockout', async () => {
    getThrottle.mockResolvedValue({
      lockedUntil: Date.now() + 300_000,
      attemptsRemaining: 0,
    });
    const { view } = await open();
    expect(field(view).props.editable).toBe(false);
    expect(view.getByText('Confirm')).toBeDisabled();
    expect(view.getByText(/passphrase entry is paused/)).toBeTruthy();
  });

  it('clears a wrong passphrase and names it in the message', async () => {
    const { view, controller } = await open();
    controller.authenticateWithPin.mockImplementation(async () => {
      getThrottle.mockResolvedValue({
        lockedUntil: null,
        attemptsRemaining: 4,
      });
      controller.update({ pinRefused: true });
      return false;
    });
    await type(view, PASSPHRASE);
    await confirm(view);
    expect(field(view).props.value).toBe('');
    expect(hapticNotify).toHaveBeenCalledWith('error');
    expect(
      view.getByText('Incorrect passphrase. 4 attempts remaining.')
    ).toBeTruthy();
    expect(view.queryByText(/\bPIN\b/)).toBeNull();
  });

  it('names the passphrase when the stored one cannot be read', async () => {
    const { view } = await open({ state: { pinUnreadable: true } });
    expect(
      view.getByText(
        "Couldn't read the stored passphrase. Try again in a moment."
      )
    ).toBeTruthy();
    expect(view.queryByText(/\bPIN\b/)).toBeNull();
  });
});

describe('a PIN wallet', () => {
  it('keeps the keypad and submits at six digits', async () => {
    const { view, controller } = await open({ source: 'pin' });
    expectKeypad(view);
    for (const digit of '12345') await fireEvent.press(view.getByText(digit));
    expect(controller.authenticateWithPin).not.toHaveBeenCalled();
    await fireEvent.press(view.getByText('6'));
    expect(controller.authenticateWithPin.mock.calls).toEqual([['123456']]);
  });

  it('keeps its wording', async () => {
    getThrottle.mockResolvedValue({ lockedUntil: null, attemptsRemaining: 3 });
    const { view } = await open({ source: 'pin', state: { pinRefused: true } });
    expect(view.getByText('Incorrect PIN. 3 attempts remaining.')).toBeTruthy();
  });
});

describe('reading the credential kind', () => {
  it('shows the keypad until the read resolves, and drops digits typed before', async () => {
    const read = deferred<Source>();
    const { view, controller } = await open({ source: read.promise });
    expectKeypad(view);
    await fireEvent.press(view.getByText('1'));
    await act(async () => read.resolve('passphrase'));
    expectPassphraseField(view);
    expect(field(view).props.value).toBe('');
    expect(controller.authenticateWithPin).not.toHaveBeenCalled();
  });

  it.each([
    ['rejects', () => Promise.reject(new Error('Keychain unavailable'))],
    ['finds nothing', () => Promise.resolve(null)],
  ])('keeps the keypad when the read %s', async (_name, read) => {
    const { view, show } = await open();
    expectPassphraseField(view);
    await show(false);
    getCredentialSource.mockImplementation(read);
    await show(true);
    expectKeypad(view);
  });

  it('reads nothing before the sheet opens', async () => {
    const { view, show } = await open({ visible: false });
    expect(getCredentialSource).not.toHaveBeenCalled();
    await show(true);
    expect(getCredentialSource).toHaveBeenCalledTimes(1);
    expectPassphraseField(view);
  });

  it('follows a change made between two opens of the mounted sheet', async () => {
    const { view, show } = await open({ source: 'pin' });
    expectKeypad(view);
    for (const next of ['passphrase', 'pin'] as const) {
      await show(false);
      getCredentialSource.mockResolvedValue(next);
      await show(true);
      if (next === 'pin') expectKeypad(view);
      else expectPassphraseField(view);
    }
  });

  it.each([
    ['pin', 'passphrase'],
    ['passphrase', 'pin'],
  ] as const)(
    'ignores a late %s answer from an earlier open',
    async (stale, current) => {
      const first = deferred<Source>();
      const { view, show } = await open({ source: first.promise });
      await show(false);
      getCredentialSource.mockResolvedValue(current);
      await show(true);
      await act(async () => first.resolve(stale));
      if (current === 'pin') expectKeypad(view);
      else expectPassphraseField(view);
    }
  );
});

describe('clearing the typed passphrase', () => {
  it('on app cover', async () => {
    const { view } = await open();
    await type(view, PASSPHRASE);
    await act(async () => setCovered(true));
    expect(view.queryByPlaceholderText(PLACEHOLDER)).toBeNull();
    await act(async () => setCovered(false));
    expect(field(view).props.value).toBe('');
  });

  it('on close', async () => {
    const { view, show } = await open();
    await type(view, PASSPHRASE);
    await show(false);
    await show(true);
    expect(field(view).props.value).toBe('');
  });

  it('on cancel, even before the caller hides the sheet', async () => {
    const { view, controller, onCancel } = await open();
    await type(view, PASSPHRASE);
    await fireEvent.press(view.getByText('Cancel'));
    expect(onCancel).toHaveBeenCalledTimes(1);
    await act(async () => controller.update({ state: 'authenticating' }));
    expect(field(view).props.value).toBe('');
  });

  it('ignores text the closing keyboard hands over after a cancel', async () => {
    const { view, controller } = await open();
    await type(view, PASSPHRASE);
    const { onChangeText } = field(view).props;
    await fireEvent.press(view.getByText('Cancel'));
    await act(async () => onChangeText(PASSPHRASE));
    await act(async () => controller.update({ state: 'authenticating' }));
    expect(field(view).props.value).toBe('');
  });
});

describe('biometrics next to the passphrase', () => {
  it('offers the button only when biometrics are available', async () => {
    getThrottle.mockResolvedValue({
      lockedUntil: Date.now() + 300_000,
      attemptsRemaining: 0,
    });
    const { view, controller } = await open({
      state: { biometricAvailable: true },
    });
    await fireEvent.press(view.getByLabelText('Use biometrics'));
    expect(controller.authenticateWithBiometrics).toHaveBeenCalledTimes(1);
    expect(view.getByLabelText('Use biometrics')).toBeEnabled();
    await act(async () => controller.update({ biometricAvailable: false }));
    expect(view.queryByLabelText('Use biometrics')).toBeNull();
  });

  it('disables the button while a passphrase is checked', async () => {
    const check = deferred<boolean>();
    const { view, controller } = await open({
      state: { biometricAvailable: true },
    });
    controller.authenticateWithPin.mockReturnValue(check.promise);
    await type(view, PASSPHRASE);
    await confirm(view);
    expect(view.getByLabelText('Use biometrics')).toBeDisabled();
    await act(async () => check.resolve(false));
    expect(view.getByLabelText('Use biometrics')).toBeEnabled();
  });

  it.each([
    { biometricOnOpen: true, biometricAvailable: true, autoFocus: false },
    { biometricOnOpen: true, biometricAvailable: false, autoFocus: true },
    { biometricOnOpen: false, biometricAvailable: true, autoFocus: true },
  ])('%j', async ({ biometricOnOpen, biometricAvailable, autoFocus }) => {
    const { view, controller } = await open({
      biometricOnOpen,
      state: { biometricAvailable },
    });
    expect(field(view).props.autoFocus).toBe(autoFocus);
    expect(controller.authenticateWithBiometrics).toHaveBeenCalledTimes(
      autoFocus ? 0 : 1
    );
  });
});

describe('with the software keyboard', () => {
  it.each([
    ['ios', 'padding'],
    ['android', 'height'],
  ] as const)('lifts the sheet above it on %s', async (os, behavior) => {
    jest.replaceProperty(Platform, 'OS', os);
    const avoiding = jest.spyOn(KeyboardAvoidingView.prototype, 'render');
    const { view } = await open();
    const { props } = avoiding.mock.contexts.at(-1) as KeyboardAvoidingView;
    expect(props).toMatchObject({ behavior, enabled: true });
    // It has to fill the window to measure how far the keyboard reaches.
    expect(StyleSheet.flatten(props.style)).toMatchObject({
      flex: 1,
      justifyContent: 'flex-end',
    });
    const scroll = scrollAncestor(field(view))!;
    expect(scrollAncestor(view.getByText('Confirm'))).toBe(scroll);
    expect(scroll.props.keyboardShouldPersistTaps).toBe('handled');
    expect(StyleSheet.flatten(scroll.props.style).flexShrink).toBe(1);
  });

  it('leaves the PIN sheet where it is', async () => {
    const avoiding = jest.spyOn(KeyboardAvoidingView.prototype, 'render');
    await open({ source: 'pin' });
    const { props } = avoiding.mock.contexts.at(-1) as KeyboardAvoidingView;
    expect(props.enabled).toBe(false);
  });

  it('scrolls the focused field and Confirm into the smaller sheet', async () => {
    const scrollTo = jest.spyOn(ScrollView.prototype, 'scrollTo');
    const isFocused = jest.spyOn(TextInput.prototype, 'isFocused');
    const { view } = await open();
    const scroll = scrollAncestor(field(view))!;
    const form = view.getByTestId('passphrase-form');
    const layout = (y: number) => ({
      nativeEvent: { layout: { x: 0, y, width: 300, height: 200 } },
    });

    isFocused.mockReturnValue(false);
    await fireEvent(form, 'layout', layout(120));
    await fireEvent(scroll, 'layout', layout(0));
    expect(scrollTo).not.toHaveBeenCalled();

    // The keyboard takes its space from the scroll view.
    isFocused.mockReturnValue(true);
    await fireEvent(scroll, 'layout', layout(0));
    expect(scrollTo).toHaveBeenLastCalledWith({ y: 120, animated: true });

    // A message above the field moves it down.
    await fireEvent(form, 'layout', layout(150));
    expect(scrollTo).toHaveBeenLastCalledWith({ y: 150, animated: true });
    expect(scrollTo).toHaveBeenCalledTimes(2);
  });

  it('scrolls again once the keyboard has finished opening', async () => {
    const remove = jest.fn();
    let keyboardOpened: (() => void) | undefined;
    jest.spyOn(Keyboard, 'addListener').mockImplementation(((
      event: string,
      handler: () => void
    ) => {
      if (event !== 'keyboardDidShow') return { remove: jest.fn() };
      keyboardOpened = handler;
      return { remove };
    }) as never);
    const scrollTo = jest.spyOn(ScrollView.prototype, 'scrollTo');
    const isFocused = jest.spyOn(TextInput.prototype, 'isFocused');
    // Only this sheet's own listener: the avoiding view adds others.
    jest
      .spyOn(KeyboardAvoidingView.prototype, 'componentDidMount')
      .mockImplementation(() => {});
    const { view, show } = await open();
    isFocused.mockReturnValue(false);
    await fireEvent(view.getByTestId('passphrase-form'), 'layout', {
      nativeEvent: { layout: { x: 0, y: 120, width: 300, height: 200 } },
    });
    keyboardOpened!();
    expect(scrollTo).not.toHaveBeenCalled();

    isFocused.mockReturnValue(true);
    keyboardOpened!();
    expect(scrollTo).toHaveBeenLastCalledWith({ y: 120, animated: true });

    await show(false);
    expect(remove).toHaveBeenCalledTimes(1);
  });
});
