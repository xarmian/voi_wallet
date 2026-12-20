/**
 * TASK-246 — NFTScreen stale-ownership bug (sibling of the NFT theme picker one, now NFTThemeSettingsScreen).
 *
 * NFTScreen's collection-tokens load effect had the same defect: keyed only on
 * [selectedCollection, viewMode] while loadCollectionTokens builds the owned-
 * badge map from the active account's NFTs. Switching accounts with a collection
 * open kept the previous account's ownership markers.
 *
 * The fix keys the effect on activeAccount?.address (plus a live-address ref
 * re-check after each await). This test drives an account switch with a
 * collection open and asserts the ownership map rebuilds for the new account.
 */

import React from 'react';
import { render, fireEvent, waitFor } from '@testing-library/react-native';
import { NFTService } from '@/services/nft';

let mockNetwork = 'voi-mainnet';
jest.mock('@/store/networkStore', () => ({
  useCurrentNetwork: () => mockNetwork,
}));

let mockActiveAccount: { id: string; address: string } | undefined = {
  id: 'a',
  address: 'ADDR_A',
};

jest.mock('@/store/walletStore', () => ({
  useActiveAccount: () => mockActiveAccount,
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

jest.mock('@/components/nft/CollectionBrowser', () => {
  const { Pressable, Text } = require('react-native');
  return {
    __esModule: true,
    default: ({
      onCollectionPress,
    }: {
      onCollectionPress: (c: unknown) => void;
    }) => (
      <Pressable
        testID="pick-collection"
        onPress={() =>
          onCollectionPress({ contractId: 1, name: 'Coll', totalSupply: 10 })
        }
      >
        <Text>pick</Text>
      </Pressable>
    ),
  };
});

jest.mock('@/components/nft/NFTGridView', () => {
  const { Text } = require('react-native');
  return {
    __esModule: true,
    default: ({ ownershipMap }: { ownershipMap?: Set<string> }) => (
      <Text testID="ownership">
        {'ids=' +
          Array.from(ownershipMap ?? [])
            .sort()
            .join(',')}
      </Text>
    ),
  };
});

const mockFetchUserNFTs = jest.fn(
  async (address: string, networkId: string) => ({
    tokens:
      address === 'ADDR_A'
        ? [{ contractId: 1, tokenId: 'a1', networkId }]
        : [{ contractId: 1, tokenId: 'b1', networkId }],
  })
);

jest.mock('@/services/nft', () => ({
  NFTService: {
    fetchUserNFTs: (address: string, networkId: string) =>
      mockFetchUserNFTs(address, networkId),
    createOwnershipMap: (tokens: { contractId: number; tokenId: string }[]) =>
      new Set(tokens.map((t) => `${t.contractId}:${t.tokenId}`)),
    fetchTokensByCollection: jest.fn(async () => ({
      tokens: [],
      nextToken: undefined,
    })),
    hasValidImage: () => true,
    getDisplayName: () => 'name',
  },
}));

import NFTScreen from '../NFTScreen';

describe('NFTScreen ownership map (TASK-246)', () => {
  beforeEach(() => {
    mockNetwork = 'voi-mainnet';
    mockActiveAccount = { id: 'a', address: 'ADDR_A' };
    mockFetchUserNFTs.mockClear();
  });

  it('reloads the same account and open collection with the active network', async () => {
    const { getByText, getByTestId, rerender } = await render(<NFTScreen />);
    expect(mockFetchUserNFTs).toHaveBeenCalledWith('ADDR_A', 'voi-mainnet');

    mockNetwork = 'algorand-mainnet';
    await rerender(<NFTScreen />);
    expect(mockFetchUserNFTs).toHaveBeenLastCalledWith(
      'ADDR_A',
      'algorand-mainnet'
    );
    await fireEvent.press(getByText('Collections'));
    await fireEvent.press(getByTestId('pick-collection'));
    expect(NFTService.fetchTokensByCollection).toHaveBeenCalledWith(
      'algorand-mainnet',
      1,
      expect.objectContaining({ limit: 20 })
    );

    mockNetwork = 'voi-mainnet';
    await rerender(<NFTScreen />);
    expect(mockFetchUserNFTs).toHaveBeenLastCalledWith('ADDR_A', 'voi-mainnet');
    expect(NFTService.fetchTokensByCollection).toHaveBeenLastCalledWith(
      'voi-mainnet',
      1,
      expect.objectContaining({ limit: 20 })
    );
  });

  it('rebuilds the ownership map when the account switches with a collection open', async () => {
    const { getByText, getByTestId, rerender } = await render(<NFTScreen />);

    // Open a collection: Collections tab -> pick a collection.
    await fireEvent.press(getByText('Collections'));
    await fireEvent.press(getByTestId('pick-collection'));

    await waitFor(() =>
      expect(getByTestId('ownership').props.children).toBe('ids=1:a1')
    );
    expect(mockFetchUserNFTs).toHaveBeenCalledWith('ADDR_A', 'voi-mainnet');

    // Switch to account B with the collection still open.
    mockActiveAccount = { id: 'b', address: 'ADDR_B' };
    await rerender(<NFTScreen />);

    await waitFor(() =>
      expect(getByTestId('ownership').props.children).toBe('ids=1:b1')
    );
    expect(mockFetchUserNFTs).toHaveBeenCalledWith('ADDR_B', 'voi-mainnet');
  });

  it('clears the previous account ownership when the account goes away with a collection open', async () => {
    const { getByText, getByTestId, rerender } = await render(<NFTScreen />);
    await fireEvent.press(getByText('Collections'));
    await fireEvent.press(getByTestId('pick-collection'));
    await waitFor(() =>
      expect(getByTestId('ownership').props.children).toBe('ids=1:a1')
    );

    mockActiveAccount = undefined;
    await rerender(<NFTScreen />);

    await waitFor(() =>
      expect(getByTestId('ownership').props.children).toBe('ids=')
    );
  });

  it('clears the previous account ownership when the new account lookup errors', async () => {
    const { getByText, getByTestId, rerender } = await render(<NFTScreen />);
    await fireEvent.press(getByText('Collections'));
    await fireEvent.press(getByTestId('pick-collection'));
    await waitFor(() =>
      expect(getByTestId('ownership').props.children).toBe('ids=1:a1')
    );

    mockFetchUserNFTs.mockRejectedValueOnce(new Error('indexer down'));
    mockActiveAccount = { id: 'b', address: 'ADDR_B' };
    await rerender(<NFTScreen />);

    await waitFor(() =>
      expect(getByTestId('ownership').props.children).toBe('ids=')
    );
  });

  it('stops loading when the active account goes away', async () => {
    const { queryByText, rerender } = await render(<NFTScreen />);
    await waitFor(() => expect(queryByText('Loading your NFTs...')).toBeNull());

    mockActiveAccount = undefined;
    await rerender(<NFTScreen />);

    await waitFor(() => expect(queryByText('Loading your NFTs...')).toBeNull());
    expect(mockFetchUserNFTs).toHaveBeenCalledTimes(1);
  });
});
