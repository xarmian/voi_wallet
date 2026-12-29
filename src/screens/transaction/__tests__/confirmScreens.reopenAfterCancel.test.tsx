/**
 * Cancelling the auth modal and confirming again must ask for the PIN again.
 * The screen, the modal and the auth controller are all real here: the modal
 * stays mounted while it is hidden, so it has to keep hearing the controller.
 */

import React from 'react';
import { act, fireEvent, render } from '@testing-library/react-native';
import { formatAddress } from '@/utils/address';
import { makeAddress } from '@/__tests__/fixtures/algorand';
import { holdApproval } from '@/__tests__/fixtures/holdApproval';
import * as AuthModal from '@/components/UnifiedTransactionAuthModal';

const mockAddress = makeAddress(1);
let mockBiometricEnabled = false;
jest.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ authState: { biometricEnabled: mockBiometricEnabled } }),
}));
let mockParams: Record<string, unknown>;

jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ goBack: jest.fn(), canGoBack: () => true }),
  useRoute: () => ({ params: mockParams }),
}));
const mockWalletState = {
  wallet: {
    accounts: [{ id: 'acct', address: mockAddress, type: 'standard' }],
  },
};
jest.mock('@/store/walletStore', () => ({
  useWalletStore: (selector: (state: unknown) => unknown) =>
    selector(mockWalletState),
  useActiveAccount: () => ({
    id: 'acct',
    address: mockAddress,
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
jest.mock('@/hooks/useRequestFee', () => ({
  useRequestFee: () => ({ fee: 1000, error: undefined, reload: () => {} }),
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
    getCredentialSource: jest.fn(async () => 'pin'),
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
      signingAddress: mockAddress,
      signingAccountId: 'acct',
    })),
    getLedgerSigningInfo: jest.fn(async () => null),
  },
}));
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: {
    getAllAccounts: jest.fn(async () => [
      { id: 'acct', address: mockAddress, type: 'standard' },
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

jest.mock('@/services/envoi', () => ({}));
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
  mockBiometricEnabled = false;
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
  {
    Screen: KeyregConfirmScreen,
    params: { address: mockAddress, isOnline: true },
    confirm: 'Go Online',
  },
  {
    Screen: KeyregConfirmScreen,
    params: { address: mockAddress, isOnline: false },
    confirm: 'Go Offline',
  },
  {
    Screen: AppCallConfirmScreen,
    params: { senderAddress: mockAddress, appId: 123 },
    confirm: 'Execute',
  },
])(
  'keeps authentication closed on a short press of $confirm',
  async ({ Screen, params, confirm }) => {
    mockBiometricEnabled = true;
    mockParams = params;
    const modal = jest.spyOn(AuthModal, 'default');
    const view = await render(<Screen />);
    await fireEvent.press(view.getAllByText(confirm).at(-1)!);
    await settle();
    expect(modal.mock.calls.at(-1)![0].visible).toBe(false);
    expect(modal.mock.calls.at(-1)![0].request).toBeNull();
  }
);

it.each([
  [
    'key registration',
    KeyregConfirmScreen,
    { address: mockAddress, isOnline: false },
    'Go Offline',
  ],
  [
    'app call',
    AppCallConfirmScreen,
    { senderAddress: mockAddress, appId: 123 },
    'Execute',
  ],
])(
  '%s: asks for the PIN again when confirmed after a cancel',
  async (_name, Screen, params, confirm) => {
    mockParams = params;
    const view = await render(<Screen />);

    for (let attempt = 1; attempt <= 3; attempt += 1) {
      await holdApproval(view.getAllByText(confirm).at(-1)!);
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

it.each([
  { enabled: true, isOnline: true, confirm: 'Go Online' },
  { enabled: false, isOnline: false, confirm: 'Go Offline' },
])(
  'opens key registration authentication after $confirm with biometrics enabled = $enabled',
  async ({ enabled, isOnline, confirm }) => {
    mockBiometricEnabled = enabled;
    const modal = jest.spyOn(AuthModal, 'default');
    mockParams = { address: mockAddress, isOnline };
    const view = await render(<KeyregConfirmScreen />);
    expect(modal.mock.calls.at(-1)![0].visible).toBe(false);
    await holdApproval(view.getAllByText(confirm).at(-1)!);
    await settle();
    expect(modal.mock.calls.at(-1)![0]).toMatchObject({
      visible: true,
      biometricOnOpen: enabled,
      message: `Authenticate to ${confirm.toLowerCase()} with ${formatAddress(mockAddress)}`,
    });
  }
);

it.each([
  {
    enabled: true,
    method: 'claim(uint64,uint64)byte[]',
    args: ['20000', '474567'],
  },
  { enabled: false, method: undefined, args: undefined },
])(
  'opens app call authentication after confirmation with biometrics enabled = $enabled',
  async ({ enabled, method, args }) => {
    mockBiometricEnabled = enabled;
    const modal = jest.spyOn(AuthModal, 'default');
    mockParams = { senderAddress: mockAddress, appId: 123, method, args };
    const view = await render(<AppCallConfirmScreen />);
    expect(modal.mock.calls.at(-1)![0].visible).toBe(false);
    if (method) expect(view.getByText('claim')).toBeTruthy();
    await holdApproval(view.getByText('Execute'));
    await settle();
    expect(modal.mock.calls.at(-1)![0]).toMatchObject({
      visible: true,
      biometricOnOpen: enabled,
      message: 'Authenticate to call app 123',
    });
  }
);

it.each([
  // The first app argument is the method's ARC-4 selector.
  { method: 'claim()void', args: undefined, signed: ['f1577726'] },
  {
    method: 'claim(uint64,uint64)byte[]',
    args: ['20000', '474567'],
    signed: ['25df0bb3', '0000000000004e20', '0000000000073dc7'],
  },
])('signs the method an app call shows: $method', async (row) => {
  const { method, args, signed } = row;
  const modal = jest.spyOn(AuthModal, 'default');
  mockParams = { senderAddress: mockAddress, appId: 123, method, args };
  const view = await render(<AppCallConfirmScreen />);
  expect(view.getByText('claim')).toBeTruthy();
  for (const arg of args ?? []) expect(view.getByText(arg)).toBeTruthy();
  await holdApproval(view.getByText('Execute'));
  await settle();
  const { applParams } = modal.mock.calls.at(-1)![0].request!;
  expect(
    applParams!.appArgs?.map((arg) => Buffer.from(arg).toString('hex'))
  ).toEqual(signed);
});

it('offers no Execute for a method it cannot read', async () => {
  mockParams = {
    senderAddress: mockAddress,
    appId: 123,
    method: 'claim(string)void',
    args: ['x'],
  };
  const view = await render(<AppCallConfirmScreen />);
  expect(
    view.getByText(
      "This link asks for a contract call that Voi Wallet can't read safely, so it wasn't opened."
    )
  ).toBeTruthy();
  expect(view.queryByText('Execute')).toBeNull();
  expect(view.getByText('Cancel')).toBeTruthy();
});
