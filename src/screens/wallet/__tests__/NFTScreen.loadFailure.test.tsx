/** What the NFT screen says when NFTs or a collection's items don't load. */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';

let mockNetwork = 'voi-mainnet';
let mockAddress = 'ADDR_A';
jest.mock('@/store/networkStore', () => ({
  useCurrentNetwork: () => mockNetwork,
}));
jest.mock('@/store/walletStore', () => ({
  useActiveAccount: () => ({ address: mockAddress }),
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
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/components/common/UniversalHeader', () => {
  const { Text } = require('react-native');
  return function Header({ subtitle }: { subtitle?: string }) {
    return subtitle ? <Text>{subtitle}</Text> : null;
  };
});
jest.mock('@/components/account/AccountListModal', () => () => null);
jest.mock('@/components/account/AddAccountModal', () => () => null);
jest.mock('@/components/common/NFTBackground', () => ({
  NFTBackground: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/components/common/GlassCard', () => ({
  GlassCard: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/components/nft/CollectionBrowser', () => {
  const { Text } = require('react-native');
  return ({ onCollectionPress }: { onCollectionPress: (c: object) => void }) =>
    [1, 2].map((id) => (
      <Text
        key={id}
        onPress={() =>
          onCollectionPress({
            contractId: id,
            name: `Collection ${id}`,
            totalSupply: 9,
          })
        }
      >{`open ${id}`}</Text>
    ));
});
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

import NFTScreen from '../NFTScreen';

const LOAD_ERROR = "Couldn't load your NFTs.";
const PARTIAL = "Some NFTs couldn't be loaded.";
const ITEMS_ERROR = "Couldn't load this collection's NFTs.";
const tokens = (...ids: string[]) => ({
  tokens: ids.map((tokenId) => ({ contractId: 1, tokenId })),
});
const pending = () => {
  let resolve!: (value: unknown) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

beforeEach(() => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  mockNetwork = 'voi-mainnet';
  mockAddress = 'ADDR_A';
  mockFetchUserNFTs.mockReset().mockResolvedValue(tokens());
  mockFetchTokens.mockReset().mockResolvedValue(tokens());
});
afterEach(() => jest.restoreAllMocks());

type View = Awaited<ReturnType<typeof render>>;
const settle = () => act(async () => {});
const open = async () => {
  const view = await render(<NFTScreen />);
  await settle();
  return view;
};
const pull = (view: View) =>
  view.container.queryAll((node) => !!node.props.refreshControl)[0].props
    .refreshControl.props.onRefresh;
const retry = async (view: View) => {
  await fireEvent.press(view.getByRole('button', { name: 'Retry' }));
  await settle();
};

describe('My NFTs', () => {
  it('a failed load says so without a count, and Retry loads them', async () => {
    mockFetchUserNFTs.mockRejectedValueOnce(new Error('broke'));
    const view = await open();
    expect(view.getByText(LOAD_ERROR)).toBeTruthy();
    expect(view.queryByText('No NFTs Found')).toBeNull();
    expect(view.queryByText('0 NFTs')).toBeNull();
    expect(Alert.alert).not.toHaveBeenCalled();

    mockFetchUserNFTs.mockResolvedValueOnce(tokens('a'));
    await retry(view);
    expect(view.getByText('NFT a')).toBeTruthy();
    expect(view.getByText('1 NFT')).toBeTruthy();
    expect(view.queryByText(LOAD_ERROR)).toBeNull();
  });

  it('the failure stays while a retry runs, and an empty answer ends it', async () => {
    mockFetchUserNFTs.mockRejectedValueOnce(new Error('broke'));
    const view = await open();
    const next = pending();
    mockFetchUserNFTs.mockReturnValueOnce(next.promise);
    await act(async () => void pull(view)());
    expect(view.getByText(LOAD_ERROR)).toBeTruthy();
    await act(async () => next.resolve(tokens()));
    expect(view.getByText('No NFTs Found')).toBeTruthy();
    expect(view.getByText('0 NFTs')).toBeTruthy();
  });

  it('a failed refresh keeps the NFTs shown and says so once', async () => {
    mockFetchUserNFTs.mockResolvedValueOnce(tokens('a'));
    const view = await open();
    mockFetchUserNFTs.mockRejectedValueOnce(new Error('broke'));
    await act(async () => pull(view)());
    expect(view.getByText('NFT a')).toBeTruthy();
    expect(view.getByText(LOAD_ERROR)).toBeTruthy();
    expect(Alert.alert).not.toHaveBeenCalled();
  });

  it("a late failure for the previous account is not the next one's", async () => {
    const first = pending();
    mockFetchUserNFTs.mockReturnValueOnce(first.promise);
    const view = await render(<NFTScreen />);
    mockAddress = 'ADDR_B';
    await view.rerender(<NFTScreen />);
    await settle();
    await act(async () => first.reject(new Error('broke')));
    expect(view.getByText('No NFTs Found')).toBeTruthy();
    expect(view.queryByText(LOAD_ERROR)).toBeNull();
  });

  it('the failure of one account is not shown for the next while it loads', async () => {
    mockFetchUserNFTs.mockRejectedValueOnce(new Error('broke'));
    const view = await open();
    mockFetchUserNFTs.mockReturnValueOnce(pending().promise);
    mockAddress = 'ADDR_B';
    await view.rerender(<NFTScreen />);
    expect(view.queryByText(LOAD_ERROR)).toBeNull();
    expect(view.getByText('Loading your NFTs...')).toBeTruthy();
  });
});

describe('NFTs on Algorand that loaded in part', () => {
  beforeEach(() => {
    mockNetwork = 'algorand-mainnet';
  });

  it('shows what loaded and that some are missing, until all load', async () => {
    mockFetchUserNFTs.mockResolvedValueOnce({
      ...tokens('a'),
      incomplete: true,
    });
    const view = await open();
    expect(view.getByText('NFT a')).toBeTruthy();
    expect(view.getByText(PARTIAL)).toBeTruthy();

    mockFetchUserNFTs.mockResolvedValueOnce(tokens('a', 'b'));
    await retry(view);
    expect(view.getByText('NFT b')).toBeTruthy();
    expect(view.queryByText(PARTIAL)).toBeNull();
  });

  it('with none loaded, it is a failed load', async () => {
    mockFetchUserNFTs.mockResolvedValueOnce({ ...tokens(), incomplete: true });
    const view = await open();
    expect(view.getByText(LOAD_ERROR)).toBeTruthy();
    expect(view.queryByText('No NFTs Found')).toBeNull();
    expect(view.queryByText('0 NFTs')).toBeNull();
  });

  it('with none loaded on a refresh, the NFTs shown stay', async () => {
    mockFetchUserNFTs.mockResolvedValueOnce(tokens('a'));
    const view = await open();
    mockFetchUserNFTs.mockResolvedValueOnce({ ...tokens(), incomplete: true });
    await act(async () => pull(view)());
    expect(view.getByText('NFT a')).toBeTruthy();
    expect(view.getByText(LOAD_ERROR)).toBeTruthy();
  });
});

describe("a collection's items", () => {
  const openCollection = async (view: View, id = 1) => {
    await fireEvent.press(view.getByText(`open ${id}`));
    await settle();
  };
  const browse = async () => {
    const view = await open();
    await fireEvent.press(view.getByText('Collections'));
    return view;
  };

  it('a failed load says so, and Retry loads them', async () => {
    const view = await browse();
    mockFetchTokens.mockRejectedValueOnce(new Error('broke'));
    await openCollection(view);
    expect(view.getByText(ITEMS_ERROR)).toBeTruthy();
    expect(Alert.alert).not.toHaveBeenCalled();
    mockFetchTokens.mockResolvedValueOnce(tokens('x'));
    await retry(view);
    expect(view.getByText('NFT x')).toBeTruthy();
    expect(view.queryByText(ITEMS_ERROR)).toBeNull();
  });

  it('load even when the ownership check fails', async () => {
    const view = await browse();
    mockFetchUserNFTs.mockRejectedValue(new Error('broke'));
    mockFetchTokens.mockResolvedValueOnce(tokens('x'));
    await openCollection(view);
    expect(view.getByText('NFT x')).toBeTruthy();
    expect(view.queryByText(ITEMS_ERROR)).toBeNull();
    expect(Alert.alert).not.toHaveBeenCalled();
  });

  it('stay when a refresh fails', async () => {
    const view = await browse();
    mockFetchTokens.mockResolvedValueOnce(tokens('x'));
    await openCollection(view);
    mockFetchTokens.mockRejectedValueOnce(new Error('broke'));
    await act(async () => pull(view)());
    expect(view.getByText('NFT x')).toBeTruthy();
    expect(view.getByText(ITEMS_ERROR)).toBeTruthy();
  });

  it.each<[string, (load: ReturnType<typeof pending>) => void]>([
    ['failure', (load) => load.reject(new Error('broke'))],
    ['result', (load) => load.resolve(tokens('old'))],
  ])('a late %s of another collection changes nothing', async (_, finish) => {
    const view = await browse();
    const first = pending();
    mockFetchTokens.mockReturnValueOnce(first.promise);
    await openCollection(view, 1);
    await fireEvent.press(
      view.getByRole('button', { name: 'Back to collections' })
    );
    mockFetchTokens.mockResolvedValueOnce(tokens('x'));
    await openCollection(view, 2);
    await act(async () => finish(first));
    expect(view.getByText('NFT x')).toBeTruthy();
    expect(view.queryByText('NFT old')).toBeNull();
    expect(view.queryByText(ITEMS_ERROR)).toBeNull();
  });
});
