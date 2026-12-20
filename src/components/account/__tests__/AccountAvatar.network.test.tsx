import React from 'react';
import { render } from '@testing-library/react-native';
import { NetworkId } from '@/types/network';
import AccountAvatar from '../AccountAvatar';

let mockNetwork: NetworkId = NetworkId.ALGORAND_MAINNET;
const mockNfd = { getAvatarUrl: jest.fn() };
const mockEnvoi = { getAvatarUrl: jest.fn() };
jest.mock('@/store/networkStore', () => ({
  useCurrentNetwork: () => mockNetwork,
}));
jest.mock('@/services/names', () => ({
  getActiveNameProvider: () =>
    mockNetwork === require('@/types/network').NetworkId.ALGORAND_MAINNET
      ? mockNfd
      : mockEnvoi,
}));
jest.mock('@/store/walletStore', () => ({
  useWalletStore: { getState: () => ({}) },
  useRekeyState: () => ({ status: 'loading' }),
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('expo-image', () => {
  const { View } = require('react-native');
  return {
    Image: ({ source }: { source: { uri: string } }) => (
      <View testID={source.uri} />
    ),
  };
});

it('shows the active network’s avatar for the same address', async () => {
  const algo = 'https://example.org/algo';
  const voi = 'https://example.org/voi';
  mockNfd.getAvatarUrl.mockResolvedValue(algo);
  mockEnvoi.getAvatarUrl.mockResolvedValue(voi);
  const view = await render(<AccountAvatar address="SOURCE" />);
  expect(view.getByTestId(algo)).toBeTruthy();

  mockNetwork = NetworkId.VOI_MAINNET;
  await view.rerender(<AccountAvatar address="SOURCE" />);
  expect(view.getByTestId(voi)).toBeTruthy();
  expect(view.queryByTestId(algo)).toBeNull();
});
