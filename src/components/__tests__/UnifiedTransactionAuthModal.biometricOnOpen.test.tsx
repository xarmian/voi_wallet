import React from 'react';
import { act, render } from '@testing-library/react-native';
import UnifiedTransactionAuthModal from '../UnifiedTransactionAuthModal';

jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/services/auth/transactionAuthController', () => ({}));
jest.mock('@/services/secure', () => ({
  AccountSecureStorage: { getCredentialSource: jest.fn(async () => 'pin') },
}));
jest.mock('@/services/transactions/unifiedSigner', () => ({}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }), {
  virtual: true,
});
jest.mock('@/components/remoteSigner', () => ({
  AnimatedQRCode: () => null,
  AnimatedQRScanner: () => null,
}));
jest.mock('@/services/remoteSigner', () => ({
  RemoteSignerService: { decodePayload: jest.fn(), encodePayload: jest.fn() },
}));
jest.mock('@/types/remoteSigner', () => ({
  isRemoteSignerResponse: jest.fn(() => false),
}));
jest.mock('@/utils/haptics', () => ({ hapticNotify: jest.fn() }));

const message = 'Authenticate to send 3 VOI to Savings';

async function open({
  biometricOnOpen = true,
  biometricAvailable = true,
  isLedgerFlow = false,
} = {}) {
  const idle = {
    state: 'idle',
    biometricAvailable: false,
    requiresBiometric: false,
    isLedgerFlow: false,
    isRemoteSignerFlow: false,
    pinAttempts: 0,
    maxPinAttempts: 5,
    isLocked: false,
    ledgerStatus: 'idle',
  };
  let state = idle;
  const listeners = new Set<(next: typeof state) => void>();
  const publish = (next: typeof state) => {
    state = next;
    for (const listener of listeners) listener(state);
  };
  const controller = {
    getState: () => state,
    subscribe: (listener: (next: typeof state) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    initializeSigningFlow: jest.fn(async () => {
      publish({
        ...idle,
        state: 'authenticating',
        biometricAvailable,
        requiresBiometric: biometricAvailable,
        isLedgerFlow,
      });
    }),
    authenticateWithBiometrics: jest.fn(async () => false),
    resetAfterDismiss: () => publish(idle),
  };
  const props = {
    controller: controller as never,
    request: { type: 'voi_transfer' } as never,
    onComplete: jest.fn(),
    onCancel: jest.fn(),
    message,
    biometricOnOpen,
  };
  const modal = (visible: boolean) => (
    <UnifiedTransactionAuthModal {...props} visible={visible} />
  );
  const view = await render(modal(true));
  expect(controller.initializeSigningFlow).toHaveBeenCalledTimes(1);
  return {
    view,
    authenticate: controller.authenticateWithBiometrics,
    update: (changes: Partial<typeof state>) =>
      act(() => publish({ ...state, ...changes })),
    show: (visible: boolean) => view.rerender(modal(visible)),
  };
}

it('starts biometrics once with the transaction message', async () => {
  const { authenticate } = await open();
  expect(authenticate).toHaveBeenCalledTimes(1);
  expect(authenticate).toHaveBeenCalledWith(message);
});

it('shows the PIN keypad without starting biometrics when biometricOnOpen is false', async () => {
  const { view, authenticate } = await open({ biometricOnOpen: false });
  expect(authenticate).not.toHaveBeenCalled();
  expect(view.getByText('5')).toBeEnabled();
});

it('skips biometrics when unavailable', async () => {
  const { authenticate } = await open({ biometricAvailable: false });
  expect(authenticate).not.toHaveBeenCalled();
});

it('skips biometrics for a Ledger signer even with biometricOnOpen enabled', async () => {
  const { authenticate } = await open({ isLedgerFlow: true });
  expect(authenticate).not.toHaveBeenCalled();
});

it('keeps the PIN keypad available after a failed biometric attempt without retrying', async () => {
  const { view, authenticate, show } = await open();
  expect(view.getByText('5')).toBeEnabled();
  await show(true);
  expect(view.getByText('5')).toBeEnabled();
  expect(authenticate).toHaveBeenCalledTimes(1);
});

it('keeps PIN entry active without retrying when the controller invalidates biometrics', async () => {
  const { view, authenticate, update } = await open();
  await expect(authenticate.mock.results[0].value).resolves.toBe(false);
  expect(view.getByLabelText('Use biometrics')).toBeEnabled();
  await update({ biometricAvailable: false, requiresBiometric: false });
  expect(view.queryByLabelText('Use biometrics')).toBeNull();
  await update({ state: 'authenticating', pinAttempts: 1 });
  expect(authenticate).toHaveBeenCalledTimes(1);
  expect(view.getByText('5')).toBeEnabled();
});

it('starts biometrics once more after closing and reopening', async () => {
  const { authenticate, show } = await open();
  expect(authenticate).toHaveBeenCalledTimes(1);
  await show(false);
  expect(authenticate).toHaveBeenCalledTimes(1);
  await show(true);
  expect(authenticate).toHaveBeenCalledTimes(2);
});
