/**
 * Key registration and application call sign at the fee their screen shows.
 * The fee hook and the transaction builders are real; the network's per-byte
 * rate and the signing route are not.
 */

import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';
import { makeAddress } from '@/__tests__/fixtures/algorand';
import { holdApproval } from '@/__tests__/fixtures/holdApproval';
import { NETWORK_FEE_RAISED } from '@/services/transactions/reviewedFee';
import type { UnifiedTransactionRequest } from '@/services/transactions/unifiedSigner';
import KeyregConfirmScreen from '../KeyregConfirmScreen';
import AppCallConfirmScreen from '../AppCallConfirmScreen';

const mockAddress = makeAddress('reviewed-fee:falcon');
let mockParams: Record<string, unknown>;
let mockPerByte = 1n;
let mockNetworkDown = false;
let mockModal: {
  visible: boolean;
  request: UnifiedTransactionRequest | null;
  onComplete: (success: boolean, result?: unknown) => void;
};

jest.mock('@/services/network', () => ({
  NetworkService: {
    getInstance: () => ({
      getSuggestedParams: async () => {
        if (mockNetworkDown) throw new Error('no answer');
        return {
          flatFee: false,
          fee: mockPerByte,
          minFee: 1000n,
          firstValid: 100n,
          lastValid: 1100n,
          genesisID: 'voi',
          genesisHash: new Uint8Array(32).fill(1),
        };
      },
    }),
  },
}));
jest.mock('@/services/secure/keyManager', () => ({
  SecureKeyManager: {
    resolveSigningRoute: async (address: string) => ({
      kind: 'falcon',
      signingAccountId: 'acct',
      signingAddress: address,
    }),
  },
}));
const mockWalletState = {
  wallet: { accounts: [{ id: 'acct', address: mockAddress }] },
};
jest.mock('@/store/walletStore', () => ({
  useWalletStore: (selector: (state: unknown) => unknown) =>
    selector(mockWalletState),
  useActiveAccount: () => mockWalletState.wallet.accounts[0],
}));
jest.mock('@/components/UnifiedTransactionAuthModal', () => ({
  __esModule: true,
  default: (props: typeof mockModal) => {
    mockModal = props;
    return null;
  },
}));
jest.mock('@/store/networkStore', () => ({
  useCurrentNetwork: () => 'voi-mainnet',
}));
jest.mock('@/services/network/ensureActiveNetwork', () => ({
  ensureActiveNetwork: jest.fn(async () => {}),
}));
jest.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ authState: { biometricEnabled: false } }),
}));
const mockController = { cleanup: jest.fn() };
jest.mock('@/services/auth/transactionAuthController', () => ({
  useTransactionAuthController: () => mockController,
}));
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ goBack: jest.fn(), canGoBack: () => true }),
  useRoute: () => ({ params: mockParams }),
}));
jest.mock('@/services/envoi', () => ({}));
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

beforeEach(() => {
  mockPerByte = 1n;
  mockNetworkDown = false;
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});
afterEach(() => {
  jest.restoreAllMocks();
});

const settle = () =>
  act(async () => {
    await new Promise((resolve) => setImmediate(resolve));
  });
const reviewedFee = () =>
  (mockModal.request?.keyregParams ?? mockModal.request?.applParams)
    ?.reviewedFee;

it.each([
  {
    name: 'key registration',
    Screen: KeyregConfirmScreen,
    params: { address: mockAddress, isOnline: false, fee: 1000 },
    confirm: 'Go Offline',
    fee: 5393,
    raised: 8786,
  },
  {
    name: 'app call',
    Screen: AppCallConfirmScreen,
    params: { senderAddress: mockAddress, appId: 123, fee: 1000 },
    confirm: 'Execute',
    fee: 5397,
    raised: 8794,
  },
])(
  '$name: signs at the fee shown, and shows the new one when the network fee went up',
  async ({ Screen, params, confirm, fee, raised }) => {
    const shown = (value: number) => `${(value / 1_000_000).toFixed(6)} VOI`;
    mockParams = params;
    const view = await render(<Screen />);
    await settle();
    expect(view.getByText(shown(fee))).toBeTruthy();
    await holdApproval(view.getAllByText(confirm).at(-1)!);
    expect(mockModal.visible).toBe(true);
    expect(reviewedFee()).toBe(fee);

    mockPerByte = 2n;
    await act(async () => {
      mockModal.onComplete(false, {
        error: new Error(`Transaction failed: ${NETWORK_FEE_RAISED}`),
      });
    });
    await settle();
    expect(Alert.alert).toHaveBeenCalledTimes(1);
    expect(Alert.alert).toHaveBeenCalledWith(
      'Network Fee Went Up',
      `${NETWORK_FEE_RAISED} Check the new fee, then approve again.`
    );
    expect(mockModal.visible).toBe(false);
    expect(view.getByText(shown(raised))).toBeTruthy();
    await holdApproval(view.getAllByText(confirm).at(-1)!);
    expect(mockModal.visible).toBe(true);
    expect(reviewedFee()).toBe(raised);
  }
);

it('offers no approval while the fee cannot be read, until Retry reads it', async () => {
  mockNetworkDown = true;
  mockParams = { senderAddress: mockAddress, appId: 123 };
  const view = await render(<AppCallConfirmScreen />);
  await settle();
  expect(view.getByText('—')).toBeTruthy();
  await holdApproval(view.getByText('Execute'));
  expect(mockModal.visible).toBe(false);
  expect(mockModal.request).toBeNull();

  mockNetworkDown = false;
  await fireEvent.press(view.getByText('Retry'));
  await settle();
  expect(view.queryByText('Retry')).toBeNull();
  await holdApproval(view.getByText('Execute'));
  expect(mockModal.visible).toBe(true);
  expect(reviewedFee()).toBeGreaterThan(3000);
});
