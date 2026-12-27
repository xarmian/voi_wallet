/**
 * The fee a chat shows is the most a message can cost: it goes with each send
 * and retry, nothing is sent while it isn't known, and a higher one is shown
 * before anything is sent at it. The composer is the real one; the store and
 * the messaging service are faked.
 */
import React from 'react';
import { Alert, Text as MockText, View as MockView } from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';
import ChatScreen from '../ChatScreen';
import {
  MessageFeeChangedError,
  type Message,
  type MessageFeeQuote,
  type SendMessageRequest,
} from '@/services/messaging/types';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

let mockMe = 'ME';
let mockHeldAccount: string | undefined;
let mockFocused = true;
const mockMessages: Message[] = [];
const mockStore = {
  failedLoads: {},
  get currentUserAddress() {
    return mockHeldAccount ?? mockMe;
  },
  get threads() {
    return { FRIEND: { messages: mockMessages } };
  },
  fetchThreadMessages: jest.fn(),
  markThreadAsRead: jest.fn(),
  startPolling: jest.fn(() => jest.fn()),
  sendMessage: async (request: SendMessageRequest, retryId?: string) => {
    let row = mockMessages.find(({ id }) => id === retryId);
    if (!row) {
      row = { id: 'sent', content: request.content } as Message;
      mockMessages.push(row);
    }
    row.status = 'pending';
    try {
      await mockSendMessage(request);
    } catch (error) {
      row.status = 'failed';
      throw error;
    }
  },
};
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
jest.mock('@/store/walletStore', () => ({
  useActiveAccount: () => ({ id: mockMe, address: mockMe }),
  useWalletStore: { getState: () => ({}) },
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
const mockGetMessageFee = jest.fn();
const mockSendMessage = jest.fn();
jest.mock('@/services/messaging', () => ({
  __esModule: true,
  default: {
    getMessageFee: (address: string) => mockGetMessageFee(address),
    getOwnChatKeyStatus: async () => ({ kind: 'current', isReadable: true }),
  },
  readChatKeyState: async () => ({ kind: 'current' }),
}));
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ goBack: jest.fn() }),
  useRoute: () => ({ params: { friendAddress: 'FRIEND' } }),
  useFocusEffect: (callback: () => void) => {
    const React = require('react');
    React.useEffect(() => (mockFocused ? callback() : undefined), [callback]);
  },
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/utils/address', () => ({
  formatAddress: (address: string) => address,
}));
jest.mock('@/components/common/UniversalHeader', () => () => null);
jest.mock('@/components/common/BlurredContainer', () => ({
  BlurredContainer: ({ children }: { children: React.ReactNode }) => (
    <MockView>{children}</MockView>
  ),
}));
jest.mock('@/components/social/MessagingInfoModal', () => () => null);
jest.mock('@/components/social/MessageBubble', () => ({
  __esModule: true,
  default: ({
    message,
    onRetry,
  }: {
    message: Message;
    onRetry: (m: Message) => void;
  }) => (
    <MockText onPress={() => onRetry(message)}>
      {message.content}:{message.status}
    </MockText>
  ),
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));

type View = Awaited<ReturnType<typeof render>>;
const input = (view: View) => view.getByPlaceholderText('Type a message...');
const sendButton = (view: View) =>
  view.getByRole('button', { name: 'Send message' });
/** Doesn't wait for the send it starts. */
const tap = (element: Parameters<typeof fireEvent.press>[0]) =>
  act(async () => {
    fireEvent.press(element);
  });
async function write(view: View, text: string) {
  await fireEvent.changeText(input(view), text);
  await tap(sendButton(view));
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

beforeEach(() => {
  mockMe = 'ME';
  mockHeldAccount = undefined;
  mockFocused = true;
  mockMessages.length = 0;
  mockGetMessageFee
    .mockReset()
    .mockResolvedValue({ fee: 3000n, minFee: 1000n });
  mockSendMessage.mockReset().mockResolvedValue(undefined);
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

it('sends with the fee it shows', async () => {
  const view = await render(<ChatScreen />);
  expect(mockGetMessageFee).toHaveBeenCalledWith('ME');
  expect(view.getByText('Each message costs 0.003 VOI')).toBeTruthy();

  await write(view, 'hello');
  expect(mockSendMessage.mock.calls).toEqual([
    [
      {
        senderAddress: 'ME',
        recipientAddress: 'FRIEND',
        content: 'hello',
        maxFee: 3000n,
      },
    ],
  ]);
});

it('shows and sends the full fee for a 420-byte draft', async () => {
  const view = await render(<ChatScreen />);
  const content = 'é'.repeat(210);
  await fireEvent.changeText(input(view), content);
  expect(view.getByText('This message costs 0.003001 VOI')).toBeTruthy();
  await tap(sendButton(view));
  expect(mockSendMessage).toHaveBeenCalledWith(
    expect.objectContaining({ content, maxFee: 3001n })
  );
});

it('retries a long message at the new fee without adding its surcharge twice', async () => {
  mockSendMessage.mockRejectedValueOnce(new MessageFeeChangedError(4533n));
  const view = await render(<ChatScreen />);
  const content = 'x'.repeat(600);
  await write(view, content);
  expect(mockSendMessage).toHaveBeenCalledWith(
    expect.objectContaining({ content, maxFee: 3033n })
  );
  expect(Alert.alert).toHaveBeenCalledWith(
    'Message Fee Changed',
    'This message now costs 0.004533 VOI. Your message was not sent. Tap it to retry at this fee.'
  );
  expect(view.getByText('Each message costs 0.0045 VOI')).toBeTruthy();
  await tap(view.getByText(`${content}:failed`));
  expect(mockSendMessage).toHaveBeenLastCalledWith(
    expect.objectContaining({ content, maxFee: 4533n })
  );
});

it('shows a higher fee without sending, and Retry sends with it', async () => {
  mockSendMessage.mockRejectedValueOnce(new MessageFeeChangedError(4500n));
  const view = await render(<ChatScreen />);
  await write(view, 'hello');

  expect(view.getByText('Each message costs 0.0045 VOI')).toBeTruthy();
  expect(view.getByText('hello:failed')).toBeTruthy();
  expect(Alert.alert).toHaveBeenCalledTimes(1);
  expect(Alert.alert).toHaveBeenCalledWith(
    'Message Fee Changed',
    'Each message now costs 0.0045 VOI. Your message was not sent. Tap it to retry at this fee.'
  );
  expect(mockSendMessage).toHaveBeenCalledTimes(1);

  // A retry that meets a higher fee again says so too.
  mockSendMessage.mockRejectedValueOnce(new MessageFeeChangedError(5000n));
  for (const maxFee of [4500n, 5000n]) {
    await tap(view.getByText('hello:failed'));
    expect(mockSendMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({ content: 'hello', maxFee })
    );
  }
  expect(mockSendMessage).toHaveBeenCalledTimes(3);
  expect(Alert.alert).toHaveBeenCalledTimes(2);
});

it('sends nothing while the fee is not known, and keeps the text', async () => {
  const fee = deferred<MessageFeeQuote>();
  mockGetMessageFee.mockReturnValueOnce(fee.promise);
  mockMessages.push({
    id: 'old',
    content: 'old',
    status: 'failed',
  } as Message);
  const view = await render(<ChatScreen />);
  expect(view.getByText('Checking the message fee...')).toBeTruthy();
  expect(view.queryByText(/Each message costs/)).toBeNull();

  await write(view, 'hello');
  await tap(view.getByText('old:failed'));
  expect(mockSendMessage).not.toHaveBeenCalled();
  expect(mockMessages).toHaveLength(1);
  expect(input(view).props.value).toBe('hello');

  await act(async () => fee.resolve({ fee: 3000n, minFee: 1000n }));
  await tap(sendButton(view));
  expect(mockSendMessage).toHaveBeenCalledTimes(1);
});

it('offers to try again when the fee could not be read', async () => {
  mockGetMessageFee.mockRejectedValueOnce(new Error('offline'));
  const view = await render(<ChatScreen />);
  expect(view.getByText("Couldn't check the message fee.")).toBeTruthy();
  await write(view, 'hello');
  expect(mockSendMessage).not.toHaveBeenCalled();

  await tap(view.getByRole('button', { name: 'Try again' }));
  expect(view.getByText('Each message costs 0.003 VOI')).toBeTruthy();
  expect(input(view).props.value).toBe('hello');
  await tap(sendButton(view));
  expect(mockSendMessage).toHaveBeenCalledTimes(1);
});

describe('after a switch to another account', () => {
  const switchTo = async (view: View, address: string) => {
    mockMe = address;
    await view.rerender(<ChatScreen />);
  };

  it('a late answer for the one before is not shown', async () => {
    const [first, second] = [
      deferred<MessageFeeQuote>(),
      deferred<MessageFeeQuote>(),
    ];
    mockGetMessageFee.mockImplementation((address: string) =>
      address === 'ME' ? first.promise : second.promise
    );
    const view = await render(<ChatScreen />);
    await switchTo(view, 'OTHER');
    expect(view.getByText('Checking the message fee...')).toBeTruthy();
    await act(async () => second.resolve({ fee: 1000n, minFee: 1000n }));
    await act(async () => first.resolve({ fee: 9000n, minFee: 1000n }));
    expect(view.getByText('Each message costs 0.001 VOI')).toBeTruthy();
  });

  it('a refusal for the one before does not change the fee', async () => {
    const sent = deferred<void>();
    mockSendMessage.mockImplementationOnce(async () => {
      await sent.promise;
      throw new MessageFeeChangedError(9000n);
    });
    const view = await render(<ChatScreen />);
    await write(view, 'hello');
    // The store can be behind the active account.
    mockHeldAccount = 'ME';
    await switchTo(view, 'OTHER');
    await act(async () => sent.resolve());
    expect(view.getByText('hello:failed')).toBeTruthy();
    expect(view.getByText('Each message costs 0.003 VOI')).toBeTruthy();
  });

  it('a refusal says nothing of Retry once the store holds the next', async () => {
    const sent = deferred<void>();
    mockSendMessage.mockImplementationOnce(async () => {
      await sent.promise;
      throw new MessageFeeChangedError(9000n);
    });
    const view = await render(<ChatScreen />);
    await write(view, 'hello');
    await switchTo(view, 'OTHER');
    await act(async () => sent.resolve());
    expect(Alert.alert).toHaveBeenCalledTimes(1);
    expect(Alert.alert).toHaveBeenCalledWith(
      'Message Failed',
      'The network fee changed. Nothing was sent.'
    );
  });

  it('the fee of the one before is gone before the next is read', async () => {
    const view = await render(<ChatScreen />);
    mockFocused = false;
    await switchTo(view, 'OTHER');
    expect(view.getByText('Checking the message fee...')).toBeTruthy();
  });
});
