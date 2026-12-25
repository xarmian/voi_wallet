/** What the collection browser says when a search or a next page fails. */
import React from 'react';
import { act, fireEvent, render } from '@testing-library/react-native';
import { lightTheme } from '@/constants/themes';

const mockFetchCollections = jest.fn();
jest.mock('@/services/nft', () => ({
  NFTService: {
    fetchCollections: (...args: unknown[]) => mockFetchCollections(...args),
  },
}));
let mockNetwork = 'voi-mainnet';
jest.mock('@/store/networkStore', () => ({
  useCurrentNetwork: () => mockNetwork,
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('@/components/common/CollectionListItem', () => {
  const { Text } = require('react-native');
  return function Row({ collection }: { collection: { name: string } }) {
    return <Text>{collection.name}</Text>;
  };
});

import CollectionBrowser from '../CollectionBrowser';

const ERROR = "Couldn't load collections.";
const MORE_ERROR = "Couldn't load more collections.";
const page = (names: string[], nextToken?: string) => ({
  collections: names.map((name) => ({
    contractId: name.length * 1000 + name.charCodeAt(0),
    name,
    totalSupply: 1,
  })),
  nextToken,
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
  jest.useFakeTimers();
  jest.spyOn(console, 'error').mockImplementation(() => {});
  mockNetwork = 'voi-mainnet';
  mockFetchCollections.mockReset().mockResolvedValue(page([]));
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

const open = () =>
  render(
    <CollectionBrowser theme={lightTheme} onCollectionPress={jest.fn()} />
  );
type View = Awaited<ReturnType<typeof open>>;
const settle = () => act(async () => {});
const search = async (view: View, text: string) => {
  await fireEvent.changeText(
    view.getByPlaceholderText('Search collections...'),
    text
  );
  await act(async () => {
    await jest.advanceTimersByTimeAsync(300);
  });
};
const list = (view: View) =>
  view.container.queryAll((node) => !!node.props.refreshControl)[0];
const loadMore = (view: View) =>
  act(async () => list(view).props.onEndReached());

it('a failed search says so, and Retry repeats it', async () => {
  const view = await open();
  await settle();
  mockFetchCollections.mockRejectedValueOnce(new Error('broke'));
  await search(view, 'ape');
  expect(view.getByText(ERROR)).toBeTruthy();
  expect(view.queryByText('No collections found')).toBeNull();

  mockFetchCollections.mockResolvedValueOnce(page(['Apes']));
  await fireEvent.press(view.getByRole('button', { name: 'Retry' }));
  await settle();
  expect(mockFetchCollections).toHaveBeenLastCalledWith(
    'voi-mainnet',
    expect.objectContaining({ name: 'ape' })
  );
  expect(view.getByText('Apes')).toBeTruthy();
  expect(view.queryByText(ERROR)).toBeNull();
});

it('a failed first page says so while the retry runs, too', async () => {
  mockFetchCollections.mockRejectedValueOnce(new Error('broke'));
  const view = await open();
  await settle();
  expect(view.getByText(ERROR)).toBeTruthy();

  const retry = pending();
  mockFetchCollections.mockReturnValueOnce(retry.promise);
  await act(async () => {
    void list(view).props.refreshControl.props.onRefresh();
  });
  expect(view.getByText(ERROR)).toBeTruthy();
  await act(async () => retry.resolve(page([])));
  expect(view.getByText('Search Collections')).toBeTruthy();
});

it('a failed refresh keeps the collections already shown', async () => {
  mockFetchCollections.mockResolvedValueOnce(page(['Apes']));
  const view = await open();
  await settle();
  mockFetchCollections.mockRejectedValueOnce(new Error('broke'));
  await act(async () => {
    await list(view).props.refreshControl.props.onRefresh();
  });
  expect(view.getByText('Apes')).toBeTruthy();
  expect(view.getByText(ERROR)).toBeTruthy();
});

it('a failed next page keeps the list and retries that page', async () => {
  mockFetchCollections.mockResolvedValueOnce(page(['Apes'], 'page2'));
  const view = await open();
  await settle();
  mockFetchCollections.mockRejectedValueOnce(new Error('broke'));
  await loadMore(view);
  expect(view.getByText('Apes')).toBeTruthy();
  expect(view.getByText(MORE_ERROR)).toBeTruthy();

  mockFetchCollections.mockResolvedValueOnce(page(['Bears']));
  await fireEvent.press(view.getByRole('button', { name: 'Retry' }));
  await settle();
  expect(mockFetchCollections).toHaveBeenLastCalledWith(
    'voi-mainnet',
    expect.objectContaining({ nextToken: 'page2' })
  );
  expect(view.getByText('Apes')).toBeTruthy();
  expect(view.getByText('Bears')).toBeTruthy();
  expect(view.queryByText(MORE_ERROR)).toBeNull();
});

it.each<[string, (load: ReturnType<typeof pending>) => void]>([
  ['failure', (load) => load.reject(new Error('broke'))],
  ['result', (load) => load.resolve(page(['Old']))],
])('a late %s of an older search changes nothing', async (_name, finish) => {
  const older = pending();
  mockFetchCollections.mockReturnValueOnce(older.promise);
  const view = await open();
  mockFetchCollections.mockResolvedValueOnce(page(['Apes']));
  await search(view, 'ape');
  await act(async () => finish(older));
  expect(view.getByText('Apes')).toBeTruthy();
  expect(view.queryByText('Old')).toBeNull();
  expect(view.queryByText(ERROR)).toBeNull();
});

it('a late failure on the previous network changes nothing', async () => {
  const older = pending();
  mockFetchCollections.mockReturnValueOnce(older.promise);
  const view = await open();
  mockNetwork = 'voi-testnet';
  mockFetchCollections.mockResolvedValueOnce(page(['Apes']));
  await view.rerender(
    <CollectionBrowser theme={lightTheme} onCollectionPress={jest.fn()} />
  );
  await settle();
  await act(async () => older.reject(new Error('broke')));
  expect(view.getByText('Apes')).toBeTruthy();
  expect(view.queryByText(ERROR)).toBeNull();
});
