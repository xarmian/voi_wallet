/**
 * The collection detail screen's "My NFTs" list and ownership belong to the
 * active account on the active network: switching either reloads them, and a
 * response for an account that is no longer active never overwrites the list.
 */

import React from 'react';
import { render, waitFor, act } from '@testing-library/react-native';

let mockNetwork = 'voi-mainnet';
jest.mock('@/store/networkStore', () => ({
  useCurrentNetwork: () => mockNetwork,
}));

let mockActiveAccount: { id: string; address: string } = {
  id: 'a',
  address: 'ADDR_A',
};
jest.mock('@/store/walletStore', () => ({
  useActiveAccount: () => mockActiveAccount,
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

jest.mock('@/components/common/UniversalHeader', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@/components/common/NFTBackground', () => ({
  NFTBackground: ({ children }: { children: React.ReactNode }) => children,
}));

type Token = { contractId: number; tokenId: string };
const tokensFor = (address: string): Token[] =>
  address === 'ADDR_A'
    ? [{ contractId: 1, tokenId: 'a1' }]
    : [
        { contractId: 1, tokenId: 'b1' },
        { contractId: 1, tokenId: 'b2' },
      ];

const mockFetchUserNFTs = jest.fn(
  async (address: string, _network: string) => ({
    tokens: tokensFor(address),
  })
);

jest.mock('@/services/nft', () => ({
  NFTService: {
    fetchUserNFTs: (address: string, networkId: string) =>
      mockFetchUserNFTs(address, networkId),
    createOwnershipMap: (tokens: Token[]) =>
      new Set(tokens.map((t) => `${t.contractId}:${t.tokenId}`)),
    fetchTokensByCollection: jest.fn(async () => ({
      tokens: [],
      nextToken: undefined,
    })),
    isTokenOwned: () => false,
    hasValidImage: () => false,
    getDisplayName: () => 'name',
  },
}));

import CollectionDetailScreen from '../CollectionDetailScreen';

describe('CollectionDetailScreen account and network scope', () => {
  beforeEach(() => {
    mockNetwork = 'voi-mainnet';
    mockActiveAccount = { id: 'a', address: 'ADDR_A' };
    mockFetchUserNFTs.mockClear();
  });

  it('reloads My NFTs for the new account when the account switches', async () => {
    const { getByText, rerender } = await render(<CollectionDetailScreen />);
    await waitFor(() => getByText('My NFTs (1)'));
    expect(mockFetchUserNFTs).toHaveBeenLastCalledWith('ADDR_A', 'voi-mainnet');

    mockActiveAccount = { id: 'b', address: 'ADDR_B' };
    await rerender(<CollectionDetailScreen />);

    await waitFor(() => getByText('My NFTs (2)'));
    expect(mockFetchUserNFTs).toHaveBeenLastCalledWith('ADDR_B', 'voi-mainnet');
  });

  it('ignores a late response for the previous account', async () => {
    let resolveA: (value: { tokens: Token[] }) => void = () => {};
    mockFetchUserNFTs.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveA = resolve;
        })
    );
    const { getByText, rerender } = await render(<CollectionDetailScreen />);

    mockActiveAccount = { id: 'b', address: 'ADDR_B' };
    await rerender(<CollectionDetailScreen />);
    await waitFor(() => getByText('My NFTs (2)'));

    await act(async () => {
      resolveA({ tokens: tokensFor('ADDR_A') });
    });
    expect(getByText('My NFTs (2)')).toBeTruthy();
  });
});
