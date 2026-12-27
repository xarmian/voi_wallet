import React from 'react';
import { StyleSheet } from 'react-native';
import { lightTheme, darkTheme } from '@/constants/themes';
import { act, render } from '@testing-library/react-native';
import { makeAddress } from '@/__tests__/fixtures/algorand';
import TransactionConfirmationScreen from '../TransactionConfirmationScreen';

const VOI = 'voi-mainnet';
const ALGO = 'algorand-mainnet';
const mockParams = {
  networkId: VOI,
  recipient: makeAddress(2),
  recipientName: undefined as string | undefined,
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
let mockTheme = lightTheme;
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: mockTheme }),
}));
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

beforeEach(() => {
  mockTheme = lightTheme;
  mockGetNameProvider.mockReturnValue(null);
  mockParams.networkId = VOI;
  mockParams.recipientName = undefined;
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

it.each([
  [ALGO, 'alice.algo', darkTheme],
  [VOI, 'alice.voi', lightTheme],
] as const)(
  'shows the entire recipient address, copied only by its button, with a name on %s',
  async (networkId, name, theme) => {
    mockTheme = theme;
    mockParams.networkId = networkId;
    mockGetNameProvider.mockReturnValue({
      getName: async (address: string) => ({ name, address }),
    });
    const view = await render(<TransactionConfirmationScreen />);
    expect(await view.findByText(name)).toBeTruthy();
    // The name comes from the send's network, not the active one.
    expect(mockGetNameProvider).toHaveBeenCalledWith(networkId);
    expect(mockGetNameProvider).not.toHaveBeenCalledWith(
      networkId === ALGO ? VOI : ALGO
    );
    expect(mockParams.recipient).toHaveLength(58);
    const address = view.getByText(mockParams.recipient);
    expect(StyleSheet.flatten(address.props.style)).toMatchObject({
      fontFamily: 'monospace',
      color: theme.colors.textSecondary,
      flexShrink: 1,
    });
    expect(address.props.selectable).toBeFalsy();
    expect(address.props.numberOfLines).toBeUndefined();
    expect(view.getByText('Confirm & Send')).toBeEnabled();
  }
);

it('keeps the full address for a resolved name when reverse lookup finds no profile', async () => {
  mockParams.networkId = ALGO;
  mockParams.recipientName = 'alice.algo';
  const view = await render(<TransactionConfirmationScreen />);
  expect(view.getByText('alice.algo')).toBeTruthy();
  expect(view.getByText(mockParams.recipient)).toBeTruthy();
});

it('drops a name lookup whose network changed before it answered', async () => {
  let answerVoi: (value: unknown) => void = () => {};
  mockGetNameProvider.mockImplementation((id: string) => ({
    getName: (address: string) =>
      id === VOI
        ? new Promise((resolve) => {
            answerVoi = resolve;
          })
        : Promise.resolve({ name: 'alice.algo', address }),
  }));
  mockParams.networkId = VOI;
  const view = await render(<TransactionConfirmationScreen />);

  mockParams.networkId = ALGO;
  await act(async () => {
    view.rerender(<TransactionConfirmationScreen />);
  });
  expect(await view.findByText('alice.algo')).toBeTruthy();

  await act(async () => {
    answerVoi({ name: 'alice.voi', address: mockParams.recipient });
  });
  expect(view.queryByText('alice.voi')).toBeNull();
  expect(view.getByText('alice.algo')).toBeTruthy();
});
