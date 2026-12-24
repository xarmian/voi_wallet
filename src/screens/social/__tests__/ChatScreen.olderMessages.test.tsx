/**
 * An open chat reads older messages as its list is scrolled up: from where the
 * last read ended, again after one that was cut short, and until the start of
 * the chat. The store is faked.
 */
import React from 'react';
import { FlatList, Text as MockText } from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';
import ChatScreen from '../ChatScreen';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

const mockFetchOlder = jest.fn();
const mockStore = {
  isInitialized: true,
  syncState: { cursor: 9, floor: 0 },
  fetchThreadMessages: jest.fn(),
  fetchOlderMessages: (...args: unknown[]) => mockFetchOlder(...args),
  markThreadAsRead: jest.fn(),
};
let mockMessages: object[] = [];
jest.mock('@/store/messagesStore', () => ({
  useMessagesStore: Object.assign(
    (select: (state: typeof mockStore) => unknown) => select(mockStore),
    {
      getState: () => mockStore,
    }
  ),
  useThread: () => ({ messages: mockMessages }),
}));
jest.mock('@/store/friendsStore', () => ({
  useNetworkFriends: () => [],
}));
let mockMe = 'ME';
jest.mock('@/store/walletStore', () => ({
  useActiveAccount: () => ({ id: mockMe, address: mockMe }),
}));
jest.mock('@/store/experimentalStore', () => ({
  useIsMessagingEnabled: () => true,
}));
jest.mock('../useMessagingSigner', () => ({
  useMessagingSigner: () => ({ canUseMessaging: true }),
}));
jest.mock('../useChatKeyRegistration', () => ({
  useChatKeyRegistration: () => ({ start: jest.fn(), isBusy: false }),
}));
jest.mock('../MessagingSignerNotice', () => ({
  MessagingSignerNotice: () => null,
}));
jest.mock('@/components/network/NetworkSwitchPrompt', () => ({
  RouteNetworkGate: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/services/messaging', () => ({
  __esModule: true,
  default: {},
}));
let mockFriend = 'FRIEND';
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ goBack: jest.fn() }),
  useRoute: () => ({ params: { friendAddress: mockFriend } }),
  useFocusEffect: () => {},
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/components/common/UniversalHeader', () => () => null);
jest.mock('@/components/social/MessagingInfoModal', () => () => null);
jest.mock('@/components/social/MessageInput', () => () => null);
jest.mock('@/components/social/MessageBubble', () => ({
  __esModule: true,
  default: ({ message }: { message: { id: string } }) => (
    <MockText>{message.id}</MockText>
  ),
}));

const message = (id: string, confirmedRound?: number, sourceId?: number) => ({
  id,
  direction: 'received',
  status: 'confirmed',
  confirmedRound,
  sourceId,
});
const more = (beforeRound: number) => ({
  hasMore: true,
  beforeRound,
  isCutShort: false,
});
const cutShort = (beforeRound?: number) => ({
  hasMore: true,
  beforeRound,
  isCutShort: true,
});

type View = Awaited<ReturnType<typeof render>>;
const fireOnList = (event: string) => (view: View) =>
  act(async () => {
    let list = view.getByText('NEW');
    while (list.type !== 'RCTScrollView') list = list.parent!;
    void fireEvent(list, event, {});
  });
/** The list says this when its end is near, and again when its height changes. */
const reachEnd = fireOnList('endReached');
const drag = fireOnList('scrollBeginDrag');
/** Where each read started since the last call. */
const starts = () => {
  const calls = mockFetchOlder.mock.calls.map((args) => args[2]);
  mockFetchOlder.mockClear();
  return calls;
};

beforeEach(() => {
  mockFetchOlder.mockReset().mockResolvedValue(more(20));
  mockMe = 'ME';
  mockFriend = 'FRIEND';
  mockMessages = [message('OLD', 40), message('NEW', 50)];
  mockStore.syncState = { cursor: 9, floor: 0 };
});

it('starts at the oldest message with a round, then goes on from the last read', async () => {
  mockMessages.unshift(message('SENT'));
  const view = await render(<ChatScreen />);
  await reachEnd(view);
  // Its round may have more.
  expect(starts()).toEqual([41]);
  await reachEnd(view);
  expect(starts()).toEqual([20]);
});

it('starts at the newest when no message has a round', async () => {
  mockMessages = [message('NEW')];
  const view = await render(<ChatScreen />);
  await reachEnd(view);
  expect(starts()).toStrictEqual([undefined]);
});

it.each([
  ['above what a history sync has read so far', 5, 41],
  ['at the oldest message before that sync has read any', 0, 11],
  ['at the oldest message once that sync is done', 9, 11],
])('starts %s', async (_name, cursor, start) => {
  // What is between the first two may not be read yet.
  mockMessages = [
    message('HISTORY', 10, 5),
    message('OLD', 40, 8),
    message('NEW', 50, 9),
  ];
  mockStore.syncState = { cursor, floor: 9 };
  const view = await render(<ChatScreen />);
  await reachEnd(view);
  expect(starts()).toEqual([start]);
});

it('starts at the newest when a history sync has read all that is held', async () => {
  mockMessages = [message('HISTORY', 10, 4), message('NEW', 20, 5)];
  mockStore.syncState = { cursor: 5, floor: 9 };
  const view = await render(<ChatScreen />);
  await reachEnd(view);
  expect(starts()).toStrictEqual([undefined]);
});

it('waits for another scroll after a read that was cut short', async () => {
  mockFetchOlder.mockResolvedValueOnce(cutShort(30));
  const view = await render(<ChatScreen />);
  await reachEnd(view);
  await reachEnd(view);
  expect(starts()).toEqual([41]);

  mockFetchOlder.mockResolvedValueOnce(cutShort(30));
  await drag(view);
  await reachEnd(view);
  expect(starts()).toEqual([30]);

  await drag(view);
  expect(starts()).toEqual([30]);
  await drag(view);
  expect(starts()).toEqual([]);
  await reachEnd(view);
  expect(starts()).toEqual([20]);
});

it('stops at the start of the chat', async () => {
  mockFetchOlder.mockResolvedValueOnce({ ...more(20), hasMore: false });
  const view = await render(<ChatScreen />);
  await reachEnd(view);
  await reachEnd(view);
  await drag(view);
  expect(starts()).toEqual([41]);
});

it.each([
  ['another chat', () => (mockFriend = 'OTHER')],
  ['another account', () => (mockMe = 'OTHER')],
])('starts over in %s, whatever the last one answers', async (_l, change) => {
  let answer!: (read: object) => void;
  mockFetchOlder.mockReturnValueOnce(
    new Promise((resolve) => (answer = resolve))
  );
  const view = await render(<ChatScreen />);
  await reachEnd(view);
  // One read at a time.
  await reachEnd(view);
  expect(starts()).toEqual([41]);

  change();
  mockMessages = [message('NEW', 90)];
  await view.rerender(<ChatScreen />);
  await reachEnd(view);
  expect(starts()).toEqual([91]);
  await act(async () => answer({ ...cutShort(5), hasMore: false }));
  await reachEnd(view);
  expect(starts()).toEqual([20]);
});

it('keep the reader in place, unlike a new message', async () => {
  jest.useFakeTimers();
  const scroll = jest
    .spyOn(FlatList.prototype, 'scrollToOffset')
    .mockImplementation(() => {});
  const view = await render(<ChatScreen />);
  const shows = async (messages: object[]) => {
    mockMessages = messages;
    await view.rerender(<ChatScreen />);
    await act(async () => jest.advanceTimersByTime(200));
    const times = scroll.mock.calls.length;
    scroll.mockClear();
    return times;
  };
  expect(await shows(mockMessages)).toBe(1);
  const older = [message('OLDER', 30), ...mockMessages];
  expect(await shows(older)).toBe(0);
  expect(await shows([...older, message('NEWEST', 60)])).toBe(1);
  jest.useRealTimers();
  scroll.mockRestore();
});
