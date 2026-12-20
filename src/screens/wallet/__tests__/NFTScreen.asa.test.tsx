import React from 'react';
import { render } from '@testing-library/react-native';
import NFTScreen from '../NFTScreen';
jest.mock('@/store/networkStore', () => ({
  useCurrentNetwork: () => 'algorand-mainnet',
}));
jest.mock('@/store/walletStore', () => ({
  useActiveAccount: () => ({ address: 'owner' }),
}));
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ dispatch: jest.fn(), navigate: jest.fn() }),
  CommonActions: { navigate: jest.fn() },
}));

jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({
    theme: require('@/constants/themes').lightTheme,
    setNFTTheme: jest.fn(),
  }),
}));

jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }), {
  virtual: true,
});

jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
}));

jest.mock('@/components/common/UniversalHeader', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@/components/account/AccountListModal', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@/components/account/AddAccountModal', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@/components/common/NFTBackground', () => ({
  NFTBackground: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/components/common/GlassCard', () => ({
  GlassCard: ({ children }: { children: React.ReactNode }) => children,
}));

jest.mock('@/components/nft/CollectionBrowser', () => () => null);
const mockLoad = jest.fn();
jest.mock('@/services/nft', () => ({
  NFTService: {
    fetchUserNFTs: () => mockLoad(),
    hasValidImage: () => false,
    getDisplayName: () => 'Ocean',
  },
}));
beforeEach(() => mockLoad.mockResolvedValue({ tokens: [] }));
it('hides the Collections tab on an ASA network', async () => {
  const view = await render(<NFTScreen />);
  expect(view.queryByText('Collections')).toBeNull();
});
it('credits Pera when a token came from Pera', async () => {
  mockLoad.mockResolvedValue({
    tokens: [{ contractId: 1, tokenId: '1', asa: { source: 'pera' } }],
  });
  const view = await render(<NFTScreen />);
  expect(view.getByText('Data provided by Pera')).toBeTruthy();
});
it('shows the generic empty copy', async () => {
  const view = await render(<NFTScreen />);
  expect(view.getByText('NFTs you hold will appear here.')).toBeTruthy();
  expect(view.queryByTestId('pera-attribution')).toBeNull();
});
