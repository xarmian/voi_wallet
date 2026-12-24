/**
 * What the chat shows for a send, with the real store and the real saved rows;
 * only the messaging service is faked. One tap makes one send, a message that
 * may have landed offers no Retry, and what was not sent says so.
 */
import React from 'react';
import { Alert, Text as MockText } from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import ChatScreen from '../ChatScreen';
import MessagingService from '@/services/messaging';
import { mockThreadStorage } from '@/services/messaging/__tests__/mockThreadStorage';
import type { Message, SendMessageRequest } from '@/services/messaging/types';
import { runWipeResets } from '@/services/wipe/gate';
import { useMessagesStore } from '@/store/messagesStore';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

let mockContactKey = 'current';

jest.mock('@/store/friendsStore', () => ({
  useNetworkFriends: () => [{ address: 'FRIEND', envoiName: 'Friend' }],
  useFriendsStore: { getState: () => ({ friends: [] }) },
  findFriendByAddress: () => undefined,
}));
let mockActive = 'ME';
const mockWalletState = () => ({
  wallet: {
    activeAccountId: mockActive,
    accounts: ['ME', 'OTHER'].map((address) => ({ id: address, address })),
  },
});
jest.mock('@/store/walletStore', () => ({
  // The chat stays that of ME, as while a switch is under way.
  useActiveAccount: () => ({ id: 'ME', address: 'ME' }),
  useWalletStore: Object.assign(
    (select: (state: ReturnType<typeof mockWalletState>) => unknown) =>
      select(mockWalletState()),
    { getState: () => mockWalletState() }
  ),
}));
jest.mock('@/store/experimentalStore', () => ({
  useIsMessagingEnabled: () => true,
}));
jest.mock('../useMessagingSigner', () => ({
  useMessagingSigner: () => ({
    status: 'ready',
    ready: true,
    retry: jest.fn(),
    isLedgerBacked: false,
    canUseMessaging: true,
  }),
}));
jest.mock('../useChatKeyRegistration', () => ({
  useChatKeyRegistration: () => ({ start: jest.fn(), isBusy: false }),
}));
jest.mock('../MessagingSignerNotice', () => ({
  MessagingSignerNotice: () => null,
}));
jest.mock('@/services/messaging', () => ({
  __esModule: true,
  default: {
    sendMessage: jest.fn(),
    clearKeyCache: jest.fn(),
    getMessageFee: async () => ({ fee: 1000n, minFee: 1000n }),
    getOwnChatKeyStatus: async () => ({ kind: 'current', isReadable: true }),
  },
  readChatKeyState: async () => ({ kind: mockContactKey }),
}));
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ navigate: jest.fn(), goBack: jest.fn() }),
  useRoute: () => ({ params: { friendAddress: 'FRIEND' } }),
  useFocusEffect: (callback: () => void) => {
    const React = require('react');
    React.useEffect(() => callback(), [callback]);
  },
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/utils/address', () => ({
  formatAddress: (address: string) => address,
}));
jest.mock('@/components/common/UniversalHeader', () => () => null);
jest.mock('@/components/social/MessagingInfoModal', () => () => null);
// What the composer is told: false gives it its text back.
const mockSendResults: unknown[] = [];
jest.mock('@/components/social/MessageInput', () => ({
  __esModule: true,
  default: ({ onSend }: { onSend: (content: string) => Promise<unknown> }) => (
    <MockText onPress={async () => mockSendResults.push(await onSend('hello'))}>
      send
    </MockText>
  ),
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('@/components/social/MessageBubble', () => ({
  __esModule: true,
  default: ({
    message,
    onRetry,
  }: {
    message: Message;
    onRetry: (m: unknown) => void;
  }) => (
    <MockText onPress={() => onRetry(message)}>
      {message.content}:{message.status}
    </MockText>
  ),
}));

const sendMessage = jest.mocked(MessagingService.sendMessage);
const store = useMessagesStore.getState;
mockThreadStorage();

type Options = Parameters<typeof MessagingService.sendMessage>[2];
let sent = 0;
/** The service: it hands over the signed message, and then says how it went. */
const answer =
  (
    status: Message['status'],
    submitted: Promise<unknown> = Promise.resolve()
  ) =>
  async (request: SendMessageRequest, _pin?: string, options?: Options) => {
    const id = `TX${++sent}`;
    const message: Message = {
      id,
      threadId: request.recipientAddress,
      direction: 'sent',
      content: request.content,
      timestamp: Date.now(),
      status: 'pending',
      lastValid: 100,
    };
    await options?.beforeSubmit?.(message);
    await submitted;
    if (status === 'failed') throw new Error('Transaction failed: overspend');
    return { txId: id, message: { ...message, status } };
  };
const switchTo = (address: string) =>
  act(async () => {
    mockActive = address;
    await store().loadCachedThreads(address);
  });

beforeEach(async () => {
  jest.clearAllMocks();
  mockContactKey = 'current';
  mockSendResults.length = 0;
  mockActive = 'ME';
  sent = 0;
  runWipeResets();
  await AsyncStorage.clear();
  await store().loadCachedThreads('ME');
  sendMessage.mockReset().mockImplementation(answer('confirmed'));
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});

type View = Awaited<ReturnType<typeof render>>;
const press = (view: View, ...texts: string[]) =>
  act(async () => {
    for (const text of texts) fireEvent.press(view.getByText(text));
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
async function withFailed() {
  sendMessage.mockImplementationOnce(answer('failed'));
  const view = await render(<ChatScreen />);
  await press(view, 'send');
  jest.mocked(Alert.alert).mockClear();
  sendMessage.mockClear();
  return view;
}

it('shows a send that may have landed as pending, with no Retry and no alert', async () => {
  sendMessage.mockImplementation(answer('pending'));
  const view = await render(<ChatScreen />);
  await press(view, 'send');
  expect(view.getByText('hello:pending')).toBeTruthy();
  expect(Alert.alert).not.toHaveBeenCalled();
  await press(view, 'hello:pending');
  expect(sendMessage).toHaveBeenCalledTimes(1);
});

it('shows a send that failed, says why, and Retry sends it', async () => {
  sendMessage.mockImplementationOnce(answer('failed'));
  const view = await render(<ChatScreen />);
  await press(view, 'send');
  expect(view.getByText('hello:failed')).toBeTruthy();
  expect(Alert.alert).toHaveBeenCalledWith(
    'Message Failed',
    'Transaction failed: overspend'
  );
  await press(view, 'hello:failed');
  expect(view.getByText('hello:confirmed')).toBeTruthy();
  expect(sendMessage).toHaveBeenCalledTimes(2);
});

it('shows no alert for a retry that fails again', async () => {
  const view = await withFailed();
  sendMessage.mockImplementation(answer('failed'));
  await press(view, 'hello:failed');
  expect(sendMessage).toHaveBeenCalledTimes(1);
  expect(view.getByText('hello:failed')).toBeTruthy();
  expect(Alert.alert).not.toHaveBeenCalled();
});

it.each([
  ['a new message', false],
  ['a retry', true],
])('says so when %s could not be saved', async (_, isRetry) => {
  const view = isRetry ? await withFailed() : await render(<ChatScreen />);
  const setItem = AsyncStorage.setItem as jest.Mock;
  const real = setItem.getMockImplementation()!;
  setItem.mockRejectedValue(new Error('full'));
  await press(view, isRetry ? 'hello:failed' : 'send');
  setItem.mockImplementation(real);
  expect(view.getByText('hello:failed')).toBeTruthy();
  expect(Alert.alert).toHaveBeenCalledTimes(1);
  expect(Alert.alert).toHaveBeenCalledWith(
    'Message Failed',
    'Your message could not be saved on this phone, so it was not sent. Try again.'
  );
});

it('sends nothing, new or again, while a chat key stops it', async () => {
  await withFailed();
  mockContactKey = 'out-of-date';
  const view = await render(<ChatScreen />);
  await press(view, 'send', 'hello:failed');
  expect(sendMessage).not.toHaveBeenCalled();
  expect(store().threads.FRIEND.messages).toHaveLength(1);
});

it('starts one send for two quick retries of the same failed row', async () => {
  const view = await withFailed();
  await press(view, 'hello:failed', 'hello:failed');
  expect(sendMessage).toHaveBeenCalledTimes(1);
  expect(view.getByText('hello:confirmed')).toBeTruthy();
});

it.each(['confirmed', 'pending', 'failed'] as const)(
  'a %s send that ends after a switch changes nothing for the other account',
  async (status) => {
    let end!: () => void;
    const submitted = new Promise<void>((resolve) => (end = resolve));
    sendMessage.mockImplementation(answer(status, submitted));
    const view = await render(<ChatScreen />);
    await press(view, 'send');
    await switchTo('OTHER');
    await act(async () => {
      end();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(store().currentUserAddress).toBe('OTHER');
    expect(store().threads).toEqual({});
    await switchTo('ME');
    expect(store().threads.FRIEND.messages.map((m) => m.status)).toEqual([
      status,
    ]);
  }
);

// Before the store holds the chat's account, a send loads it first.
it.each([
  ['during the cold-start load', true],
  ['with the account already held', false],
])('sends once on a double tap %s', async (_label, coldStart) => {
  if (coldStart) runWipeResets();
  const view = await render(<ChatScreen />);
  await press(view, 'send', 'send');
  expect(sendMessage).toHaveBeenCalledTimes(1);
  expect(store().threads.FRIEND.messages).toHaveLength(1);
  // Neither tap puts the text back, where it could be sent again.
  expect(mockSendResults).toEqual([undefined, undefined]);

  // The lock is released once the send settles.
  await press(view, 'send');
  expect(sendMessage).toHaveBeenCalledTimes(2);
});

it.each([
  ['can not adopt', () => (mockActive = 'OTHER')],
  [
    'can not load',
    () =>
      jest
        .mocked(AsyncStorage.getAllKeys)
        .mockRejectedValueOnce(new Error('bad cache')),
  ],
])(
  'refuses a send whose account the store %s, then releases the lock',
  async (_, arrange) => {
    const view = await render(<ChatScreen />);
    runWipeResets();
    arrange();
    await press(view, 'send');
    expect(sendMessage).not.toHaveBeenCalled();
    expect(store().threads).toEqual({});
    expect(jest.mocked(Alert.alert).mock.calls).toEqual([
      ['Error', 'Messages are still loading for this account. Try again.'],
    ]);
    expect(mockSendResults).toEqual([false]);

    mockActive = 'ME';
    await press(view, 'send');
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(mockSendResults).toEqual([false, undefined]);
  }
);
