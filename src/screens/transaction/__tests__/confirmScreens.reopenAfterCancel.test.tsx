/**
 * Cancelling the auth modal and confirming again must ask for the PIN again.
 * The screen, the modal and the auth controller are all real here: the modal
 * stays mounted while it is hidden, so it has to keep hearing the controller.
 */

import React from 'react';
import { act, fireEvent, render } from '@testing-library/react-native';

const ADDRESS = 'OWNADDRESS';
let mockParams: Record<string, unknown>;

jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ goBack: jest.fn(), canGoBack: () => true }),
  useRoute: () => ({ params: mockParams }),
}));
jest.mock('@/store/walletStore', () => ({
  useWalletStore: () => ({
    wallet: {
      accounts: [{ id: 'acct', address: 'OWNADDRESS', type: 'standard' }],
    },
  }),
  useActiveAccount: () => ({
    id: 'acct',
    address: 'OWNADDRESS',
    type: 'standard',
  }),
  getRekeyStateStrict: jest.fn(),
}));
jest.mock('@/store/networkStore', () => ({
  useCurrentNetwork: () => 'voi-mainnet',
}));
jest.mock('@/services/network/ensureActiveNetwork', () => ({
  ensureActiveNetwork: jest.fn(async () => {}),
}));
jest.mock('@/services/network/activeNetwork', () => ({
  ...jest.requireActual('@/services/network/activeNetwork'),
  requireRequestNetwork: jest.fn(),
}));
jest.mock('@/services/network', () => ({
  NetworkService: {
    getInstance: () => ({ getCurrentNetworkId: () => 'voi-mainnet' }),
  },
}));
jest.mock('@/hooks/useTransactionFeeEstimate', () => ({
  useTransactionFeeEstimate: () => undefined,
}));

// What the controller reads to decide which authentication to ask for.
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
    verifyPin: jest.fn(async () => false),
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
      signingAddress: 'OWNADDRESS',
      signingAccountId: 'acct',
    })),
    getLedgerSigningInfo: jest.fn(async () => null),
  },
}));
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: {
    getAllAccounts: jest.fn(async () => [
      { id: 'acct', address: 'OWNADDRESS', type: 'standard' },
    ]),
  },
}));
jest.mock('@/services/transactions/unifiedSigner', () => ({
  signsSequentially: () => false,
  UnifiedTransactionSigner: {
    getInstance: () => ({ signTransaction: jest.fn(), planBatch: jest.fn() }),
  },
}));
jest.mock('@/services/ledger/transport', () => ({
  ledgerTransportService: {
    startDiscovery: jest.fn(async () => () => {}),
    on: jest.fn(),
    off: jest.fn(),
    getConnectedDevice: jest.fn(),
    getDevices: jest.fn(),
    connect: jest.fn(),
  },
}));
jest.mock('@/services/ledger/algorand', () => ({
  ledgerAlgorandService: { verifyApp: jest.fn() },
  LedgerAlgorandService: { isCurrentlySigningTransaction: jest.fn() },
}));
jest.mock('@/services/messaging/keyDerivation', () => ({
  clearMessagingKeyCache: jest.fn(),
}));
jest.mock('@/services/remoteSigner', () => ({
  RemoteSignerService: { decodePayload: jest.fn(), encodePayload: jest.fn() },
}));
jest.mock('@/components/remoteSigner', () => ({
  AnimatedQRCode: () => null,
  AnimatedQRScanner: () => null,
}));

jest.mock('@/utils/address', () => ({
  formatAddress: (address: string) => address,
}));
jest.mock('@/utils/haptics', () => ({ hapticNotify: jest.fn() }));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/hooks/useThemedStyles', () => ({
  useThemedStyles: (create: (theme: unknown) => unknown) =>
    create(require('@/constants/themes').lightTheme),
  useThemeColors: () => require('@/constants/themes').lightTheme.colors,
}));
jest.mock('@/components/common/UniversalHeader', () => () => null);
jest.mock('@/components/common/GlassCard', () => ({
  GlassCard: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('react-native-safe-area-context', () => {
  const { View } = require('react-native');
  return { SafeAreaView: View };
});

import KeyregConfirmScreen from '../KeyregConfirmScreen';
import AppCallConfirmScreen from '../AppCallConfirmScreen';

beforeEach(() => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  jest.restoreAllMocks();
});

const settle = () =>
  act(async () => {
    await new Promise((resolve) => setImmediate(resolve));
  });

it.each([
  [
    'key registration',
    KeyregConfirmScreen,
    { address: ADDRESS, isOnline: false },
    'Go Offline',
  ],
  [
    'app call',
    AppCallConfirmScreen,
    { senderAddress: ADDRESS, appId: 123 },
    'Execute',
  ],
])(
  '%s: asks for the PIN again when confirmed after a cancel',
  async (_name, Screen, params, confirm) => {
    mockParams = params;
    const view = await render(<Screen />);

    for (let attempt = 1; attempt <= 3; attempt += 1) {
      await fireEvent.press(view.getAllByText(confirm).at(-1)!);
      await settle();
      expect({
        attempt,
        keypad: view.queryByText('5') !== null,
        initializing: view.queryByText('Initializing') !== null,
      }).toEqual({ attempt, keypad: true, initializing: false });

      await fireEvent.press(view.getAllByText('Cancel').at(-1)!);
      await settle();
      expect(view.queryByText('5')).toBeNull();
    }
  }
);
