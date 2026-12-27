import React from 'react';
import { Alert } from 'react-native';
import { activateApproval } from './helpers/activateApproval';
import { lightTheme } from '@/constants/themes';
import { act, render } from '@testing-library/react-native';
import { makeAddress } from '@/__tests__/fixtures/algorand';
import TransactionConfirmationScreen from '../TransactionConfirmationScreen';

const VOI = 'voi-mainnet';
const ALGO = 'algorand-mainnet';

const mockReplace = jest.fn();
const mockDispatch = jest.fn();
const mockGoBack = jest.fn();
const mockAuth = jest.fn();
const mockReview = jest.fn();
const params = {
  networkId: ALGO,
  recipient: makeAddress(2),
  amount: '1',
  assetDecimals: 0,
  assetId: 2001,
  assetType: 'asa',
  assetSymbol: 'Ocean',
  estimatedFee: 1000,
  fromAccount: { address: makeAddress(1) },
  nftToken: { metadata: { name: 'Ocean' }, asa: { assetId: 2001 } },
};
let mockParams: Record<string, unknown> = params;
jest.mock('@react-navigation/native', () => ({
  useRoute: () => ({ params: mockParams }),
  useNavigation: () => ({
    replace: mockReplace,
    goBack: mockGoBack,
    dispatch: mockDispatch,
  }),
  CommonActions: { reset: (state: unknown) => ({ type: 'RESET', state }) },
}));
jest.mock('@/store/networkStore', () => ({
  useCurrentNetwork: () => mockParams.networkId,
}));
jest.mock('@/store/experimentalStore', () => ({
  useIsMessagingEnabled: () => false,
}));
jest.mock('@/screens/social/useMessagingSession', () => ({
  useMessagingSession: () => null,
}));
jest.mock('@/store/groupsStore', () => ({ useGroupThread: () => null }));
const mockGetNameProvider = jest.fn();
jest.mock('@/services/names', () => ({
  getNameProvider: (id: string) => mockGetNameProvider(id),
}));
jest.mock('@/services/network', () => ({}));
jest.mock('@/services/transactions/arc200', () => ({}));
jest.mock('@/services/transactions/arc72', () => ({}));
let mockGroup: unknown;
jest.mock('@/hooks/useArc200Confirmation', () => ({
  useArc200Confirmation: () => ({ group: mockGroup }),
}));
jest.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ authState: { biometricEnabled: false } }),
}));
jest.mock('@/services/auth/transactionAuthController', () => ({
  useTransactionAuthController: () => ({ cleanup: jest.fn() }),
}));
jest.mock(
  '@/components/UnifiedTransactionAuthModal',
  () => (props: unknown) => {
    mockAuth(props);
    return null;
  }
);
jest.mock(
  '@/components/ledger/TransactionVerification',
  () => (props: unknown) => {
    mockReview(props);
    return null;
  }
);
jest.mock('@/components/account/AccountAvatar', () => () => null);
jest.mock('@/store/walletStore', () => ({
  useWalletStore: (selector: (state: unknown) => unknown) =>
    selector({ wallet: null }),
}));
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn() }));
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
const mockTheme = lightTheme;
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: mockTheme }),
}));
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

beforeEach(() => {
  mockParams = params;
  mockGroup = undefined;
  mockGetNameProvider.mockReturnValue(null);
});
afterEach(() => jest.restoreAllMocks());
async function confirm() {
  const view = await render(<TransactionConfirmationScreen />);
  await activateApproval(view.getByText('Confirm & Send'));
  return mockAuth.mock.calls.at(-1)[0];
}
it('signs an asa_transfer of one base unit for an ASA NFT', async () => {
  const { request } = await confirm();
  expect(request).toMatchObject({
    type: 'asa_transfer',
    transferParams: { networkId: ALGO, assetId: 2001, assetType: 'asa' },
  });
  expect(BigInt(request.transferParams.amount)).toBe(1n);
  expect(mockReview).toHaveBeenCalledWith(
    expect.objectContaining({ isNftTransfer: true, isVoiTransaction: false })
  );
});
it.each([
  { ...params, estimatedFee: 2000 },
  {
    ...params,
    assetType: 'voi',
    assetId: 0,
    assetSymbol: 'ALGO',
    assetDecimals: 6,
    nftToken: undefined,
    estimatedFee: 3000,
  },
])(
  'passes the reviewed $assetType fee to auth and returns to Send if it rises',
  async (send) => {
    mockParams = send;
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const auth = await confirm();
    expect(mockReview.mock.calls.at(-1)[0].fee).toBe(send.estimatedFee);
    expect(auth.request.transferParams.reviewedFee).toBe(send.estimatedFee);

    const message =
      'The network fee is higher than the one you reviewed. Nothing was sent.';
    await act(async () =>
      auth.onComplete(false, {
        error: new Error(`Transaction failed: ${message}`),
      })
    );
    expect(alert).toHaveBeenCalledWith(
      'Network Fee Went Up',
      `${message} Press Send Transaction again to see the new fee.`
    );
    expect(mockGoBack).toHaveBeenCalledTimes(1);
    expect(mockReplace).not.toHaveBeenCalled();
  }
);
it('returns to the NFT tab after an ASA NFT send', async () => {
  const auth = await confirm();
  await act(async () => auth.onComplete(true, { transactionId: 'txn' }));
  const reset = mockDispatch.mock.calls[0][0]({ routes: [] });
  expect(reset.state.routes[reset.state.index]).toMatchObject({
    name: 'TransactionResult',
    params: { homeRoute: 'NFTMain' },
  });
});
it('an ARC-72 send still signs an arc72_transfer', async () => {
  // Confirm is held until the group of an ARC-72 send is built.
  mockGroup = { transactions: [], txnBytes: [], needsMbrPayment: false };
  mockParams = {
    ...params,
    networkId: VOI,
    assetId: undefined,
    assetType: 'arc72',
    contractId: 7,
    tokenId: '9',
    nftToken: { metadata: { name: 'Ocean' } },
  };
  expect((await confirm()).request).toMatchObject({
    type: 'arc72_transfer',
    transferParams: {
      networkId: VOI,
      amount: 0,
      contractId: 7,
      tokenId: '9',
      preparedGroup: mockGroup,
    },
  });
});
