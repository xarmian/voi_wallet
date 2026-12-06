// A bare Receive (no asset named) is titled with the active network's native
// token, and the balance on it is in that token: never a fixed "VOI".
import React from 'react';
import { render } from '@testing-library/react-native';
import ReceiveScreen from '../ReceiveScreen';

let mockNetwork = 'algorand-mainnet';
let mockRouteParams: { assetName?: string } | undefined;

jest.mock('@/services/wallet/falconRecordCheck', () => ({
  verifyFalconRecord: jest.fn(),
}));
jest.mock('@/store/walletStore', () => ({
  useActiveAccount: () => ({ id: 'a', address: 'ADDR', type: 'standard' }),
  useActiveAccountBalance: () => ({
    balance: { address: 'ADDR', amount: 2_500_000n, minBalance: 0, assets: [] },
    isLoading: false,
  }),
}));
jest.mock('@/store/networkStore', () => ({
  useCurrentNetwork: () => mockNetwork,
  useCurrentNetworkConfig: () =>
    require('@/services/network/config').getNetworkConfig(mockNetwork),
}));
jest.mock('react-native-qrcode-svg', () => () => null);
jest.mock('@react-navigation/native', () => ({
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
