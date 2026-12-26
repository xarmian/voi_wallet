import React from 'react';
import { act, fireEvent, render } from '@testing-library/react-native';

jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));

// Types-only at runtime; avoid loading the heavy controller / native ledger deps.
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
  RemoteSignerService: {
    decodePayload: jest.fn(),
    encodePayload: jest.fn(() => ''),
  },
}));

jest.mock('@/types/remoteSigner', () => ({
  isRemoteSignerResponse: jest.fn(() => false),
}));

jest.mock('@/utils/haptics', () => ({ hapticNotify: jest.fn() }));

import UnifiedTransactionAuthModal from '../UnifiedTransactionAuthModal';

const CANCELLED_TITLE = 'Transaction Cancelled';
const CANCELLED_MESSAGE =
  'You rejected this transaction on your Ledger device.';

// Mirrors TransactionAuthController.getInitialState() — the shape the modal reads.
function initialState(overrides: Record<string, unknown> = {}) {
  return {
    state: 'idle',
    error: null,
    requiresPin: true,
    requiresBiometric: false,
    biometricAvailable: false,
    pinAttempts: 0,
    maxPinAttempts: 5,
    isLocked: false,
    isLedgerFlow: false,
    ledgerStatus: 'idle',
    ledgerDevice: null,
    ledgerError: null,
    isRemoteSignerFlow: false,
    remoteSignerStatus: 'idle',
    remoteSignerRequest: null,
    remoteSignerError: null,
    signingProgress: null,
    result: null,
    ...overrides,
  };
}

// What the controller publishes when a Ledger rejection (or an explicit user
// cancel) stops the flow: cancel() with the rejection latched.
const rejectedState = () =>
  initialState({
    state: 'error',
    error: new Error('Transaction cancelled by user'),
  });

// Fake TransactionAuthController that publishes to the modal's subscription.
// A Ledger flow waiting for the device to confirm.
function makeController() {
  let state = initialState({
    state: 'signing',
    isLedgerFlow: true,
    ledgerStatus: 'waiting_confirmation',
  });
  const listeners = new Set<(next: typeof state) => void>();
  const publish = (next: typeof state) => {
    state = next;
    for (const listener of listeners) listener({ ...state });
  };
  const controller = {
    getState: jest.fn(() => ({ ...state })),
    subscribe: jest.fn((listener: (next: typeof state) => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    }),
    initializeSigningFlow: jest.fn(async () => {}),
    // The controller's own cancel publishes the user's rejection.
    cancel: jest.fn(() => publish(rejectedState())),
    // Leaves the published state in place, so the modal keeps seeing the
    // rejection after it has dismissed.
    resetAfterDismiss: jest.fn(),
    authenticateWithReviewGrant: jest.fn(async () => false),
    authenticateWithPin: jest.fn(async () => false),
    authenticateWithBiometrics: jest.fn(async () => {}),
    retryLedgerConnection: jest.fn(),
    startRemoteSignerScan: jest.fn(),
    processRemoteSignerResponse: jest.fn(async () => {}),
    cancelRemoteSignerFlow: jest.fn(),
  };
  return {
    controller,
    rejectOnDevice: async () => act(async () => publish(rejectedState())),
    // The controller back in its initial state, as resetAfterDismiss leaves it.
    reset: async () => act(async () => publish(initialState())),
  };
}

const walletConnectRequest = {
  type: 'batch_transaction',
  walletConnectParams: {
    transactions: [],
    sessionBinding: {
      topic: 'topic',
      chainId: 'chain',
      networkId: 'voi-mainnet',
      approvedAccounts: [],
    },
  },
};
const inAppRequest = { type: 'voi_transfer' };

// hideOnCancel mirrors a caller that closes the modal from onCancel.
async function open(
  request: Record<string, unknown>,
  { hideOnCancel = true } = {}
) {
  const { controller, rejectOnDevice, reset } = makeController();
  const onCancel = jest.fn();
  const onComplete = jest.fn();
  let visible = true;
  function Host() {
    const [shown, setShown] = React.useState(true);
    visible = shown;
    return (
      <UnifiedTransactionAuthModal
        visible={shown}
        controller={controller as never}
        request={request as never}
        onComplete={onComplete}
        onCancel={() => {
          onCancel();
          if (hideOnCancel) setShown(false);
        }}
      />
    );
  }
  const view = await render(<Host />);
  await act(async () => {});
  return {
    view,
    controller,
    rejectOnDevice,
    reset,
    onCancel,
    onComplete,
    visible: () => visible,
  };
}

// DEFECT: a WalletConnect Ledger rejection closes the modal by itself, so the
// WalletConnect result card is the one result the person sees.
it('WalletConnect Ledger rejection closes the modal with no tap', async () => {
  const h = await open(walletConnectRequest);
  expect(h.onCancel).not.toHaveBeenCalled();
  await h.rejectOnDevice();
  expect(h.onCancel).toHaveBeenCalledTimes(1);
  expect(h.onComplete).not.toHaveBeenCalled();
  expect(h.visible()).toBe(false);
  expect(h.view.queryByText(CANCELLED_TITLE)).toBeNull();
  expect(h.view.queryByText(CANCELLED_MESSAGE)).toBeNull();
});

// DEFECT: the auto-close runs once, even if a rejection is published again
// while the modal is still up.
it('WalletConnect Ledger rejection closes the modal once', async () => {
  const h = await open(walletConnectRequest, { hideOnCancel: false });
  await h.rejectOnDevice();
  expect(h.onCancel).toHaveBeenCalledTimes(1);
  await h.reset();
  await h.rejectOnDevice();
  expect(h.onCancel).toHaveBeenCalledTimes(1);
  expect(h.onComplete).not.toHaveBeenCalled();
});

// REGRESSION: outside WalletConnect a Ledger rejection still shows the cancelled
// state, and Close runs the caller's onCancel once.
it('in-app Ledger rejection shows Transaction Cancelled until Close', async () => {
  const h = await open(inAppRequest);
  await h.rejectOnDevice();
  expect(h.view.getByText(CANCELLED_TITLE)).toBeTruthy();
  expect(h.view.getByText(CANCELLED_MESSAGE)).toBeTruthy();
  expect(h.view.getByText('Close')).toBeTruthy();
  expect(h.visible()).toBe(true);
  expect(h.onCancel).not.toHaveBeenCalled();
  expect(h.onComplete).not.toHaveBeenCalled();
  await fireEvent.press(h.view.getByText('Close'));
  expect(h.onCancel).toHaveBeenCalledTimes(1);
  expect(h.visible()).toBe(false);
});

// REGRESSION: the user's own Cancel in a WalletConnect Ledger flow calls
// onCancel once; the 'Transaction cancelled by user' state the controller's
// cancel publishes must not close it a second time. The modal stays up here,
// so a missing once-guard would show.
it('WalletConnect Ledger Cancel calls onCancel once', async () => {
  const h = await open(walletConnectRequest, { hideOnCancel: false });
  await fireEvent.press(h.view.getByText('Cancel'));
  expect(h.controller.cancel).toHaveBeenCalledWith({ byUser: true });
  expect(h.controller.getState().state).toBe('error');
  await act(async () => {});
  expect(h.onCancel).toHaveBeenCalledTimes(1);
  expect(h.onComplete).not.toHaveBeenCalled();
});
