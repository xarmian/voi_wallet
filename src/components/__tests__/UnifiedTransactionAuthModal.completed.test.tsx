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

const completedState = {
  state: 'completed',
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
  result: { success: true, signedTransactions: ['signed fixture'] },
};

const controller = {
  getState: jest.fn(() => ({ ...completedState })),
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

const renderCompleted = (request: Record<string, unknown>) =>
  render(
    <UnifiedTransactionAuthModal
      visible
      controller={controller as never}
      request={request as never}
      onComplete={jest.fn()}
      onCancel={jest.fn()}
    />
  );

it('DEFECT a completed WalletConnect request says the signature is going to the dApp', async () => {
  const view = await renderCompleted({
    type: 'batch_transaction',
    walletConnectParams: {
      transactions: [],
      sessionBinding: {
        topic: 'fixture',
        chainId: 'fixture-chain',
        networkId: 'voi-mainnet',
        approvedAccounts: [],
      },
    },
  });
  expect(view.getByText('Sending to the dApp')).toBeTruthy();
  expect(view.getByText('Returning your signature to the dApp…')).toBeTruthy();
  expect(view.queryByText('Transaction Complete')).toBeNull();
});

it.each([
  ['an in-app batch', { type: 'batch_transaction' }],
  [
    'a batch with no session binding',
    {
      type: 'batch_transaction',
      walletConnectParams: { transactions: [], sessionBinding: null },
    },
  ],
  ['a transfer', { type: 'voi_transfer' }],
])('REGRESSION %s still reads Transaction Complete', async (_name, request) => {
  const view = await renderCompleted(request);
  expect(view.getByText('Transaction Complete')).toBeTruthy();
  expect(view.queryByText('Sending to the dApp')).toBeNull();
});
