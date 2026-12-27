// A bare Receive (no asset named) is titled with the active network's native
// token, and the balance on it is in that token: never a fixed "VOI". The
// address never waits for the balance.
import React from 'react';
import { render } from '@testing-library/react-native';
import ReceiveScreen from '../ReceiveScreen';

let mockNetwork = 'algorand-mainnet';
let mockRouteParams: { assetName?: string } | undefined;
const mockLoadedView = {
  balance: { address: 'ADDR', amount: 2_500_000n, minBalance: 0, assets: [] },
  isLoading: false,
};
let mockBalanceView: Record<string, unknown>;
const mockLoadBalance = jest.fn();

jest.mock('@/services/wallet/falconRecordCheck', () => ({
  verifyFalconRecord: jest.fn(),
}));
jest.mock('@/services/network/offline', () => ({
  shouldSkipForOffline: () => false,
}));
jest.mock('@/store/remoteSignerStore', () => ({
  useAppMode: () => 'wallet',
}));
jest.mock('@/store/walletStore', () => ({
  useWalletStore: {
    getState: () => ({ loadAccountBalance: mockLoadBalance }),
  },
  useActiveAccount: () => ({ id: 'a', address: 'ADDR', type: 'standard' }),
  useActiveAccountBalance: () => mockBalanceView,
}));
jest.mock('@/store/networkStore', () => ({
  useCurrentNetwork: () => mockNetwork,
  useCurrentNetworkConfig: () =>
    require('@/services/network/config').getNetworkConfig(mockNetwork),
}));
jest.mock('react-native-qrcode-svg', () => () => null);
jest.mock('@react-navigation/native', () => ({
  useIsFocused: () => true,
  useRoute: () => ({ params: mockRouteParams }),
  useNavigation: () => ({ goBack: jest.fn(), navigate: jest.fn() }),
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/components/common/UniversalHeader', () => {
  const { Text } = require('react-native');
  return function Header({ title }: { title: string }) {
    return <Text>{title}</Text>;
  };
});
jest.mock('@/components/account/AccountListModal', () => () => null);
jest.mock('@/components/account/AddAccountModal', () => () => null);
jest.mock('@/components/common/NFTBackground', () => ({
  NFTBackground: ({ children }: { children: React.ReactNode }) => children,
}));

beforeEach(() => {
  mockNetwork = 'algorand-mainnet';
  mockRouteParams = undefined;
  mockBalanceView = mockLoadedView;
});

it('checks the active balance on focus and forces a refresh after 30 seconds', async () => {
  jest.useFakeTimers();
  try {
    const view = await render(<ReceiveScreen />);
    expect(mockLoadBalance.mock.calls).toEqual([['a']]);
    jest.advanceTimersByTime(30_000);
    expect(mockLoadBalance.mock.calls).toEqual([['a'], ['a', true]]);
    await view.unmount();
  } finally {
    jest.useRealTimers();
  }
});

it('on Algorand, a bare Receive is titled and counted in ALGO', async () => {
  const view = await render(<ReceiveScreen />);
  expect(view.getByText('Receive ALGO')).toBeTruthy();
  expect(view.queryByText('Receive VOI')).toBeNull();
  expect(view.getByText('2.500000 ALGO')).toBeTruthy();
  expect(view.queryByText(/VOI/)).toBeNull();
});

it('on Voi, it is titled Receive VOI', async () => {
  mockNetwork = 'voi-mainnet';
  const view = await render(<ReceiveScreen />);
  expect(view.getByText('Receive VOI')).toBeTruthy();
  expect(view.getByText('2.500000 VOI')).toBeTruthy();
});

it('a named asset keeps its own title', async () => {
  mockRouteParams = { assetName: 'USDC' };
  const view = await render(<ReceiveScreen />);
  expect(view.getByText('Receive USDC')).toBeTruthy();
});

it('shows the address while the balance loads, with the balance card waiting', async () => {
  mockBalanceView = { balance: undefined, isLoading: true, error: null };
  const view = await render(<ReceiveScreen />);
  expect(view.getByText('ADDR')).toBeTruthy();
  expect(view.getByText('Copy Address')).toBeTruthy();
  expect(view.getByText('Loading balance...')).toBeTruthy();
  expect(view.queryByText('Loading wallet...')).toBeNull();
  expect(view.queryByText('Current Balance')).toBeNull();
});

it('shows the address and no balance when the balance failed to load', async () => {
  mockBalanceView = { balance: undefined, isLoading: false, error: 'offline' };
  const view = await render(<ReceiveScreen />);
  expect(view.getByText('ADDR')).toBeTruthy();
  expect(view.queryByText('Loading balance...')).toBeNull();
  expect(view.queryByText('Current Balance')).toBeNull();
});

it('keeps the known balance while it is refreshed', async () => {
  mockBalanceView = { ...mockLoadedView, isBackgroundRefreshing: true };
  const view = await render(<ReceiveScreen />);
  expect(view.getByText('2.500000 ALGO')).toBeTruthy();
  expect(view.queryByText('Loading balance...')).toBeNull();
});
