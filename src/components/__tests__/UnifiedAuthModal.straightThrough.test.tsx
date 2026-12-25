/**
 * A check that signs nothing goes straight on after a biometric success, so no
 * Confirm stands between a late result and onSuccess. Every way a result can go
 * stale is repeated here for such a purpose; the signing twins are in
 * UnifiedAuthModal.cover, .unmount and .biometricRace.
 */
import React from 'react';
import { act, fireEvent, render } from '@testing-library/react-native';
import * as LocalAuthentication from 'expo-local-authentication';

let mockCancelPress: (() => void) | undefined;
let mockRequestClose: (() => void) | undefined;
jest.mock('react-native', () => {
  const native = jest.requireActual('react-native');
  const descriptors = Object.getOwnPropertyDescriptors(native);
  // Cancel is disabled while a check is pending; its handler is captured to
  // stand for a tap that was already queued.
  descriptors.TouchableOpacity = {
    configurable: true,
    enumerable: true,
    value: (props: React.ComponentProps<typeof native.TouchableOpacity>) => {
      if (
        require('react').isValidElement(props.children) &&
        props.children.props.children === 'Cancel'
      )
        mockCancelPress = props.onPress;
      return require('react').createElement(native.TouchableOpacity, props);
    },
  };
  descriptors.Modal = {
    configurable: true,
    enumerable: true,
    value: (props: React.ComponentProps<typeof native.Modal>) => {
      mockRequestClose = props.onRequestClose;
      return require('react').createElement(native.Modal, props);
    },
  };
  return Object.defineProperties({}, descriptors);
});

jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ authState: { biometricEnabled: true } }),
}));
jest.mock('@/services/secure', () => ({
  AccountSecureStorage: {
    getCredentialSource: jest.fn(async () => 'pin'),
    verifyPin: jest.fn(async () => true),
    checkPin: require('@/__tests__/fixtures/checkPinMock').checkPinMock,
  },
}));
jest.mock('@/utils/haptics', () => ({ hapticNotify: jest.fn() }));
jest.mock('expo-local-authentication', () => ({
  hasHardwareAsync: jest.fn(async () => true),
  isEnrolledAsync: jest.fn(async () => true),
  authenticateAsync: jest.fn(),
}));

import { resetCoverForTests, setCovered } from '@/utils/lockCover';
import UnifiedAuthModal from '../UnifiedAuthModal';

type Purpose = React.ComponentProps<typeof UnifiedAuthModal>['purpose'];
type Result = LocalAuthentication.LocalAuthenticationResult;

const MESSAGE = 'Unlock to show your recovery phrase';
const authenticate = jest.mocked(LocalAuthentication.authenticateAsync);
const onSuccess = jest.fn();
const onCancel = jest.fn();
const element = (visible = true, purpose: Purpose = 'export_keys') => (
  <UnifiedAuthModal
    visible={visible}
    purpose={purpose}
    title="Your recovery phrase"
    message={MESSAGE}
    onSuccess={onSuccess}
    onCancel={onCancel}
  />
);
type View = Awaited<ReturnType<typeof render>>;

/** The OS prompts opened so far, in order; each is answered by its test. */
let prompts: ((result: Result) => void)[];
beforeEach(() => {
  resetCoverForTests();
  prompts = [];
  authenticate.mockImplementation(
    () => new Promise<Result>((resolve) => prompts.push(resolve))
  );
  jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(async () => {
  await act(async () => resetCoverForTests());
  jest.mocked(console.log).mockRestore();
});

it.each(['export_keys', 'delete_account', 'access_private_key'] as const)(
  '%s goes straight on after a biometric success',
  async (purpose) => {
    const view = await render(element(true, purpose));
    expect(prompts).toHaveLength(1);
    expect(view.queryByText(/transaction/i)).toBeNull();
    await act(async () => prompts[0]({ success: true }));
    expect(onSuccess).toHaveBeenCalledTimes(1);
    expect(onSuccess).toHaveBeenCalledWith();
    expect(view.queryByText('Confirm')).toBeNull();
    expect(view.queryByText('Authentication Successful')).toBeNull();
    expect(view.queryByText(/transaction/i)).toBeNull();
  }
);

it('signing still waits for Confirm', async () => {
  const view = await render(element(true, 'sign_transaction'));
  await act(async () => prompts[0]({ success: true }));
  expect(onSuccess).not.toHaveBeenCalled();
  await fireEvent.press(view.getByText('Confirm'));
  expect(onSuccess).toHaveBeenCalledTimes(1);
  expect(onSuccess).toHaveBeenCalledWith();
});

it.each([
  ['export_keys', MESSAGE],
  ['sign_transaction', 'Authenticate to sign transaction'],
] as const)('the system prompt for %s says "%s"', async (purpose, message) => {
  await render(element(true, purpose));
  expect(authenticate).toHaveBeenCalledWith(
    expect.objectContaining({ promptMessage: message })
  );
});

it('a failed biometric does not go on', async () => {
  await render(element());
  await act(async () => prompts[0]({ success: false, error: 'user_cancel' }));
  expect(onSuccess).not.toHaveBeenCalled();
});

it('two prompts opened by a double tap go on once', async () => {
  const view = await render(element());
  await act(async () => prompts[0]({ success: false, error: 'user_cancel' }));
  const button = view.getByText('Use Biometric').parent!;
  await act(async () => {
    button.props.onClick({ stopPropagation() {} });
    button.props.onClick({ stopPropagation() {} });
  });
  await act(async () => prompts.slice(1).forEach((p) => p({ success: true })));
  expect(onSuccess).toHaveBeenCalledTimes(1);
});

describe.each([
  ['nothing happened', null],
  [
    'a lock and unlock',
    async () => {
      await act(async () => setCovered(true));
      await act(async () => setCovered(false));
    },
  ],
  ['a cancel', () => act(async () => mockCancelPress?.())],
  ['a close request', () => act(async () => mockRequestClose?.())],
  ['an unmount', (view: View) => view.unmount()],
  ['a hide', (view: View) => view.rerender(element(false))],
  [
    'a close and a new prompt',
    async (view: View) => {
      await view.rerender(element(false));
      await view.rerender(element(true));
    },
  ],
] as const)('a success that lands after %s', (_name, interrupt) => {
  it(interrupt ? 'is dropped' : 'goes on', async () => {
    const view = await render(element());
    expect(prompts).toHaveLength(1);
    if (interrupt) await interrupt(view);
    await act(async () => prompts[0]({ success: true }));
    expect(onSuccess).toHaveBeenCalledTimes(interrupt ? 0 : 1);
  });
});

it('a success that lands under the cover, before any render, is dropped', async () => {
  await render(element());
  await act(async () => {
    // The cover's own render has not run yet when the result settles.
    prompts[0]({ success: true });
    setCovered(true);
  });
  expect(onSuccess).not.toHaveBeenCalled();
});

it('a new prompt after a stale one still goes on', async () => {
  const view = await render(element());
  await view.rerender(element(false));
  await view.rerender(element(true));
  expect(prompts).toHaveLength(2);
  await act(async () => prompts[0]({ success: true }));
  expect(onSuccess).not.toHaveBeenCalled();
  await act(async () => prompts[1]({ success: true }));
  expect(onSuccess).toHaveBeenCalledTimes(1);
});
