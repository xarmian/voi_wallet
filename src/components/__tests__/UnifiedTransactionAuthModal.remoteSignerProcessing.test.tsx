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

const WALLETCONNECT_TEXT =
  'Verifying your signed transaction before returning it to the dApp...';
const SUBMIT_TEXT = 'Verifying and submitting your signed transaction...';

const processingState = (state: string) => ({
  state,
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
  isRemoteSignerFlow: true,
  remoteSignerStatus: 'processing_response',
  remoteSignerRequest: null,
  remoteSignerError: null,
  signingProgress: null,
  result: null,
});

const makeController = (state: string) => ({
  getState: jest.fn(() => processingState(state)),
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
});

const renderProcessing = (state: string, request: Record<string, unknown>) =>
  render(
    <UnifiedTransactionAuthModal
      visible
      controller={makeController(state) as never}
      request={request as never}
      onComplete={jest.fn()}
      onCancel={jest.fn()}
    />
  );

const walletConnectRequest = {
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
};

it.each(['signing', 'authenticating'])(
  "DEFECT a WalletConnect request's remote-signer processing text does not claim the wallet submits (%s)",
  async (state) => {
    const view = await renderProcessing(state, walletConnectRequest);
    expect(view.getByText(WALLETCONNECT_TEXT)).toBeTruthy();
    expect(view.queryByText(SUBMIT_TEXT)).toBeNull();
  }
);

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
])(
  'REGRESSION %s still says verifying and submitting',
  async (_name, request) => {
    const view = await renderProcessing('signing', request);
    expect(view.getByText(SUBMIT_TEXT)).toBeTruthy();
    expect(view.queryByText(WALLETCONNECT_TEXT)).toBeNull();
  }
);
