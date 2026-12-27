/**
 * Why a chat can't send, for either side, and what it offers. Both chat keys
 * are checked on every run, and the messages load whatever the checks do. The
 * composer, the bubbles and the notices are real; the store and the messaging
 * service are faked.
 */
import React from 'react';
import { Alert, Text as MockText, View as MockView } from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';
import ChatScreen from '../ChatScreen';
import { MessagingKeyUnavailableError } from '@/services/messaging/keyRegistry';
import {
  ChatKeyOutOfDateError,
  ChatKeyUncheckedError,
  type Message,
} from '@/services/messaging/types';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

let mockMe = 'ME';
const mockMessages: Message[] = [];
const mockStore = {
  failedLoads: {},
  get currentUserAddress() {
    return mockMe;
  },
  get threads() {
    return { FRIEND: { messages: mockMessages } };
  },
  fetchThreadMessages: jest.fn(),
  markThreadAsRead: jest.fn(),
  startPolling: jest.fn(() => jest.fn()),
  sendMessage: async () => {
    const message = { id: 'sent', status: 'pending' } as Message;
    mockMessages.push(message);
    await mockSend().catch((error: unknown) => {
      message.status = 'failed';
      throw error;
    });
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
  useNetworkFriends: () => [{ address: 'FRIEND', envoiName: 'Friend' }],
}));
jest.mock('@/store/walletStore', () => ({
  useActiveAccount: () => ({ id: mockMe, address: mockMe }),
}));
jest.mock('@/store/networkStore', () => ({
  useCurrentNetworkConfig: () => undefined,
}));
jest.mock('@/store/experimentalStore', () => ({
  useIsMessagingEnabled: () => true,
}));
let mockSigner: { status: string; canUseMessaging: boolean };
jest.mock('../useMessagingSigner', () => ({
  useMessagingSigner: () => mockSigner,
}));
const mockEnable = jest.fn();
jest.mock('../useChatKeyRegistration', () => ({
  useChatKeyRegistration: () => ({ start: mockEnable, isBusy: false }),
}));
jest.mock('@/components/network/NetworkSwitchPrompt', () => ({
  RouteNetworkGate: ({ children }: { children: React.ReactNode }) => children,
}));
const mockFee = jest.fn();
const mockSend = jest.fn();
const mockOwn = jest.fn();
const mockContact = jest.fn();
jest.mock('@/services/messaging', () => ({
  __esModule: true,
  default: {
    getMessageFee: () => mockFee(),
    getOwnChatKeyStatus: (address: string) => mockOwn(address),
  },
  readChatKeyState: (...args: unknown[]) => mockContact(...args),
}));
let mockFocused = true;
const mockNavigate = jest.fn();
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ navigate: mockNavigate, goBack: jest.fn() }),
  useRoute: () => ({ params: { friendAddress: 'FRIEND' } }),
  useFocusEffect: (callback: () => void) =>
    require('react').useEffect(
      () => (mockFocused ? callback() : undefined),
      [callback, mockFocused]
    ),
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn() }));
jest.mock('@/components/common/UniversalHeader', () => () => null);
jest.mock('@/components/common/BlurredContainer', () => ({
  BlurredContainer: ({ children }: { children: React.ReactNode }) => (
    <MockView>{children}</MockView>
  ),
}));
jest.mock('@/components/common/GlassButton', () => ({
  GlassButton: ({ label }: { label: string }) => <MockText>{label}</MockText>,
}));
jest.mock('@/components/social/MessagingInfoModal', () => () => null);
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));

type View = Awaited<ReturnType<typeof render>>;
const tap = (element: Parameters<typeof fireEvent.press>[0]) =>
  act(async () => void fireEvent.press(element));
const button = (view: View, name: string) => view.getByRole('button', { name });
const write = async (view: View, text: string) => {
  const input = view.getByPlaceholderText('Type a message...');
  await fireEvent.changeText(input, text);
  await tap(button(view, 'Send message'));
};
const canSend = (view: View) =>
  view.getByPlaceholderText('Type a message...').props.editable;
const own = (kind: string, isReadable = true) => ({ kind, isReadable });

const ENABLE = 'Enable Messaging';
const WAITING = 'Waiting for confirmation';
const OUT_OF_DATE = 'Your chat key is out of date. Update it to send messages.';
const NOT_HERE =
  "Your chat key isn't on this device. Update it to send messages.";
const UNAVAILABLE = "Couldn't Check Messaging";
const CONTACT_NONE = "Friend hasn't enabled encrypted messaging yet";
const CONTACT_OUT_OF_DATE = "Friend changed keys and hasn't updated chat yet.";
const UNCHECKED =
  "Friend's chat key can't be checked on this device, so messages can't be sent.";
const OWN_UNCHECKED =
  "Your chat key can't be checked on this device, so messages can't be sent.";
const ALL = [
  OWN_UNCHECKED,
  UNCHECKED,
  ENABLE,
  WAITING,
  OUT_OF_DATE,
  NOT_HERE,
  UNAVAILABLE,
  CONTACT_NONE,
  CONTACT_OUT_OF_DATE,
];
const shown = (view: View) =>
  ALL.filter((text) => view.queryAllByText(text).length > 0);
const down = new MessagingKeyUnavailableError();
const answer = (mock: jest.Mock, value: unknown) =>
  value instanceof Error
    ? mock.mockRejectedValue(value)
    : mock.mockResolvedValue(value);

beforeEach(() => {
  jest.clearAllMocks();
  mockMe = 'ME';
  mockFocused = true;
  mockSigner = { status: 'loaded', canUseMessaging: true };
  mockMessages.length = 0;
  mockFee.mockReset().mockResolvedValue({ fee: 1000n, minFee: 1000n });
  mockSend.mockReset();
  mockOwn.mockReset().mockResolvedValue(own('current'));
  mockContact.mockReset().mockResolvedValue({ kind: 'current' });
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

it.each<[string, unknown, unknown, string?]>([
  ['both are fine', own('current'), 'current', ''],
  ['both are v1-only', own('v1-only'), 'v1-only', ''],
  ['the sender has no key', own('none'), 'current', ENABLE],
  ['the sender waits', own('waiting'), 'current', WAITING],
  ['the sender is out of date', own('out-of-date'), 'current', OUT_OF_DATE],
  ["the sender's key is lost", own('current', false), 'current', NOT_HERE],
  ["the sender's v1 key is lost", own('v1-only', false), 'current', NOT_HERE],
  ['it is lost and old', own('out-of-date', false), 'current', NOT_HERE],
  ['the sender is not known', down, 'current', UNAVAILABLE],
  ['the contact has no key', own('current'), 'none', CONTACT_NONE],
  ['the contact cannot be checked', own('current'), 'unchecked', UNCHECKED],
  ['the contact is old', own('current'), 'out-of-date', CONTACT_OUT_OF_DATE],
  ['the contact is not known', own('current'), down, UNAVAILABLE],
  // The sender's own problem comes first.
  ['neither has a key', own('none'), 'none', ENABLE],
  ['both are out of date', own('out-of-date'), 'out-of-date', OUT_OF_DATE],
  ['only the sender is known', own('none'), down, ENABLE],
  ['only the contact is known', down, 'out-of-date', UNAVAILABLE],
])('when %s', async (_name, sender, contact, banner) => {
  answer(mockOwn, sender);
  answer(mockContact, contact instanceof Error ? contact : { kind: contact });
  mockMessages.push({
    id: 'old',
    content: 'old',
    direction: 'sent',
    status: 'failed',
  } as Message);
  const view = await render(<ChatScreen />);
  expect(shown(view)).toEqual(banner ? [banner] : []);
  expect(mockOwn).toHaveBeenCalledWith('ME');
  expect(mockContact).toHaveBeenCalledWith('FRIEND', { fresh: true });

  // Retry on a failed message goes with sending.
  expect(canSend(view)).toBe(!banner);
  if (banner === UNCHECKED)
    expect(
      view.queryByRole('button', { name: /Retry|Update|Enable/ })
    ).toBeNull();
  const retries = view.queryAllByLabelText('Retry sending message');
  expect(retries).toHaveLength(banner ? 0 : 1);
  expect(view.getByText(/^Failed to send/)).toHaveTextContent(
    banner ? 'Failed to send.' : 'Failed to send. Tap to retry.'
  );
});

it('Enable starts a registration, and Update opens the inbox', async () => {
  mockOwn.mockResolvedValueOnce(own('none'));
  const view = await render(<ChatScreen />);
  await tap(button(view, 'Enable'));
  expect(mockEnable).toHaveBeenCalledTimes(1);

  mockOwn.mockResolvedValueOnce(own('out-of-date'));
  const other = await render(<ChatScreen />);
  await tap(button(other, 'Update'));
  expect(mockNavigate.mock.calls).toEqual([
    ['MessagesInbox', undefined, { pop: true }],
  ]);
  expect(mockEnable).toHaveBeenCalledTimes(1);
});

it.each(['current', 'none'])(
  'stops, with no banner of its own, once the signer notice applies (%s)',
  async (kind) => {
    mockContact.mockResolvedValue({ kind });
    const view = await render(<ChatScreen />);
    expect(canSend(view)).toBe(kind === 'current');
    // As when the account is rekeyed to a Ledger while the chat is open.
    mockSigner = { status: 'loaded', canUseMessaging: false };
    await view.rerender(<ChatScreen />);
    expect(shown(view)).toEqual([]);
    expect(canSend(view)).toBe(false);
  }
);

it('what was found for one account says nothing about the next', async () => {
  const view = await render(<ChatScreen />);
  expect(canSend(view)).toBe(true);
  // Before the next check begins.
  mockFocused = false;
  mockMe = 'OTHER';
  await view.rerender(<ChatScreen />);
  expect(canSend(view)).toBe(false);
});

it('polls for the active account until the chat loses focus', async () => {
  const stop = jest.fn();
  mockStore.startPolling.mockReturnValueOnce(stop);
  const view = await render(<ChatScreen />);
  expect(mockStore.startPolling).toHaveBeenCalledWith('ME');
  expect(stop).not.toHaveBeenCalled();

  mockFocused = false;
  await view.rerender(<ChatScreen />);
  expect(stop).toHaveBeenCalledTimes(1);
  expect(mockStore.startPolling).toHaveBeenCalledTimes(1);
});

it('clears the draft when the active account changes', async () => {
  const view = await render(<ChatScreen />);
  const input = () => view.getByPlaceholderText('Type a message...');
  await fireEvent.changeText(input(), 'unsent');
  expect(input().props.value).toBe('unsent');

  mockMe = 'OTHER';
  await view.rerender(<ChatScreen />);
  expect(input().props.value).toBe('');
});

it('loads the messages, and sends none, while both checks hang', async () => {
  mockOwn.mockReturnValue(new Promise(() => {}));
  mockContact.mockReturnValue(new Promise(() => {}));
  const view = await render(<ChatScreen />);
  expect(mockStore.fetchThreadMessages).toHaveBeenCalledWith('ME', 'FRIEND');
  expect(mockStore.markThreadAsRead).toHaveBeenCalledWith('FRIEND', 'ME');
  expect(mockOwn).toHaveBeenCalledTimes(1);
  expect(mockContact).toHaveBeenCalledTimes(1);
  expect(shown(view)).toEqual([]);
  expect(canSend(view)).toBe(false);
});

it('a late answer for another account is not shown', async () => {
  const answers: Record<string, (status: unknown) => void> = {};
  mockOwn.mockImplementation(
    (address: string) => new Promise((done) => (answers[address] = done))
  );
  const view = await render(<ChatScreen />);
  mockMe = 'OTHER';
  await view.rerender(<ChatScreen />);
  await act(async () => answers.ME(own('current')));
  expect(canSend(view)).toBe(false);
  await act(async () => answers.OTHER(own('none')));
  expect(shown(view)).toEqual([ENABLE]);
});

describe('a send', () => {
  it.each([
    [
      'the contact is out of date',
      new ChatKeyOutOfDateError('recipient'),
      CONTACT_OUT_OF_DATE,
      "Friend changed keys and hasn't updated chat yet. Your message was not sent.",
    ],
    [
      'the sender is out of date',
      new ChatKeyOutOfDateError('sender'),
      OUT_OF_DATE,
      'Your chat key is out of date. Nothing was sent.',
    ],
    [
      'the contact cannot be checked',
      new ChatKeyUncheckedError('recipient'),
      UNCHECKED,
      "This contact's chat key can't be checked on this device. Nothing was sent.",
    ],
    [
      'the sender cannot be checked',
      new ChatKeyUncheckedError('sender'),
      OWN_UNCHECKED,
      "Your chat key can't be checked on this device. Nothing was sent.",
    ],
    ['a key is not known', down, UNAVAILABLE, down.message],
  ])(
    'that finds %s says so until the next check',
    async (_name, error, banner, alert) => {
      mockSend.mockRejectedValueOnce(error);
      const view = await render(<ChatScreen />);
      await write(view, 'hello');
      expect(shown(view)).toEqual([banner]);
      expect(canSend(view)).toBe(false);
      expect(mockMessages[0].status).toBe('failed');
      expect(Alert.alert).toHaveBeenCalledWith('Message Failed', alert);

      if (banner === UNAVAILABLE) await tap(button(view, 'Retry'));
      else {
        // As on coming back to the chat.
        mockSigner = { ...mockSigner, canUseMessaging: false };
        await view.rerender(<ChatScreen />);
        mockSigner = { ...mockSigner, canUseMessaging: true };
        await view.rerender(<ChatScreen />);
      }
      expect(shown(view)).toEqual([]);
      expect(canSend(view)).toBe(true);
    }
  );
});

describe('offline', () => {
  const retries = (view: View) =>
    view.queryAllByText(/^(Retry|Try again)$/).length;
  beforeEach(() => {
    mockFee.mockRejectedValue(new Error('offline'));
  });

  it('one Retry checks the keys and the fee again', async () => {
    mockOwn.mockRejectedValueOnce(down);
    mockContact.mockRejectedValueOnce(down);
    const view = await render(<ChatScreen />);
    expect(view.getByText("Couldn't check the message fee.")).toBeTruthy();
    expect(retries(view)).toBe(1);
    mockFee.mockResolvedValue({ fee: 1000n, minFee: 1000n });
    await tap(button(view, 'Retry'));
    expect(retries(view)).toBe(0);
    expect(canSend(view)).toBe(true);
  });

  it('there is one Retry when the signer is not known', async () => {
    mockSigner = { status: 'error', canUseMessaging: false };
    expect(retries(await render(<ChatScreen />))).toBe(1);
  });

  it('the fee has its own when only it is not known', async () => {
    const view = await render(<ChatScreen />);
    expect(button(view, 'Try again')).toBeTruthy();
    expect(retries(view)).toBe(1);
  });
});

it.each(['current', 'none'])(
  'shows the encryption label only with usable keys when the contact key is %s',
  async (kind) => {
    mockContact.mockResolvedValue({ kind });
    const view = await render(<ChatScreen />);
    expect(!!view.queryByText('Encrypted messages')).toBe(kind === 'current');
  }
);
