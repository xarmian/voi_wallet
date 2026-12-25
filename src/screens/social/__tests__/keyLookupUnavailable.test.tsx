/**
 * What the messaging screens show for each answer about the account's key. A
 * lookup that got no answer offers Retry: it never reads as "not registered".
 * An account that is not registered can enable messaging, and waits while a
 * registration it sent may still land. Uses the real messages store over a
 * stubbed service.
 */
import React from 'react';
import {
  Alert,
  StyleSheet,
  Text as MockText,
  View as MockView,
} from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import ChatScreen from '../ChatScreen';
import MessagesInboxScreen from '../MessagesInboxScreen';
import NewMessageScreen from '../NewMessageScreen';
import { mockThreadStorage } from '@/services/messaging/__tests__/mockThreadStorage';
import { useMessagesStore } from '@/store/messagesStore';
import { lightTheme } from '@/constants/themes';
import { FILL_INK_THEME } from '@/__tests__/fixtures/fillInkTheme';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

const mockRegistered = jest.fn();
const mockFetchMessages = jest.fn();
const mockFetchAllConversations = jest.fn();
const mockPrepare = jest.fn();
const mockCheckPending = jest.fn();
jest.mock('@/services/messaging', () => ({
  __esModule: true,
  default: {
    prepareRegistration: (address: string) => mockPrepare(address),
    isKeyRegistered: (address: string) => mockRegistered(address),
    getOwnChatKeyStatus: async (address: string) => {
      if ((await mockCheckPending(address)) === 'waiting')
        return { kind: 'waiting' };
      return (await mockRegistered(address))
        ? { kind: 'current', isReadable: true }
        : { kind: 'none' };
    },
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
    fetchAllConversations: (...args: unknown[]) =>
      mockFetchAllConversations(...args),
    clearKeyCache: () => {},
  },
  checkPendingRegistration: (address: string) => mockCheckPending(address),
  readChatKeyState: async (address: string) => ({
    kind: (await mockRegistered(address)) ? 'v1-only' : 'none',
  }),
}));
jest.mock('@/services/secure/appLockState', () => ({
  AppLockSignal: { isUnlocked: () => true, subscribe: () => () => {} },
}));
const mockSign = jest.fn((_built: unknown) => true);
jest.mock('@/components/signing/useSignBuiltGroup', () => ({
  isGroupSendInFlight: () => false,
  useSignBuiltGroup: () => ({ sign: mockSign, submitting: false }),
}));
jest.mock('@/store/walletStore', () => {
  const state = {
    wallet: {
      activeAccountId: 'me',
      accounts: [{ id: 'me', address: 'ME' }],
    },
  };
  return {
    useActiveAccount: () => state.wallet.accounts[0],
    useWalletStore: Object.assign(
      (select: (s: typeof state) => unknown) => select(state),
      { getState: () => state }
    ),
  };
});
jest.mock('@/store/friendsStore', () => {
  const state = {
    friends: [
      { address: 'FRIEND', envoiName: 'Friend' },
      { address: 'OTHER', envoiName: 'Other' },
    ],
    isInitialized: true,
  };
  return {
    findFriendByAddress: () => undefined,
    useNetworkFriends: () => state.friends,
    useFriendsStore: Object.assign(
      (select: (s: typeof state) => unknown) => select(state),
      { getState: () => state }
    ),
  };
});
jest.mock('@/store/experimentalStore', () => ({
  useIsMessagingEnabled: () => true,
}));
let mockCanUseMessaging = true;
jest.mock('../useMessagingSigner', () => ({
  useMessagingSigner: () => ({
    status: 'loaded',
    ready: true,
    retry: () => {},
    isLedgerBacked: false,
    canUseMessaging: mockCanUseMessaging,
  }),
}));
jest.mock('../MessagingSignerNotice', () => ({
  MessagingSignerNotice: () => null,
}));
jest.mock('@/components/network/NetworkSwitchPrompt', () => ({
  RouteNetworkGate: ({ children }: { children: React.ReactNode }) => children,
}));

const mockNavigation = {
  navigate: jest.fn(),
  goBack: jest.fn(),
  replace: jest.fn(),
  isFocused: () => true,
};
let mockFriendAddress = 'FRIEND';
let mockFocused = true;
const mockFocusListeners = new Set<() => void>();
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => mockNavigation,
  useRoute: () => ({ params: { friendAddress: mockFriendAddress } }),
  useFocusEffect: (callback: () => void) => {
    const React = require('react');
    const focused = React.useSyncExternalStore(
      (listener: () => void) => {
        mockFocusListeners.add(listener);
        return () => mockFocusListeners.delete(listener);
      },
      () => mockFocused
    );
    React.useEffect(
      () => (focused ? callback() : undefined),
      [callback, focused]
    );
  },
}));
let mockTheme = lightTheme;
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: mockTheme }),
}));
jest.mock('@/utils/address', () => ({
  formatAddress: (address: string) => address,
}));
jest.mock(
  'react-native-gesture-handler/ReanimatedSwipeable',
  () =>
    function MockSwipeable({
      children,
      renderRightActions,
    }: {
      children: React.ReactNode;
      renderRightActions: (progress: { value: number }) => React.ReactNode;
    }) {
      return (
        <MockView>
          {children}
          {renderRightActions({ value: 1 })}
        </MockView>
      );
    }
);
jest.mock('@/services/envoi', () => ({}));
jest.mock('@/components/account/AccountAvatar', () => () => null);
jest.mock('@/components/account/AccountListModal', () => () => null);
jest.mock('@/components/common/UniversalHeader', () => () => null);
jest.mock('@/components/social/MessagingInfoModal', () => () => null);
jest.mock('@/components/common/NFTBackground', () => ({
  NFTBackground: ({ children }: { children: React.ReactNode }) => (
    <MockView>{children}</MockView>
  ),
}));
jest.mock('@/components/common/BlurredContainer', () => ({
  BlurredContainer: ({ children }: { children: React.ReactNode }) => (
    <MockView>{children}</MockView>
  ),
}));
jest.mock('@/components/social/MessageInput', () => ({
  __esModule: true,
  default: ({ disabled }: { disabled: boolean }) => (
    <MockText>{disabled ? 'send-disabled' : 'send-enabled'}</MockText>
  ),
}));
jest.mock('@/components/social/MessageBubble', () => ({
  __esModule: true,
  default: ({ message }: { message: { content: string } }) => (
    <MockText>{message.content}</MockText>
  ),
}));
jest.mock('@/components/common/GlassButton', () => ({
  GlassButton: ({ label, onPress }: { label: string; onPress: () => void }) => (
    <MockText onPress={onPress}>{label}</MockText>
  ),
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));

const UNAVAILABLE = "Couldn't Check Messaging";
const RED_BANNER = /enabled encrypted messaging yet/;
const unavailable = new Error("Couldn't check messaging status.");

// What the key lookup answers for each address.
let answers: Record<string, boolean | Error>;
const store = () => useMessagesStore.getState();
const message = {
  id: 'TX1',
  threadId: 'FRIEND',
  direction: 'received' as const,
  content: 'cached hello',
  timestamp: 1000,
  status: 'confirmed' as const,
  fee: 1000,
};
// The store holds the active account, with one cached conversation.
async function holdCachedThread() {
  await AsyncStorage.setItem(
    '@messages/ME',
    JSON.stringify({
      FRIEND: {
        friendAddress: 'FRIEND',
        messages: [message],
        lastMessage: message,
        lastMessageTimestamp: 1000,
        unreadCount: 0,
      },
    })
  );
  await store().loadCachedThreads('ME');
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
async function focus(value: boolean) {
  await act(async () => {
    mockFocused = value;
    mockFocusListeners.forEach((listener) => listener());
  });
}

mockThreadStorage();

beforeEach(async () => {
  mockTheme = lightTheme;
  mockFocused = true;
  mockFriendAddress = 'FRIEND';
  mockCanUseMessaging = true;
  answers = { ME: true, FRIEND: true, OTHER: true };
  mockRegistered.mockReset().mockImplementation(async (address: string) => {
    const answer = answers[address];
    if (answer instanceof Error) throw answer;
    return answer;
  });
  mockCheckPending.mockReset().mockResolvedValue('none');
  mockFetchMessages.mockReset().mockResolvedValue([]);
  mockFetchAllConversations.mockReset().mockResolvedValue({
    conversations: new Map(),
    failed: [],
    confirmedIds: [],
    stop: 'complete',
    maxId: null,
  });
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
  await store().clearCache();
  await AsyncStorage.clear();
  useMessagesStore.setState({ isInitialized: true, lastError: null });
});
afterEach(() => {
  store().stopPolling();
  jest.restoreAllMocks();
});

describe('Inbox', () => {
  it('shows Retry, not the registration prompt, and Retry recovers to the list', async () => {
    await holdCachedThread();
    answers.ME = unavailable;
    const view = await render(<MessagesInboxScreen />);

    expect(view.getByText(UNAVAILABLE)).toBeTruthy();
    expect(view.getByText('Check your connection and try again.')).toBeTruthy();
    expect(view.queryByText('Enable Encrypted Messaging')).toBeNull();
    expect(view.queryByText('Enable Messaging')).toBeNull();
    expect(store().pollingInterval).toBeNull();
    expect(mockFetchAllConversations).not.toHaveBeenCalled();

    const pending = deferred<boolean>();
    mockRegistered.mockReturnValueOnce(pending.promise);
    await fireEvent.press(view.getByText('Retry'));
    expect(view.getByText('Checking messaging status...')).toBeTruthy();

    answers.ME = true;
    await act(async () => pending.resolve(true));
    expect(view.getByText('cached hello')).toBeTruthy();
    expect(view.queryByText(UNAVAILABLE)).toBeNull();
    expect(store().pollingInterval).not.toBeNull();
    expect(mockFetchAllConversations).toHaveBeenCalledTimes(1);
    await view.unmount();
    expect(store().pollingInterval).toBeNull();
  });

  it('still shows the registration prompt for a real "not registered"', async () => {
    answers.ME = false;
    const view = await render(<MessagesInboxScreen />);
    expect(view.getByText('Enable Encrypted Messaging')).toBeTruthy();
    expect(view.queryByText(UNAVAILABLE)).toBeNull();
    await view.unmount();
  });

  it('keeps showing threads and polls when the account is known to be registered', async () => {
    await holdCachedThread();
    await store().checkKeyRegistration('ME');
    answers.ME = unavailable;

    const view = await render(<MessagesInboxScreen />);

    expect(view.getByText('cached hello')).toBeTruthy();
    expect(view.queryByText(UNAVAILABLE)).toBeNull();
    expect(store().lastError).toBe(unavailable.message);
    expect(store().pollingInterval).not.toBeNull();
    await view.unmount();
  });

  it("does not take another account's answer for this one", async () => {
    await store().checkKeyRegistration('OTHER');
    expect(store().isKeyRegistered).toBe(true);
    answers.ME = unavailable;

    const view = await render(<MessagesInboxScreen />);

    expect(view.getByText(UNAVAILABLE)).toBeTruthy();
    expect(store().pollingInterval).toBeNull();
    await view.unmount();
  });

  it.each(['first check', 'retry'])(
    'starts nothing when a %s fails after blur',
    async (which) => {
      await holdCachedThread();
      await store().checkKeyRegistration('ME');
      const pending = deferred<boolean>();
      if (which === 'retry') {
        useMessagesStore.setState({
          isKeyRegistered: null,
          keyCheckedAddress: null,
        });
        answers.ME = unavailable;
      } else {
        mockRegistered.mockReturnValueOnce(pending.promise);
      }
      const view = await render(<MessagesInboxScreen />);
      if (which === 'retry') {
        mockRegistered.mockReturnValueOnce(pending.promise);
        await fireEvent.press(view.getByText('Retry'));
        await act(async () =>
          useMessagesStore.setState({
            isKeyRegistered: true,
            keyCheckedAddress: 'ME',
          })
        );
      }
      await focus(false);
      await act(async () => pending.reject(unavailable));

      expect(store().pollingInterval).toBeNull();
      expect(mockFetchAllConversations).not.toHaveBeenCalled();
      await view.unmount();
    }
  );
});

describe('Chat', () => {
  it.each(['ME', 'FRIEND'])(
    'shows one unavailable banner when %s can not be checked, and Retry clears it',
    async (address) => {
      answers[address] = unavailable;
      const view = await render(<ChatScreen />);

      expect(view.getAllByText(UNAVAILABLE)).toHaveLength(1);
      expect(
        view.getByText('Check your connection and try again.')
      ).toBeTruthy();
      expect(view.queryByText(RED_BANNER)).toBeNull();
      expect(view.queryByText('Enable Messaging')).toBeNull();
      expect(view.getByText('send-disabled')).toBeTruthy();

      answers[address] = true;
      await fireEvent.press(view.getByRole('button', { name: 'Retry' }));

      expect(view.queryByText(UNAVAILABLE)).toBeNull();
      expect(view.getByText('send-enabled')).toBeTruthy();
      await view.unmount();
    }
  );

  it('shows one banner when neither can be checked', async () => {
    answers.ME = unavailable;
    answers.FRIEND = unavailable;
    const view = await render(<ChatScreen />);
    expect(view.getAllByText(UNAVAILABLE)).toHaveLength(1);
    await view.unmount();
  });

  it('asks to enable messaging first when neither is registered', async () => {
    answers.ME = false;
    answers.FRIEND = false;
    const view = await render(<ChatScreen />);
    expect(view.queryByText(RED_BANNER)).toBeNull();
    expect(view.getByText('Enable Messaging')).toBeTruthy();
    expect(view.queryByText(UNAVAILABLE)).toBeNull();

    answers.ME = true;
    await focus(false);
    await focus(true);
    expect(view.getByText(RED_BANNER)).toBeTruthy();
    expect(view.queryByText('Enable Messaging')).toBeNull();
    await view.unmount();
  });

  it('shows no unavailable banner while the signer notice applies', async () => {
    mockCanUseMessaging = false;
    answers.ME = unavailable;
    answers.FRIEND = unavailable;
    const view = await render(<ChatScreen />);
    expect(view.queryByText(UNAVAILABLE)).toBeNull();
    expect(view.getByText('send-disabled')).toBeTruthy();
    await view.unmount();
  });

  it('a run superseded by another friend writes no status', async () => {
    const pending = deferred<boolean>();
    mockRegistered.mockImplementation((address: string) =>
      address === 'FRIEND' ? pending.promise : Promise.resolve(true)
    );
    const view = await render(<ChatScreen />);
    mockFriendAddress = 'OTHER';
    await view.rerender(<ChatScreen />);
    expect(view.getByText('send-enabled')).toBeTruthy();
    mockFetchMessages.mockClear();

    await act(async () => pending.resolve(false));

    expect(view.getByText('send-enabled')).toBeTruthy();
    expect(view.queryByText(RED_BANNER)).toBeNull();
    expect(mockFetchMessages).not.toHaveBeenCalled();
    await view.unmount();
  });

  it('a run that ends after blur fetches nothing more', async () => {
    const pending = deferred<boolean>();
    mockRegistered.mockImplementation((address: string) =>
      address === 'FRIEND' ? pending.promise : Promise.resolve(true)
    );
    const view = await render(<ChatScreen />);
    await focus(false);
    mockFetchMessages.mockClear();
    await act(async () => pending.resolve(true));
    expect(mockFetchMessages).not.toHaveBeenCalled();
    await view.unmount();
  });
});

describe.each([
  ['Inbox', MessagesInboxScreen, 'Enable Encrypted Messaging'],
  ['Chat', ChatScreen, 'Enable Messaging'],
] as const)(
  '%s of an account that is not registered',
  (name, Screen, title) => {
    type View = Awaited<ReturnType<typeof render>>;
    const enable = (view: View) =>
      name === 'Inbox'
        ? view.getByText('Enable Messaging')
        : view.getByRole('button', { name: 'Enable' });
    const WAITING = 'Waiting for confirmation';
    beforeEach(() => {
      answers.ME = false;
    });

    it('Enable hands the prepared group over for review', async () => {
      const built = { account: 'ME' };
      mockPrepare.mockResolvedValue({
        kind: 'built',
        built,
        losesPrevious: false,
      });
      const view = await render(<Screen />);
      expect(view.queryByText(WAITING)).toBeNull();
      await fireEvent.press(enable(view));
      expect(mockPrepare.mock.calls).toEqual([['ME']]);
      expect(mockSign.mock.calls).toEqual([[built]]);
      expect(Alert.alert).not.toHaveBeenCalled();
      await view.unmount();
    });

    it('waits in place of Enable, and Check again goes on once it landed', async () => {
      mockCheckPending.mockResolvedValue('waiting');
      const view = await render(<Screen />);
      expect(view.getByText(WAITING)).toBeTruthy();
      expect(view.queryByText(title)).toBeNull();
      if (name === 'Chat') expect(view.getByText('send-disabled')).toBeTruthy();
      expect(mockFetchAllConversations).not.toHaveBeenCalled();

      await fireEvent.press(view.getByText('Check again'));
      expect(view.getByText(WAITING)).toBeTruthy();

      // It landed, so the check records it and the lookup after it finds it.
      mockCheckPending.mockImplementation(async (address: string) => {
        expect(address).toBe('ME');
        answers.ME = true;
        return 'registered';
      });
      await fireEvent.press(view.getByText('Check again'));
      expect(view.queryByText(WAITING)).toBeNull();
      expect(view.queryByText(title)).toBeNull();
      expect(
        view.getByText(name === 'Chat' ? 'send-enabled' : 'No messages yet')
      ).toBeTruthy();
      await view.unmount();
    });

    it('offers Enable again once it can no longer land', async () => {
      mockCheckPending.mockResolvedValueOnce('waiting');
      const view = await render(<Screen />);
      await fireEvent.press(view.getByText('Check again'));
      expect(view.queryByText(WAITING)).toBeNull();
      expect(enable(view)).toBeTruthy();
      await view.unmount();
    });

    it('lists messages, but sends none, when a newer key may still land', async () => {
      answers.ME = true;
      mockCheckPending.mockResolvedValue('waiting');
      const view = await render(<Screen />);
      expect(view.getByText(WAITING)).toBeTruthy();
      if (name === 'Chat') {
        expect(view.getByText('send-disabled')).toBeTruthy();
        expect(mockFetchMessages).toHaveBeenCalled();
      } else expect(mockFetchAllConversations).toHaveBeenCalled();
      expect(view.queryByText(title)).toBeNull();
      await view.unmount();
    });
  }
);

it('the Inbox prompt points to the review for the fee', async () => {
  answers.ME = false;
  const view = await render(<MessagesInboxScreen />);
  expect(
    view.getByText("You'll see the network fee before you sign.")
  ).toBeTruthy();
  expect(view.queryByText(/0\.001/)).toBeNull();
  await view.unmount();
});

describe('New Message', () => {
  it('neither alerts nor goes back when the check is unavailable', async () => {
    answers.ME = unavailable;
    const view = await render(<NewMessageScreen />);
    expect(mockRegistered).toHaveBeenCalledWith('ME');
    expect(Alert.alert).not.toHaveBeenCalled();
    expect(mockNavigation.goBack).not.toHaveBeenCalled();

    await fireEvent.press(view.getAllByText('Friend')[0]);
    expect(mockNavigation.replace).toHaveBeenCalledWith('Chat', {
      friendAddress: 'FRIEND',
      friendEnvoiName: 'Friend',
    });
    await view.unmount();
  });

  it('still alerts and goes back for a real "not registered"', async () => {
    answers.ME = false;
    const view = await render(<NewMessageScreen />);
    expect(Alert.alert).toHaveBeenCalledWith(
      'Messaging Not Enabled',
      expect.any(String),
      expect.any(Array)
    );
    const [, , buttons] = jest.mocked(Alert.alert).mock.calls[0];
    buttons?.[0].onPress?.();
    expect(mockNavigation.goBack).toHaveBeenCalledTimes(1);
    await view.unmount();
  });
});

describe('ink on a solid fill', () => {
  const { error, onError, primary, buttonText } = FILL_INK_THEME.colors;
  beforeEach(() => {
    mockTheme = FILL_INK_THEME;
  });

  it('draws the Chat banner icon and text in the ink for the error fill', async () => {
    answers.FRIEND = false;
    const view = await render(<ChatScreen />);
    const text = view.getByText(RED_BANNER);
    const banner = text.parent!;
    const [icon] = banner.queryAll((node) => node.type === 'Ionicons');

    expect(StyleSheet.flatten(banner.props.style).backgroundColor).toBe(error);
    expect(icon.props.color).toBe(onError);
    expect(StyleSheet.flatten(text.props.style).color).toBe(onError);
    await view.unmount();
  });

  it.each([
    ['Hide', false, error, onError],
    ['Unhide', true, primary, buttonText],
  ])(
    'draws the Inbox %s icon and label in the ink for its fill',
    async (action, hidden, fill, ink) => {
      await holdCachedThread();
      useMessagesStore.setState({
        hiddenThreads: new Set(hidden ? ['FRIEND'] : []),
        showHiddenThreads: hidden,
      });
      const view = await render(<MessagesInboxScreen />);
      const label = view.getByText(action);
      const button = label.parent!;
      const [icon] = button.queryAll((node) => node.type === 'Ionicons');

      expect(StyleSheet.flatten(button.props.style).backgroundColor).toBe(fill);
      expect(icon.props.color).toBe(ink);
      expect(StyleSheet.flatten(label.props.style).color).toBe(ink);
      await view.unmount();
      useMessagesStore.setState({
        hiddenThreads: new Set(),
        showHiddenThreads: false,
      });
    }
  );
});
