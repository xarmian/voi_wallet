/** What a collection's screen says when its lists don't load. */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';

let mockAccount = { id: 'a', address: 'ADDR_A' };
jest.mock('@/store/networkStore', () => ({
  useCurrentNetwork: () => 'voi-mainnet',
}));
jest.mock('@/store/walletStore', () => ({
  useActiveAccount: () => mockAccount,
}));
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ navigate: jest.fn(), goBack: jest.fn() }),
  useRoute: () => ({
    params: {
      collection: {
        contractId: 1,
        name: 'Coll',
        totalSupply: 10,
        uniqueOwners: 3,
      },
    },
  }),
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({
    theme: require('@/constants/themes').lightTheme,
    setNFTTheme: jest.fn(),
  }),
}));
jest.mock('@/hooks/useHeaderFrost', () => ({
  useHeaderFrost: () => ({ scrollY: { value: 0 }, onScroll: jest.fn() }),
}));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('@/components/common/UniversalHeader', () => () => null);
jest.mock('@/components/common/NFTBackground', () => ({
  NFTBackground: ({ children }: { children: React.ReactNode }) => children,
}));
const mockFetchUserNFTs = jest.fn();
const mockFetchTokens = jest.fn();
jest.mock('@/services/nft', () => ({
  NFTService: {
    fetchUserNFTs: (...args: unknown[]) => mockFetchUserNFTs(...args),
    fetchTokensByCollection: (...args: unknown[]) => mockFetchTokens(...args),
    createOwnershipMap: () => new Set(),
    isTokenOwned: () => false,
    hasValidImage: () => false,
    getDisplayName: (nft: { tokenId: string }) => `NFT ${nft.tokenId}`,
  },
}));

import CollectionDetailScreen from '../CollectionDetailScreen';

const MINE_ERROR = "Couldn't load your NFTs.";
const ALL_ERROR = "Couldn't load this collection's NFTs.";
const NONE_OWNED = "You don't own any NFTs from this collection yet";
const NONE = 'This collection appears to be empty';
const tokens = (...ids: string[]) => ({
  tokens: ids.map((tokenId) => ({ contractId: 1, tokenId })),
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
  const view = await render(<CollectionDetailScreen />);
  await act(async () => {});
  return view;
};
const pull = (view: View) =>
  view.container.queryAll((node) => !!node.props.refreshControl)[0].props
    .refreshControl.props.onRefresh;
const retry = async (view: View) => {
  await fireEvent.press(view.getByRole('button', { name: 'Retry' }));
  await act(async () => {});
};

it('owned NFTs that did not load are not "none", and Retry loads them', async () => {
  mockFetchUserNFTs.mockRejectedValueOnce(new Error('broke'));
  const view = await open();
  expect(view.getByText(MINE_ERROR)).toBeTruthy();
  expect(view.queryByText(NONE_OWNED)).toBeNull();
  expect(view.getByText('My NFTs')).toBeTruthy();
  expect(view.queryByText('My NFTs (0)')).toBeNull();

  mockFetchUserNFTs.mockResolvedValueOnce(tokens('a'));
  await retry(view);
  expect(view.getByText('NFT a')).toBeTruthy();
  expect(view.getByText('My NFTs (1)')).toBeTruthy();
  expect(view.queryByText(MINE_ERROR)).toBeNull();
});

it('a load that finds none still says so', async () => {
  const view = await open();
  expect(view.getByText(NONE_OWNED)).toBeTruthy();
  expect(view.getByText('My NFTs (0)')).toBeTruthy();
  await fireEvent.press(view.getByText('All NFTs (10)'));
  expect(view.getByText(NONE)).toBeTruthy();
});

it('collection items that did not load are not an empty collection', async () => {
  mockFetchTokens.mockRejectedValueOnce(new Error('broke'));
  const view = await open();
  await fireEvent.press(view.getByText('All NFTs (10)'));
  expect(view.getByText(ALL_ERROR)).toBeTruthy();
  expect(view.queryByText(NONE)).toBeNull();
  expect(Alert.alert).not.toHaveBeenCalled();

  mockFetchTokens.mockResolvedValueOnce(tokens('x'));
  await retry(view);
  expect(view.getByText('NFT x')).toBeTruthy();
  expect(view.queryByText(ALL_ERROR)).toBeNull();
});

it('a failed refresh keeps both lists, each with its own notice', async () => {
  mockFetchUserNFTs.mockResolvedValueOnce(tokens('a'));
  mockFetchTokens.mockResolvedValueOnce(tokens('x'));
  const view = await open();
  mockFetchUserNFTs.mockRejectedValueOnce(new Error('broke'));
  mockFetchTokens.mockRejectedValueOnce(new Error('broke'));
  await act(async () => pull(view)());
  expect(view.getByText('NFT a')).toBeTruthy();
  expect(view.getByText(MINE_ERROR)).toBeTruthy();
  expect(view.getByText('My NFTs (1)')).toBeTruthy();
  await fireEvent.press(view.getByText('All NFTs (10)'));
  expect(view.getByText('NFT x')).toBeTruthy();
  expect(view.getByText(ALL_ERROR)).toBeTruthy();
});

it('the failure of one account is not shown for the next', async () => {
  mockFetchUserNFTs.mockRejectedValueOnce(new Error('broke'));
  const view = await open();
  mockAccount = { id: 'b', address: 'ADDR_B' };
  await view.rerender(<CollectionDetailScreen />);
  await act(async () => {});
  expect(view.queryByText(MINE_ERROR)).toBeNull();
  expect(view.getByText(NONE_OWNED)).toBeTruthy();
});
