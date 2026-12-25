/** What the wallpaper picker says when NFTs don't load. */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';

let mockAccount = { id: 'a', address: 'ADDR_A' };
jest.mock('@/store/walletStore', () => ({
  useActiveAccount: () => mockAccount,
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({
    theme: require('@/constants/themes').lightTheme,
    setNFTTheme: jest.fn(),
  }),
}));
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ goBack: jest.fn() }),
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('@/components/common/NFTBackground', () => ({
  NFTBackground: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/components/common/UniversalHeader', () => () => null);
jest.mock('@/components/nft/CollectionBrowser', () => {
  const { Text } = require('react-native');
  return function Browser({
    onCollectionPress,
  }: {
    onCollectionPress: (c: object) => void;
  }) {
    return (
      <Text
        onPress={() =>
          onCollectionPress({ contractId: 1, name: 'Coll', totalSupply: 9 })
        }
      >
        open
      </Text>
    );
  };
});
const mockFetchUserNFTs = jest.fn();
const mockFetchTokens = jest.fn();
jest.mock('@/services/nft', () => ({
  NFTService: {
    fetchUserNFTs: (...args: unknown[]) => mockFetchUserNFTs(...args),
    fetchTokensByCollection: (...args: unknown[]) => mockFetchTokens(...args),
    createOwnershipMap: () => new Set(),
    isTokenOwned: () => false,
    hasValidImage: () => true,
    getDisplayName: (nft: { tokenId: string }) => `NFT ${nft.tokenId}`,
  },
}));

import NFTThemeSettingsScreen from '../NFTThemeSettingsScreen';

const LOAD_ERROR = "Couldn't load your NFTs.";
const ITEMS_ERROR = "Couldn't load this collection's NFTs.";
const NONE = 'No NFTs with images found';
const tokens = (...ids: string[]) => ({
  tokens: ids.map((tokenId) => ({
    contractId: 1,
    tokenId,
    imageUrl: 'https://example.org/x.png',
  })),
});

beforeEach(() => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  mockAccount = { id: 'a', address: 'ADDR_A' };
  mockFetchUserNFTs.mockReset().mockResolvedValue(tokens());
  mockFetchTokens.mockReset().mockResolvedValue(tokens());
});
afterEach(() => jest.restoreAllMocks());

type View = Awaited<ReturnType<typeof render>>;
const open = async () => {
  const view = await render(<NFTThemeSettingsScreen />);
  await act(async () => {});
  return view;
};
const retry = async (view: View) => {
  await fireEvent.press(view.getByRole('button', { name: 'Retry' }));
  await act(async () => {});
};

it('a failed load is not "none", and Retry loads the NFTs', async () => {
  mockFetchUserNFTs.mockRejectedValueOnce(new Error('broke'));
  const view = await open();
  expect(view.getByText(LOAD_ERROR)).toBeTruthy();
  expect(view.queryByText(NONE)).toBeNull();
  expect(Alert.alert).not.toHaveBeenCalled();
  mockFetchUserNFTs.mockResolvedValueOnce(tokens('a'));
  await retry(view);
  expect(view.getByText('NFT a')).toBeTruthy();
  expect(view.queryByText(LOAD_ERROR)).toBeNull();
});

it('a load that finds none still says so', async () => {
  const view = await open();
  expect(view.getByText(NONE)).toBeTruthy();
});

it("a failed load never shows the previous account's NFTs", async () => {
  mockFetchUserNFTs.mockResolvedValueOnce(tokens('a'));
  const view = await open();
  expect(view.getByText('NFT a')).toBeTruthy();
  mockFetchUserNFTs.mockRejectedValueOnce(new Error('broke'));
  mockAccount = { id: 'b', address: 'ADDR_B' };
  await view.rerender(<NFTThemeSettingsScreen />);
  await act(async () => {});
  expect(view.queryByText('NFT a')).toBeNull();
  expect(view.getByText(LOAD_ERROR)).toBeTruthy();
});

describe("a collection's items", () => {
  const openCollection = async () => {
    const view = await open();
    await fireEvent.press(view.getByText('Browse Collections'));
    await fireEvent.press(view.getByText('open'));
    await act(async () => {});
    return view;
  };

  it('a failed load says so, and Retry loads them', async () => {
    mockFetchTokens.mockRejectedValueOnce(new Error('broke'));
    const view = await openCollection();
    expect(view.getByText(ITEMS_ERROR)).toBeTruthy();
    expect(Alert.alert).not.toHaveBeenCalled();
    mockFetchTokens.mockResolvedValueOnce(tokens('x'));
    await retry(view);
    expect(view.getByText('NFT x')).toBeTruthy();
  });

  it('load even when the ownership check fails', async () => {
    mockFetchUserNFTs.mockRejectedValue(new Error('broke'));
    mockFetchTokens.mockResolvedValueOnce(tokens('x'));
    const view = await openCollection();
    expect(view.getByText('NFT x')).toBeTruthy();
    expect(Alert.alert).not.toHaveBeenCalled();
  });
});
