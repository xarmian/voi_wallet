// The real controller drives the real modal; the signer, storage and the
// services that reach a device or the network are fake.
import React from 'react';
import { AppState } from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';

jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }), {
  virtual: true,
});
jest.mock('@/components/remoteSigner', () => ({
  AnimatedQRCode: () => null,
  AnimatedQRScanner: () => null,
}));
jest.mock('@/utils/haptics', () => ({ hapticNotify: jest.fn() }));
jest.mock('@/services/messaging/keyDerivation', () => ({
  clearMessagingKeyCache: jest.fn(),
}));
jest.mock('expo-local-authentication', () => ({
  __esModule: true,
  hasHardwareAsync: jest.fn(async () => false),
  isEnrolledAsync: jest.fn(async () => false),
  authenticateAsync: jest.fn(),
}));
jest.mock('@/services/secure/AccountSecureStorage', () => ({
  AccountSecureStorage: {
    hasPin: jest.fn(async () => true),
    isBiometricEnabled: jest.fn(async () => false),
    getCredentialSource: jest.fn(async () => 'pin'),
    verifyPin: jest.fn(async () => true),
    checkPin: require('@/__tests__/fixtures/checkPinMock').checkPinMock,
    getBiometricSecret: jest.fn(),
    clearPrivateKeyCache: jest.fn(),
  },
}));
jest.mock('@/services/secure/biometricUnlock', () => ({
  unlockVaultWithBiometrics: jest.fn(),
}));
jest.mock('@/services/secure/keyManager', () => ({
  SecureKeyManager: {
    getPrivateKey: jest.fn(),
    getSigningInfo: jest.fn(async () => ({
      signingAddress: 'ADDR',
      canSign: true,
    })),
    getLedgerSigningInfo: jest.fn(async () => null),
  },
}));
const mockSign = jest.fn();
jest.mock('@/services/transactions/unifiedSigner', () => ({
  signsSequentially: () => false,
  UnifiedTransactionSigner: {
    getInstance: () => ({
      signTransaction: (...args: unknown[]) => mockSign(...args),
    }),
  },
}));
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: {
    getAllAccounts: jest.fn(async () => [
      { address: 'ADDR', type: 'standard' },
    ]),
    getCurrentWallet: jest.fn(),
  },
}));
jest.mock('@/services/ledger/transport', () => ({
  ledgerTransportService: {
    startDiscovery: jest.fn(async () => () => {}),
    on: jest.fn(),
    off: jest.fn(),
    getConnectedDevice: jest.fn(),
    getDevices: jest.fn(() => []),
    connect: jest.fn(),
  },
}));
jest.mock('@/services/ledger/algorand', () => ({
  ledgerAlgorandService: { verifyApp: jest.fn() },
  LedgerAlgorandService: { isCurrentlySigningTransaction: jest.fn() },
}));
jest.mock('@/store/walletStore', () => ({ getRekeyStateStrict: jest.fn() }));
jest.mock('@/services/network', () => ({
  NetworkService: {
    getInstance: jest.fn(() => ({ getCurrentNetworkId: () => 'voi-mainnet' })),
  },
}));
jest.mock('@/services/walletconnect', () => ({
  WalletConnectService: {
    getInstance: () => ({ getApprovedAccountsForChain: () => [] }),
  },
}));
jest.mock('@/services/transactions', () => ({
  TransactionService: { buildTransaction: jest.fn() },
}));
jest.mock('@/services/remoteSigner', () => ({ RemoteSignerService: {} }));

import UnifiedTransactionAuthModal from '../UnifiedTransactionAuthModal';
import { TransactionAuthController } from '@/services/auth/transactionAuthController';
import { AppLockSignal } from '@/services/secure/appLockState';
import type {
  UnifiedSigningCallbacks,
  UnifiedTransactionRequest,
} from '@/services/transactions/unifiedSigner';
import { AccountType } from '@/types/wallet';
import { NetworkId } from '@/types/network';
import { hapticNotify } from '@/utils/haptics';

const request: UnifiedTransactionRequest = {
  type: 'appl',
  account: {
    address: 'ADDR',
    type: AccountType.STANDARD,
  } as UnifiedTransactionRequest['account'],
  networkId: NetworkId.VOI_MAINNET,
  applParams: { senderAddress: 'ADDR', appId: 123 },
};

const failWith = (error: Error) =>
  mockSign.mockImplementationOnce(
    async (
      _request: UnifiedTransactionRequest,
      callbacks: UnifiedSigningCallbacks
    ) => {
      callbacks.onError?.(error);
      callbacks.onComplete?.({ success: false, error });
    }
  );

let controller: TransactionAuthController;
beforeEach(() => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
  Object.defineProperty(AppState, 'currentState', {
    configurable: true,
    writable: true,
    value: 'active',
  });
  AppLockSignal.setUnlocked(true);
  mockSign.mockReset();
  (hapticNotify as jest.Mock).mockClear();
  controller = new TransactionAuthController();
});
afterEach(() => {
  controller.cleanup();
  AppLockSignal.setUnlocked(false);
  jest.restoreAllMocks();
});

async function open() {
  const onComplete = jest.fn();
  const onCancel = jest.fn();
  const modal = (visible: boolean) => (
    <UnifiedTransactionAuthModal
      visible={visible}
      controller={controller}
      request={request}
      onComplete={onComplete}
      onCancel={onCancel}
    />
  );
  const view = await render(modal(true));
  await act(async () => {});
  expect(controller.getState().state).toBe('authenticating');
  const typePin = async () => {
    for (const digit of '123456') await fireEvent.press(view.getByText(digit));
    await act(async () => {});
  };
  const show = async (visible: boolean) => {
    await view.rerender(modal(visible));
    await act(async () => {});
  };
  return { onComplete, onCancel, typePin, show };
}

it('reports a refusal before submit to its caller once', async () => {
  const error = new Error('fee is above the limit');
  failWith(error);
  const { onComplete, onCancel, typePin } = await open();

  await typePin();

  expect(mockSign).toHaveBeenCalledTimes(1);
  expect(onComplete).toHaveBeenCalledTimes(1);
  expect(onComplete).toHaveBeenCalledWith(false, { error });
  expect(onComplete.mock.calls[0][1].error).toBe(error);
  expect(onCancel).not.toHaveBeenCalled();
});

it('takes a new PIN and signs again after a software-auth error', async () => {
  failWith(
    new Error(
      'Transaction signing failed: PIN or passphrase required to access private key'
    )
  );
  const { onComplete, onCancel, typePin } = await open();

  await typePin();

  expect(mockSign).toHaveBeenCalledTimes(1);
  expect(onComplete).not.toHaveBeenCalled();

  const result = { success: true, transactionId: 'TXID' };
  mockSign.mockImplementationOnce(
    async (
      _request: UnifiedTransactionRequest,
      callbacks: UnifiedSigningCallbacks
    ) => callbacks.onComplete?.(result)
  );
  await typePin();

  expect(mockSign).toHaveBeenCalledTimes(2);
  expect(onComplete).toHaveBeenCalledTimes(1);
  expect(onComplete).toHaveBeenCalledWith(true, result);
  expect(hapticNotify).toHaveBeenCalledTimes(1);
  expect(hapticNotify).toHaveBeenCalledWith('error');
  expect(onCancel).not.toHaveBeenCalled();
});

it('takes a new PIN when it opens again after a refusal', async () => {
  failWith(new Error('fee is above the limit'));
  const { onComplete, typePin, show } = await open();
  await typePin();
  expect(onComplete).toHaveBeenCalledTimes(1);

  await show(false);
  await show(true);
  await typePin();

  expect(mockSign).toHaveBeenCalledTimes(2);
});
