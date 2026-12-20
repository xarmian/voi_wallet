import React from 'react';
import { render } from '@testing-library/react-native';
import { NetworkId } from '@/types/network';
import type { AccountMetadata } from '@/types/wallet';
import AccountAvatar from '../AccountAvatar';

let mockNetwork: NetworkId = NetworkId.ALGORAND_MAINNET;
const mockNfd = { getAvatarUrl: jest.fn() };
const mockEnvoi = { getAvatarUrl: jest.fn() };
const mockGetState = jest.fn();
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
  useWalletStore: { getState: () => mockGetState() },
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

const algo = 'https://example.org/algo';
const voi = 'https://example.org/voi';

beforeEach(() => {
  mockNetwork = NetworkId.ALGORAND_MAINNET;
  mockGetState.mockReturnValue({});
  mockNfd.getAvatarUrl.mockResolvedValue(null);
  mockEnvoi.getAvatarUrl.mockResolvedValue(null);
});

it('shows the active network’s avatar for the same address', async () => {
  mockNfd.getAvatarUrl.mockResolvedValue(algo);
  mockEnvoi.getAvatarUrl.mockResolvedValue(voi);
  const view = await render(<AccountAvatar address="SOURCE" />);
  expect(view.getByTestId(algo)).toBeTruthy();

  mockNetwork = NetworkId.VOI_MAINNET;
  await view.rerender(<AccountAvatar address="SOURCE" />);
  expect(view.getByTestId(voi)).toBeTruthy();
  expect(view.queryByTestId(algo)).toBeNull();
});

it.each(['prop', 'store'])(
  'shows the persisted avatar from the %s only on Voi',
  async (source) => {
    const address = `ACCOUNT-${source}`;
    const account = { id: 'x', address, avatarUrl: voi } as AccountMetadata;
    if (source === 'store') {
      mockGetState.mockReturnValue({
        wallet: { accounts: [account] },
        accountStates: { x: { envoiName: null } },
      });
    }
    const avatar = () => (
      <AccountAvatar
        address={address}
        account={source === 'prop' ? account : undefined}
      />
    );
    const view = await render(avatar());
    expect(view.queryByTestId(voi)).toBeNull();
    expect(mockNfd.getAvatarUrl).toHaveBeenCalledWith(address, false);

    mockNetwork = NetworkId.VOI_MAINNET;
    await view.rerender(avatar());
    expect(view.getByTestId(voi)).toBeTruthy();
    expect(mockEnvoi.getAvatarUrl).not.toHaveBeenCalled();
  }
);

it('shows the NFD avatar from the store over the persisted Envoi avatar', async () => {
  const address = 'NFD-STORE';
  const account = { id: 'x', address, avatarUrl: voi } as AccountMetadata;
  mockGetState.mockReturnValue({
    wallet: { accounts: [account] },
    accountStates: {
      x: { envoiName: { address, name: 'alice.algo', avatar: algo } },
    },
  });
  const view = await render(
    <AccountAvatar address={address} account={account} />
  );
  expect(view.getByTestId(algo)).toBeTruthy();
  expect(view.queryByTestId(voi)).toBeNull();
  expect(mockNfd.getAvatarUrl).not.toHaveBeenCalled();
});

it('hides the cached Voi avatar while the NFD lookup is pending', async () => {
  mockNetwork = NetworkId.VOI_MAINNET;
  mockEnvoi.getAvatarUrl.mockResolvedValue(voi);
  const view = await render(<AccountAvatar address="CACHED" />);
  expect(view.getByTestId(voi)).toBeTruthy();

  mockNetwork = NetworkId.ALGORAND_MAINNET;
  mockNfd.getAvatarUrl.mockReturnValue(new Promise(() => {}));
  await view.rerender(<AccountAvatar address="CACHED" />);
  expect(view.queryByTestId(voi)).toBeNull();
  expect(mockNfd.getAvatarUrl).toHaveBeenCalledWith('CACHED', false);
});
