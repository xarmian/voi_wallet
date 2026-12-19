import React from 'react';
import { render } from '@testing-library/react-native';
import { makeAddress } from '@/__tests__/fixtures/algorand';
import TransactionConfirmationScreen from '../TransactionConfirmationScreen';

const VOI = 'voi-mainnet';
const ALGO = 'algorand-mainnet';
const mockParams = {
  networkId: VOI,
  recipient: makeAddress(2),
  amount: '1',
  assetSymbol: 'VOI',
  estimatedFee: 1000,
  fromAccount: { address: makeAddress(1) },
  requestNetworkId: undefined as string | undefined,
  assetId: undefined as number | undefined,
  requestAssetId: undefined as number | undefined,
};

jest.mock('@react-navigation/native', () => ({
  useRoute: () => ({ params: mockParams }),
  useNavigation: () => ({}),
}));
jest.mock('@/store/networkStore', () => ({
  useCurrentNetwork: () => 'voi-mainnet',
}));
jest.mock('@/store/experimentalStore', () => ({
  useIsMessagingEnabled: () => false,
}));
jest.mock('@/screens/social/useMessagingSession', () => ({
  useMessagingSession: () => null,
}));
jest.mock('@/store/groupsStore', () => ({ useGroupThread: () => null }));
jest.mock('@/services/envoi', () => ({ getEnvoi: () => null }));
jest.mock('@/services/network', () => ({}));
jest.mock('@/services/transactions/arc200', () => ({}));
jest.mock('@/hooks/useArc200Confirmation', () => ({
  useArc200Confirmation: () => ({}),
}));
jest.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ authState: { biometricEnabled: false } }),
}));
jest.mock('@/services/auth/transactionAuthController', () => ({
  useTransactionAuthController: () => ({ cleanup: jest.fn() }),
}));
jest.mock('@/components/UnifiedTransactionAuthModal', () => () => null);
jest.mock('@/components/ledger/TransactionVerification', () => () => null);
jest.mock('@/components/envoi/EnvoiProfileCard', () => () => null);
jest.mock('@/components/common/UniversalHeader', () => () => null);
jest.mock('@/components/common/ErrorStateView', () => ({
  ErrorStateView: () => null,
}));
jest.mock('@/components/network/NetworkBadge', () => () => null);
jest.mock('@/components/common/GlassSurface', () => ({
  GlassSurface: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/components/common/NFTBackground', () => ({
  NFTBackground: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

beforeEach(() => {
  mockParams.networkId = VOI;
  mockParams.requestNetworkId = ALGO;
  mockParams.assetId = undefined;
  mockParams.requestAssetId = undefined;
});

const notice =
  'This request was made for Algorand. It will be sent on Voi Network.';

it('shows one notice and keeps confirmation available for a native payment', async () => {
  const view = await render(<TransactionConfirmationScreen />);
  expect(view.getByText(notice)).toBeTruthy();
  expect(view.queryByText(/Asset ID /)).toBeNull();
  expect(view.getByText('Confirm & Send')).toBeEnabled();
});

it('includes the asset ID on the send network', async () => {
  mockParams.assetId = 31566704;
  mockParams.requestAssetId = 31566704;
  const view = await render(<TransactionConfirmationScreen />);
  expect(
    view.getByText(
      notice +
        ' Asset ID 31566704 on Voi Network may be a different asset, or may not exist.'
    )
  ).toBeTruthy();
});

it.each([
  { assetId: 7, requestAssetId: 31566704 },
  { assetId: 7, requestAssetId: undefined },
])(
  'leaves out the asset caveat for an asset the person picked (%j)',
  async (ids) => {
    Object.assign(mockParams, ids);
    const view = await render(<TransactionConfirmationScreen />);
    expect(view.getByText(notice)).toBeTruthy();
    expect(view.queryByText(/Asset ID /)).toBeNull();
  }
);

it('falls back to the original ID if the request network is no longer registered', async () => {
  mockParams.requestNetworkId = 'removed-network';
  const view = await render(<TransactionConfirmationScreen />);
  expect(
    view.getByText(
      'This request was made for removed-network. It will be sent on Voi Network.'
    )
  ).toBeTruthy();
});

it.each([undefined, ALGO])(
  'omits the notice for a payment on Algorand with request network %s',
  async (requestNetworkId) => {
    mockParams.networkId = ALGO;
    mockParams.requestNetworkId = requestNetworkId;
    const view = await render(<TransactionConfirmationScreen />);
    expect(view.queryByText(/This request was made for/)).toBeNull();
  }
);
