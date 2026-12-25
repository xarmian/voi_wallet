/**
 * What the inbox and a chat say when messages could not be loaded. Uses the
 * real messages store over a stubbed service.
 */
import React from 'react';
import { Alert, Text as MockText, View as MockView } from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { mockThreadStorage } from '@/services/messaging/__tests__/mockThreadStorage';
import { useMessagesStore } from '@/store/messagesStore';
import ChatScreen from '../ChatScreen';
import MessagesInboxScreen from '../MessagesInboxScreen';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
const mockRegistered = jest.fn();
const mockFetchMessages = jest.fn();
const mockFetchAll = jest.fn();
jest.mock('@/services/messaging', () => ({
  __esModule: true,
  default: {
    isKeyRegistered: () => mockRegistered(),
    getOwnChatKeyStatus: async () => ({ kind: 'current', isReadable: true }),
    getMessageFee: async () => ({ fee: 1000n, minFee: 1000n }),
    getKeyRing: async () => ({
      current: { pk: 'K' },
      previous: [],
      registered: new Set(),
      complete: true,
      revoked: false,
    }),
    fetchMessages: async (...args: unknown[]) => ({
      messages: await mockFetchMessages(...args),
      confirmedIds: [],
    }),
    fetchAllConversations: (...args: unknown[]) => mockFetchAll(...args),
    newestMessageId: async () => null,
    clearKeyCache: () => {},
  },
  checkPendingRegistration: async () => 'none',
  readChatKeyState: async () => ({ kind: 'current' }),
}));
jest.mock('@/services/secure/appLockState', () => ({
  AppLockSignal: { isUnlocked: () => true, subscribe: () => () => {} },
}));
jest.mock('@/components/signing/useSignBuiltGroup', () => ({
  isGroupSendInFlight: () => false,
  useSignBuiltGroup: () => ({ sign: () => true, submitting: false }),
}));
jest.mock('@/store/walletStore', () => {
  const { create } = require('zustand');
  const accounts = ['ME', 'OTHER'].map((address) => ({ id: address, address }));
  const useWalletStore = create(() => ({
    wallet: { activeAccountId: 'ME', accounts },
  }));
  return {
    useWalletStore,
    useActiveAccount: () =>
      useWalletStore(({ wallet }: { wallet: { activeAccountId: string } }) =>
        accounts.find(({ id }) => id === wallet.activeAccountId)
      ),
  };
});
jest.mock('@/store/friendsStore', () => {
  const state = { friends: [], isInitialized: true };
  return {
    useNetworkFriends: () => state.friends,
    useFriendsStore: Object.assign(
      (select: (s: typeof state) => unknown) => select(state),
      { getState: () => state }
    ),
  };
});
jest.mock('@/store/friendNetworkName', () => ({
  friendNetworkName: () => undefined,
}));
jest.mock('@/store/experimentalStore', () => ({
  useIsMessagingEnabled: () => true,
}));
jest.mock('../useMessagingSigner', () => ({
  useMessagingSigner: () => ({
    status: 'loaded',
    ready: true,
    isLedgerBacked: false,
    canUseMessaging: true,
  }),
}));
jest.mock('../MessagingSignerNotice', () => ({
  MessagingSignerNotice: () => null,
}));
jest.mock('@/components/network/NetworkSwitchPrompt', () => ({
  RouteNetworkGate: ({ children }: { children: React.ReactNode }) => children,
}));
let mockFriend = 'FRIEND';
const mockNavigation = {
  navigate: jest.fn(),
  goBack: jest.fn(),
  isFocused: () => true,
};
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => mockNavigation,
  useRoute: () => ({ params: { friendAddress: mockFriend } }),
  useFocusEffect: (callback: () => void) =>
    require('react').useEffect(() => callback(), [callback]),
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/utils/address', () => ({
  formatAddress: (address: string) => address,
}));
jest.mock(
  'react-native-gesture-handler/ReanimatedSwipeable',
  () =>
    function MockSwipeable({ children }: { children: React.ReactNode }) {
      return <MockView>{children}</MockView>;
    }
);
jest.mock('@/services/envoi', () => ({}));
jest.mock('@/components/account/AccountAvatar', () => () => null);
jest.mock('@/components/account/AccountListModal', () => () => null);
jest.mock('@/components/common/UniversalHeader', () => () => null);
jest.mock('@/components/social/MessagingInfoModal', () => () => null);
jest.mock('@/components/social/MessageInput', () => () => null);
jest.mock('@/components/common/NFTBackground', () => ({
  NFTBackground: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/components/social/MessageBubble', () => ({
  __esModule: true,
  default: ({ message }: { message: { content: string } }) => (
    <MockText>{message.content}</MockText>
  ),
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));

const FAILED = "Couldn't load messages";
const NONE = 'No messages yet';
const store = () => useMessagesStore.getState();
const { useWalletStore } = jest.requireMock('@/store/walletStore');
const activate = (address: string) =>
  act(async () =>
    useWalletStore.setState(
      ({ wallet }: { wallet: { accounts: unknown[] } }) => ({
        wallet: { ...wallet, activeAccountId: address },
      })
    )
  );
const message = (content: string) => ({
  id: content,
  threadId: 'FRIEND',
  direction: 'received' as const,
  content,
  timestamp: 1000,
  status: 'confirmed' as const,
});
const synced = (...contents: string[]) => ({
  conversations: new Map(
    contents.length ? [['FRIEND', contents.map(message)]] : []
  ),
  failed: [],
  confirmedIds: [],
  stop: 'complete',
  maxId: null,
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
const down = () => new Error('HTTP 503 mimir');
type View = Awaited<ReturnType<typeof render>>;
const settle = () =>
  act(async () => {
    await new Promise((resolve) => setImmediate(resolve));
  });
const open = async (screen: React.ReactElement) => {
  const view = await render(screen);
  await settle();
  return view;
};
const pull = (view: View) =>
  act(async () => {
    view.container
      .queryAll((node) => !!node.props.refreshControl)[0]
      .props.refreshControl.props.onRefresh();
    await new Promise((resolve) => setImmediate(resolve));
  });

mockThreadStorage();
beforeEach(async () => {
  mockFriend = 'FRIEND';
  mockRegistered.mockReset().mockResolvedValue(true);
  mockFetchMessages.mockReset().mockResolvedValue([]);
  mockFetchAll.mockReset().mockImplementation(async () => synced());
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  await activate('ME');
  await store().clearCache();
  await AsyncStorage.clear();
  useMessagesStore.setState({ isInitialized: true });
});
afterEach(() => {
  store().stopPolling();
  jest.restoreAllMocks();
});

describe('the inbox', () => {
  it('says that messages did not load, and Retry shows its work and loads them', async () => {
    mockFetchAll.mockRejectedValueOnce(down());
    const view = await open(<MessagesInboxScreen />);
    expect(view.getByText(FAILED)).toBeTruthy();
    expect(view.getByText('Check your connection and try again.')).toBeTruthy();
    expect(view.queryByText(NONE)).toBeNull();
    expect(view.queryByText(/503/)).toBeNull();

    const loading = deferred<unknown>();
    mockFetchAll.mockReturnValueOnce(loading.promise);
    await act(async () => {
      view.getByRole('button', { name: 'Retry' }).props.onClick({
        stopPropagation: () => {},
      });
    });
    await settle();
    expect(view.getByText(FAILED)).toBeTruthy();
    expect(
      view.getByRole('button', { name: 'Retry' }).props.accessibilityState.busy
    ).toBe(true);

    await act(async () => loading.resolve(synced('hello')));
    await settle();
    expect(view.getByText('hello')).toBeTruthy();
    expect(view.queryByText(FAILED)).toBeNull();
    await view.unmount();
  });

  it('keeps saying so while a poll runs, and stops once one finds nothing', async () => {
    mockFetchAll.mockRejectedValueOnce(down());
    const view = await open(<MessagesInboxScreen />);
    const loading = deferred<unknown>();
    mockFetchAll.mockReturnValueOnce(loading.promise);
    await act(async () => void store().fetchAllThreads('ME'));
    expect(view.getByText(FAILED)).toBeTruthy();
    await act(async () => loading.resolve(synced()));
    await settle();
    expect(view.getByText(NONE)).toBeTruthy();
    await view.unmount();
  });

  it('says so before a search finds nothing', async () => {
    mockFetchAll.mockRejectedValueOnce(down());
    const view = await open(<MessagesInboxScreen />);
    await fireEvent.changeText(
      view.getByPlaceholderText('Search conversations'),
      'bob'
    );
    expect(view.getByText(FAILED)).toBeTruthy();
    expect(view.queryByText('No conversations found')).toBeNull();
    await view.unmount();
  });

  it('says nothing of the failure of one chat', async () => {
    mockFetchMessages.mockRejectedValueOnce(down());
    await act(() => store().fetchThreadMessages('ME', 'FRIEND'));
    const loading = deferred<unknown>();
    mockFetchAll.mockReturnValueOnce(loading.promise);
    const view = await open(<MessagesInboxScreen />);
    expect(view.queryByText(FAILED)).toBeNull();
    await act(async () => loading.resolve(synced()));
    await view.unmount();
  });

  it("does not show one account's failure for the next", async () => {
    mockFetchAll.mockRejectedValueOnce(down());
    const view = await open(<MessagesInboxScreen />);
    const loading = deferred<unknown>();
    mockFetchAll.mockReturnValueOnce(loading.promise);
    await activate('OTHER');
    await settle();
    expect(view.queryByText(FAILED)).toBeNull();
    await act(async () => loading.resolve(synced()));
    await view.unmount();
  });

  it('a failed pull to refresh keeps the chats and says so once', async () => {
    mockFetchAll.mockResolvedValueOnce(synced('hello'));
    const view = await open(<MessagesInboxScreen />);
    mockFetchAll.mockRejectedValueOnce(down());
    await pull(view);
    expect(view.getByText('hello')).toBeTruthy();
    expect(jest.mocked(Alert.alert).mock.calls).toEqual([
      ['Messages', 'Check your connection and try again.'],
    ]);

    // One that works says nothing.
    await pull(view);
    expect(Alert.alert).toHaveBeenCalledTimes(1);
    await view.unmount();
  });

  it('a failed pull to refresh with nothing to show raises no alert', async () => {
    const view = await open(<MessagesInboxScreen />);
    expect(view.getByText(NONE)).toBeTruthy();
    mockFetchAll.mockRejectedValueOnce(down());
    await pull(view);
    expect(view.getByText(FAILED)).toBeTruthy();
    expect(Alert.alert).not.toHaveBeenCalled();
    await view.unmount();
  });
});

describe('a chat', () => {
  it('says that messages did not load, and Retry loads them', async () => {
    mockFetchMessages.mockRejectedValueOnce(down());
    const view = await open(<ChatScreen />);
    expect(view.getByText(FAILED)).toBeTruthy();
    expect(view.queryByText(NONE)).toBeNull();

    mockFetchMessages.mockResolvedValueOnce([message('hello')]);
    await fireEvent.press(view.getByRole('button', { name: 'Retry' }));
    await settle();
    expect(view.getByText('hello')).toBeTruthy();
    expect(view.queryByText(FAILED)).toBeNull();
    await view.unmount();
  });

  it('keeps what it shows when a later load fails', async () => {
    mockFetchMessages.mockResolvedValueOnce([message('hello')]);
    const view = await open(<ChatScreen />);
    mockFetchMessages.mockRejectedValueOnce(down());
    await act(() => store().fetchThreadMessages('ME', 'FRIEND'));
    expect(view.getByText('hello')).toBeTruthy();
    expect(view.queryByText(FAILED)).toBeNull();
    await view.unmount();
  });

  it('that loaded and has none says so, whatever another chat did', async () => {
    mockFetchMessages.mockRejectedValueOnce(down());
    await act(() => store().fetchThreadMessages('ME', 'OTHERFRIEND'));
    const view = await open(<ChatScreen />);
    expect(view.getByText(NONE)).toBeTruthy();
    expect(view.queryByText(FAILED)).toBeNull();
    await view.unmount();
  });
});
