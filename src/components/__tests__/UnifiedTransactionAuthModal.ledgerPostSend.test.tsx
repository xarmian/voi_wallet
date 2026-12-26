import React from 'react';
import { render } from '@testing-library/react-native';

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

// Mirrors TransactionAuthController.getInitialState() — the shape the modal reads.
function idleState(overrides: Record<string, unknown> = {}) {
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

// Minimal fake of TransactionAuthController: a fixed state plus spies for the
// methods the modal drives.
function makeController(initial = idleState()) {
  const state = initial;
  return {
    getState: jest.fn(() => ({ ...state })),
    subscribe: jest.fn(() => () => {}),
    initializeSigningFlow: jest.fn(async () => {}),
    cancel: jest.fn(),
    resetAfterDismiss: jest.fn(),
    authenticateWithReviewGrant: jest.fn(async () => false),
    authenticateWithPin: jest.fn(async () => false),
    authenticateWithBiometrics: jest.fn(async () => {}),
    retryLedgerConnection: jest.fn(),
    startRemoteSignerScan: jest.fn(),
    processRemoteSignerResponse: jest.fn(async () => {}),
    cancelRemoteSignerFlow: jest.fn(),
  };
}

const renderLedger = (
  overrides: Record<string, unknown>,
  request: Record<string, unknown> = { type: 'voi_transfer' }
) =>
  render(
    <UnifiedTransactionAuthModal
      visible
      controller={
        makeController(idleState({ isLedgerFlow: true, ...overrides })) as never
      }
      request={request as never}
      onComplete={jest.fn()}
      onCancel={jest.fn()}
    />
  );

// The transaction is sent in 'processing': there is nothing left to cancel or
// retry, whatever the device reports.
it.each(['error', 'app_required'])(
  'processing with ledgerStatus %s offers neither Cancel nor Try Again',
  async (ledgerStatus) => {
    const view = await renderLedger({
      state: 'processing',
      ledgerStatus,
      ledgerError: 'Ledger device disconnected',
    });
    expect(view.queryByText('Cancel')).toBeNull();
    expect(view.queryByText('Try Again')).toBeNull();
  }
);

it('processing with a batch request offers no Cancel', async () => {
  const view = await renderLedger(
    { state: 'processing', ledgerStatus: 'error' },
    { type: 'batch_transaction' }
  );
  expect(view.queryByText('Cancel')).toBeNull();
  expect(view.queryByText('Try Again')).toBeNull();
});

// REGRESSION: before the send, a device error still offers both.
it('signing with ledgerStatus error offers Cancel and Try Again', async () => {
  const view = await renderLedger({
    state: 'signing',
    ledgerStatus: 'error',
    ledgerError: 'Ledger device disconnected',
  });
  expect(view.getByText('Cancel')).toBeTruthy();
  expect(view.getByText('Try Again')).toBeTruthy();
});

it('signing with ledgerStatus app_required offers Cancel only', async () => {
  const view = await renderLedger({
    state: 'signing',
    ledgerStatus: 'app_required',
  });
  expect(view.getByText('Cancel')).toBeTruthy();
  expect(view.queryByText('Try Again')).toBeNull();
});

it('batch Ledger signing offers Cancel', async () => {
  const view = await renderLedger(
    { state: 'signing', ledgerStatus: 'waiting_confirmation' },
    { type: 'batch_transaction' }
  );
  expect(view.getByText('Cancel')).toBeTruthy();
});
