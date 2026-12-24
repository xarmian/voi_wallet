/**
 * What the inbox says about the account's own chat key, above conversations
 * that never wait for it, and the line it shows while a sync starts over. The
 * messages store and the registration hook are real. The messaging service,
 * the signing of the group and the wallet are stubs.
 */
import React from 'react';
import {
  ActionSheetIOS,
  Alert,
  StyleSheet,
  Text as MockText,
  View as MockView,
} from 'react-native';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { lightTheme as mockTheme } from '@/constants/themes';
import type { OwnChatKeyStatus } from '@/services/messaging/types';
import { mockThreadStorage } from '@/services/messaging/__tests__/mockThreadStorage';
import { useMessagesStore } from '@/store/messagesStore';
import { resetCoverForTests, setCovered } from '@/utils/lockCover';
import MessagesInboxScreen from '../MessagesInboxScreen';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

const mockStatus = jest.fn();
const mockRegistered = jest.fn();
const mockPrepare = jest.fn();
const mockFetchAll = jest.fn();
/** The registered chat keys this device has. */
let mockKeys = ['K'];
jest.mock('@/services/messaging', () => ({
  __esModule: true,
  default: {
    getOwnChatKeyStatus: (address: string) => mockStatus(address),
    isKeyRegistered: (address: string) => mockRegistered(address),
    prepareRegistration: (address: string) => mockPrepare(address),
    fetchAllConversations: (...args: unknown[]) => mockFetchAll(...args),
    getKeyRing: async () => ({
      current: { pk: mockKeys[0] },
      previous: mockKeys.slice(1).map((pk) => ({ pk })),
      registered: new Set(mockKeys),
      complete: true,
      revoked: false,
    }),
    clearKeyCache: () => {},
  },
  checkPendingRegistration: async () => 'none',
}));
jest.mock('@/services/secure/appLockState', () => ({
  AppLockSignal: { isUnlocked: () => true, subscribe: () => () => {} },
}));
const mockSign = jest.fn((_built: unknown) => true);
let mockSubmitting = false;
jest.mock('@/components/signing/useSignBuiltGroup', () => ({
  isGroupSendInFlight: () => false,
  useSignBuiltGroup: () => ({ sign: mockSign, submitting: mockSubmitting }),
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
const mockFocusListeners = new Set<() => void>();
let mockFocused = true;
const mockNavigation = { navigate: jest.fn(), isFocused: () => mockFocused };
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => mockNavigation,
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
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: mockTheme }),
}));
jest.mock(
  'react-native-gesture-handler/ReanimatedSwipeable',
  () =>
    function MockSwipeable({ children }: { children: React.ReactNode }) {
      return <MockView>{children}</MockView>;
    }
);
jest.mock('@/components/account/AccountAvatar', () => () => null);
jest.mock('@/components/account/AccountListModal', () => () => null);
jest.mock('@/components/common/UniversalHeader', () => () => null);
jest.mock('@/components/common/NFTBackground', () => ({
  NFTBackground: ({ children }: { children: React.ReactNode }) => (
    <MockView>{children}</MockView>
  ),
}));
jest.mock('@/components/common/GlassSurface', () => ({
  GlassSurface: ({
    children,
    noBlur,
  }: {
    children: React.ReactNode;
    noBlur?: boolean;
  }) => <MockView testID={noBlur ? 'no-blur' : 'blur'}>{children}</MockView>,
}));
/** Every button label rendered, after the account that was active. */
const mockButtons: string[] = [];
jest.mock('@/components/common/GlassButton', () => ({
  GlassButton: function MockGlassButton({
    label,
    onPress,
    disabled,
  }: {
    label: string;
    onPress: () => void;
    disabled?: boolean;
  }) {
    const { useActiveAccount } = require('@/store/walletStore');
    mockButtons.push(`${useActiveAccount().address}: ${label}`);
    return (
      <MockText
        accessibilityRole="button"
        accessibilityState={{ disabled: !!disabled }}
        // Without its promise, so a press doesn't wait for what it starts.
        onPress={() => {
          if (!disabled) void onPress();
        }}
      >
        {label}
      </MockText>
    );
  },
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));

const { useWalletStore } = jest.requireMock('@/store/walletStore');
const switchTo = (address: string) =>
  act(async () =>
    useWalletStore.setState(
      ({ wallet }: { wallet: { accounts: unknown[] } }) => ({
        wallet: { ...wallet, activeAccountId: address },
      })
    )
  );
const focus = (value: boolean) =>
  act(async () => {
    mockFocused = value;
    mockFocusListeners.forEach((listener) => listener());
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

type Registered = Extract<OwnChatKeyStatus, { isReadable: boolean }>;
const status = (
  kind: Registered['kind'],
  flags: Partial<Registered> = {}
): OwnChatKeyStatus => ({
  kind,
  isReadable: true,
  isRekeyed: false,
  authChanged: false,
  ...flags,
});

const V1_ONLY = 'Update your chat key';
const OUT_OF_DATE = 'Your chat key is out of date';
const NOT_HERE = "Your chat key isn't on this device";
const TITLES = [V1_ONLY, OUT_OF_DATE, NOT_HERE, 'Waiting for confirmation'];
const WORKS =
  "Your current key still works. The new one can be updated when this account's signing key changes.";
const WORKS_REKEYED =
  'Your current key still works. The new one comes from the key that signs for this account now.';
const BLOCKED =
  "You can't send messages until you update it, and contacts may not be able to write to you.";
const BLOCKED_HERE = "You can't send messages here until you update it.";
const ALL_DEVICES =
  "Update the app on all your devices first. Older versions can't read messages sent to the new key.";
const BEFORE_REKEY =
  'Chat still uses the key from before this account was rekeyed.';
const EARLIER_READABLE =
  'Anyone with the new signing key will be able to read your earlier messages too.';
const LOST = "Messages sent to the old key can't be read on this device.";
const UPDATE = 'Update chat key';
const CATCHING_UP = 'Catching up on your messages...';

const store = () => useMessagesStore.getState();
const threadOf = (content: string) => {
  const message = {
    id: content,
    threadId: 'FRIEND',
    direction: 'received' as const,
    content,
    timestamp: 1000,
    status: 'confirmed' as const,
    sourceId: 5,
  };
  return JSON.stringify({
    FRIEND: {
      friendAddress: 'FRIEND',
      messages: [message],
      lastMessage: message,
      lastMessageTimestamp: 1000,
      unreadCount: 0,
    },
  });
};
const saveSync = (keys: string[], address = 'ME') =>
  AsyncStorage.setItem(
    `@messages/sync/${address}`,
    JSON.stringify({ cursor: 5, keys, floor: 0 })
  );
const fetched = (over = {}) => ({
  conversations: new Map(),
  failed: [],
  confirmedIds: [],
  stop: 'complete',
  maxId: null,
  ...over,
});

/** The texts in `node`, in the order they are shown. */
const textsIn = (node: unknown): string[] =>
  typeof node === 'string'
    ? [node]
    : ((node as { children?: unknown[] } | null)?.children ?? []).flatMap(
        textsIn
      );
type View = Awaited<ReturnType<typeof render>>;
/** Everything above the conversations, in order. */
const shownAbove = (view: View) => {
  const texts = textsIn(view.toJSON());
  return texts.slice(0, texts.indexOf('FRIEND'));
};
const open = () => render(<MessagesInboxScreen />);

let hanging: ReturnType<typeof deferred<unknown>>[];
/** A fetch that is under way until the test settles it, or ends. */
function hang() {
  const fetching = deferred<unknown>();
  hanging.push(fetching);
  return fetching;
}

mockThreadStorage();

beforeEach(async () => {
  hanging = [];
  mockFocused = true;
  mockSubmitting = false;
  mockKeys = ['K'];
  mockStatus.mockReset().mockResolvedValue(status('current'));
  mockRegistered.mockReset().mockResolvedValue(true);
  mockPrepare.mockReset();
  mockSign.mockClear();
  mockFetchAll.mockReset().mockImplementation(async () => fetched());
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
  await switchTo('ME');
  await store().clearCache();
  await AsyncStorage.clear();
  await AsyncStorage.setItem('@messages/ME', threadOf('cached hello'));
  await AsyncStorage.setItem('@messages/OTHER', threadOf('other hello'));
  await saveSync(['K']);
  useMessagesStore.setState({ isInitialized: true, lastError: null });
});
afterEach(async () => {
  store().stopPolling();
  // The store has one sync per account, so none may outlive its test.
  await act(async () => hanging.forEach(({ resolve }) => resolve(fetched())));
  jest.restoreAllMocks();
});

it('does not render the inbox again when only the store error changes', async () => {
  const onRender = jest.fn();
  const view = await render(
    <React.Profiler id="inbox" onRender={onRender}>
      <MessagesInboxScreen />
    </React.Profiler>
  );
  expect(view.getByText('cached hello')).toBeTruthy();
  // The mount starts a sync that migrates and saves the cached history. Let
  // it finish so only the store change below can render.
  await waitFor(async () => {
    expect(store().isLoading).toBe(false);
    expect(await AsyncStorage.getItem('@messages/rows/ME/0')).toMatch(/^vmc1:/);
    expect(await AsyncStorage.getItem('@messages/ME')).toBeNull();
  });
  await act(async () => {});
  onRender.mockClear();
  await act(async () => useMessagesStore.setState({ lastError: 'offline' }));
  expect(onRender).not.toHaveBeenCalled();
  await act(async () => store().toggleShowHiddenThreads());
  expect(onRender).toHaveBeenCalled();
});

describe('the chat key card', () => {
  it.each<[string, OwnChatKeyStatus, string[]]>([
    ['a current key', status('current'), []],
    [
      'a current key on a rekeyed account',
      status('current', { isRekeyed: true }),
      [],
    ],
    ['no registration', { kind: 'none' }, []],
    [
      'a registration on its way',
      { kind: 'waiting' },
      ['Waiting for confirmation', 'Check again'],
    ],
    [
      'only the old registration',
      status('v1-only'),
      [V1_ONLY, WORKS, ALL_DEVICES, UPDATE],
    ],
    [
      'only the old registration, from before a rekey',
      status('v1-only', { isRekeyed: true, authChanged: true }),
      [
        V1_ONLY,
        WORKS_REKEYED,
        ALL_DEVICES,
        BEFORE_REKEY,
        EARLIER_READABLE,
        UPDATE,
      ],
    ],
    [
      'only an old registration that this device cannot read',
      status('v1-only', {
        isReadable: false,
        isRekeyed: true,
        authChanged: true,
      }),
      [NOT_HERE, BLOCKED_HERE, ALL_DEVICES, BEFORE_REKEY, LOST, UPDATE],
    ],
    [
      'a key that is out of date',
      status('out-of-date'),
      [OUT_OF_DATE, BLOCKED, ALL_DEVICES, UPDATE],
    ],
    [
      'a key from before the last rekey',
      status('out-of-date', { isRekeyed: true, authChanged: true }),
      [OUT_OF_DATE, BLOCKED, ALL_DEVICES, EARLIER_READABLE, UPDATE],
    ],
    [
      'an out-of-date key that this device cannot read',
      status('out-of-date', { isReadable: false, authChanged: true }),
      [NOT_HERE, BLOCKED_HERE, ALL_DEVICES, LOST, UPDATE],
    ],
    [
      'a current key that this device cannot read',
      status('current', { isReadable: false }),
      [NOT_HERE, BLOCKED_HERE, ALL_DEVICES, LOST, UPDATE],
    ],
  ])('for %s', async (_name, own, expected) => {
    mockStatus.mockResolvedValue(own);
    const view = await open();
    expect(view.getByText('cached hello')).toBeTruthy();
    expect(shownAbove(view)).toEqual(expected);
    // Nothing is published, or prepared, until it is asked for.
    expect(mockPrepare).not.toHaveBeenCalled();
  });

  it('leaves an account without a registration to the Enable prompt', async () => {
    mockRegistered.mockResolvedValue(false);
    mockStatus.mockResolvedValue(status('v1-only'));
    const view = await open();
    expect(view.getByText('Enable Encrypted Messaging')).toBeTruthy();
    for (const title of TITLES) expect(view.queryByText(title)).toBeNull();
  });

  it('is not there while the status is unknown, and the list, the sync and polling go on', async () => {
    const pending = deferred<OwnChatKeyStatus>();
    mockStatus.mockReturnValue(pending.promise);
    const view = await open();
    expect(view.getByText('cached hello')).toBeTruthy();
    expect(shownAbove(view)).toEqual([]);
    expect(mockFetchAll).toHaveBeenCalledTimes(1);
    expect(store().pollingInterval).not.toBeNull();

    await act(async () => pending.resolve(status('out-of-date')));
    expect(view.getByText(OUT_OF_DATE)).toBeTruthy();
  });

  it('is not there when the status cannot be read, and the next run tries again', async () => {
    mockStatus.mockRejectedValueOnce(new Error('down'));
    const view = await open();
    expect(shownAbove(view)).toEqual([]);
    expect(mockFetchAll).toHaveBeenCalledTimes(1);
    expect(store().pollingInterval).not.toBeNull();

    mockStatus.mockResolvedValue(status('out-of-date'));
    await focus(false);
    await focus(true);
    expect(view.getByText(OUT_OF_DATE)).toBeTruthy();

    // An earlier answer says nothing about a run that gets none.
    mockStatus.mockRejectedValueOnce(new Error('down'));
    await focus(false);
    await focus(true);
    expect(view.getByText('cached hello')).toBeTruthy();
    expect(shownAbove(view)).toEqual([]);
  });

  it('opens the review of the update, and is gone once the key is current', async () => {
    mockStatus.mockResolvedValue(status('out-of-date'));
    const built = { account: 'ME' };
    const preparing = deferred<unknown>();
    mockPrepare.mockReturnValue(preparing.promise);
    const view = await open();
    await fireEvent.press(view.getByText(UPDATE));
    expect(mockPrepare.mock.calls).toEqual([['ME']]);
    const busy = view.getByText('Preparing...');
    expect(busy.props.accessibilityState).toEqual({ disabled: true });

    await act(async () =>
      preparing.resolve({ kind: 'built', built, losesPrevious: false })
    );
    expect(mockSign.mock.calls).toEqual([[built]]);

    mockStatus.mockResolvedValue({ kind: 'waiting' });
    await focus(false);
    await focus(true);
    expect(shownAbove(view)).toEqual([
      'Waiting for confirmation',
      'Check again',
    ]);

    mockStatus.mockResolvedValue(status('current'));
    await fireEvent.press(view.getByText('Check again'));
    expect(view.getByText('cached hello')).toBeTruthy();
    expect(shownAbove(view)).toEqual([]);
  });

  it('asks about older messages that would be lost before the review', async () => {
    mockStatus.mockResolvedValue(status('out-of-date', { isReadable: false }));
    mockPrepare.mockResolvedValue({
      kind: 'built',
      built: { transactions: [], networkId: 'voi-mainnet' },
      losesPrevious: true,
    });
    const view = await open();
    await fireEvent.press(view.getByText(UPDATE));
    expect(jest.mocked(Alert.alert).mock.calls[0][0]).toBe('Older messages');
    expect(mockSign).not.toHaveBeenCalled();
  });

  it('is busy while a signed group is sent', async () => {
    mockSubmitting = true;
    mockStatus.mockResolvedValue(status('v1-only'));
    const view = await open();
    await fireEvent.press(view.getByText('Preparing...'));
    expect(mockPrepare).not.toHaveBeenCalled();
  });

  it('is only ever about the active account', async () => {
    const mine = deferred<OwnChatKeyStatus>();
    const others = deferred<OwnChatKeyStatus>();
    mockStatus.mockImplementation((address: string) =>
      address === 'ME' ? mine.promise : others.promise
    );
    const view = await open();
    await switchTo('OTHER');
    expect(view.getByText('other hello')).toBeTruthy();
    await act(async () => mine.resolve(status('out-of-date')));
    expect(view.queryByText(OUT_OF_DATE)).toBeNull();

    await act(async () => others.resolve(status('v1-only')));
    expect(view.getByText(V1_ONLY)).toBeTruthy();
    mockStatus.mockReturnValue(new Promise(() => {}));
    mockButtons.length = 0;
    await switchTo('ME');
    expect(view.getByText('cached hello')).toBeTruthy();
    expect(shownAbove(view)).toEqual([]);
    // Not for one frame either.
    expect(mockButtons).not.toContain(`ME: ${UPDATE}`);
  });

  it('keeps the answer of the last run', async () => {
    const earlier = deferred<OwnChatKeyStatus>();
    mockStatus.mockReturnValueOnce(earlier.promise);
    const view = await open();
    await focus(false);
    await focus(true);
    await act(async () => earlier.resolve(status('out-of-date')));
    expect(view.getByText('cached hello')).toBeTruthy();
    expect(shownAbove(view)).toEqual([]);
  });

  it('scrolls with the list, which can outgrow the screen when it is empty', async () => {
    mockStatus.mockResolvedValue(status('out-of-date'));
    await AsyncStorage.removeItem('@messages/ME');
    const view = await open();
    expect(view.getByText('No messages yet')).toBeTruthy();
    const card = view.getByText(OUT_OF_DATE);
    const around = [];
    for (let node = card.parent; node; node = node.parent) around.push(node);
    const list = around.find(({ type }) => type === 'RCTScrollView')!;
    const content = StyleSheet.flatten(list.props.contentContainerStyle);
    expect(content.flex).toBeUndefined();
    expect(content.flexGrow).toBe(1);
    // A blur view must not be mounted inside the list.
    expect(around.some(({ props }) => props.testID === 'no-blur')).toBe(true);
    expect(card.props.numberOfLines).toBeUndefined();
  });

  it('stays while the list is searched', async () => {
    mockStatus.mockResolvedValue(status('out-of-date'));
    const view = await open();
    const search = view.getByPlaceholderText('Search conversations');
    await fireEvent.changeText(search, 'nobody');
    expect(view.getByText('No conversations found')).toBeTruthy();
    expect(view.getByText(OUT_OF_DATE)).toBeTruthy();
    await fireEvent.changeText(search, 'FRIEND');
    expect(view.getByText('cached hello')).toBeTruthy();
  });
});

describe('the catching-up line', () => {
  it('shows while a sync starts over for a key that was gained, above the list', async () => {
    mockKeys = ['NEW', 'K'];
    const chunks = [hang(), hang()];
    mockFetchAll
      .mockReturnValueOnce(chunks[0].promise)
      .mockReturnValueOnce(chunks[1].promise);
    const view = await open();
    expect(view.getByText('cached hello')).toBeTruthy();
    expect(shownAbove(view)).toEqual([CATCHING_UP]);
    expect(mockFetchAll.mock.calls[0][3]).toBe(0);

    // The next part is still behind what was read before.
    await act(async () =>
      chunks[0].resolve(fetched({ stop: 'page-cap', maxId: 3 }))
    );
    expect(mockFetchAll.mock.calls[1][3]).toBe(3);
    expect(view.getByText(CATCHING_UP)).toBeTruthy();

    await act(async () => chunks[1].resolve(fetched({ maxId: 9 })));
    expect(view.queryByText(CATCHING_UP)).toBeNull();
    expect(store().syncState.cursor).toBe(9);
  });

  it('ends once the sync is past what was read before', async () => {
    mockKeys = ['NEW', 'K'];
    mockFetchAll
      .mockResolvedValueOnce(fetched({ stop: 'page-cap', maxId: 5 }))
      .mockReturnValueOnce(hang().promise);
    const view = await open();
    expect(mockFetchAll).toHaveBeenCalledTimes(2);
    expect(view.queryByText(CATCHING_UP)).toBeNull();
  });

  it('goes away when the sync fails', async () => {
    mockKeys = ['NEW', 'K'];
    const reading = hang();
    mockFetchAll.mockReturnValue(reading.promise);
    const view = await open();
    expect(view.getByText(CATCHING_UP)).toBeTruthy();
    await act(async () => reading.reject(new Error('down')));
    expect(view.queryByText(CATCHING_UP)).toBeNull();
    expect(view.getByText('cached hello')).toBeTruthy();
  });

  it.each([
    ['an ordinary sync', () => {}],
    [
      'the first sync of an account',
      () => AsyncStorage.multiRemove(['@messages/sync/ME', '@messages/ME']),
    ],
  ])('is not shown for %s', async (_name, prepare) => {
    await prepare();
    mockFetchAll.mockReturnValue(hang().promise);
    const view = await open();
    expect(mockFetchAll).toHaveBeenCalledTimes(1);
    expect(store().isLoading).toBe(true);
    expect(view.queryByText(CATCHING_UP)).toBeNull();
  });

  it('stands in for "No messages yet", and is not shown for another account', async () => {
    mockKeys = ['NEW', 'K'];
    await AsyncStorage.removeItem('@messages/ME');
    await saveSync(mockKeys, 'OTHER');
    mockFetchAll.mockReturnValue(hang().promise);
    const view = await open();
    expect(view.getByText(CATCHING_UP)).toBeTruthy();
    expect(view.queryByText('No messages yet')).toBeNull();
    // The inbox gets its answer, and the other account's sync has yet to start.
    const checking = hang();
    mockRegistered
      .mockResolvedValueOnce(true)
      .mockReturnValueOnce(checking.promise);
    await switchTo('OTHER');
    expect(view.getByText('other hello')).toBeTruthy();
    expect(view.queryByText(CATCHING_UP)).toBeNull();
  });
});

describe("a conversation's action sheet", () => {
  const cover = (next: boolean) => act(async () => setCovered(next));
  let show: jest.SpyInstance<
    void,
    Parameters<typeof ActionSheetIOS.showActionSheetWithOptions>
  >;
  let dismiss: jest.SpyInstance;
  const HIDE = 1;
  /** The person's choice reaching the callback of the `index`th sheet. */
  const choose = (button: number, index = 0) =>
    act(async () => show.mock.calls[index][1](button));
  const isHidden = () => store().hiddenThreads.has('FRIEND');
  async function openSheet() {
    const view = await open();
    await fireEvent(await view.findByText('cached hello'), 'longPress');
    expect(show).toHaveBeenCalledTimes(1);
    return view;
  }
  beforeEach(() => {
    show = jest
      .spyOn(ActionSheetIOS, 'showActionSheetWithOptions')
      .mockImplementation(() => {});
    dismiss = jest
      .spyOn(ActionSheetIOS, 'dismissActionSheet')
      .mockImplementation(() => {});
  });
  afterEach(() => resetCoverForTests());

  it('closes when the lock cover comes up, and a late choice hides nothing', async () => {
    await openSheet();
    expect(dismiss).not.toHaveBeenCalled();
    await cover(true);
    expect(dismiss).toHaveBeenCalledTimes(1);
    await choose(HIDE);
    expect(isHidden()).toBe(false);

    await cover(false);
    await cover(true);
    expect(dismiss).toHaveBeenCalledTimes(1);
  });

  it('is not closed when it was never opened, or was already answered', async () => {
    const view = await open();
    const row = await view.findByText('cached hello');
    await cover(true);
    await cover(false);
    expect(dismiss).not.toHaveBeenCalled();

    await fireEvent(row, 'longPress');
    await choose(0);
    await cover(true);
    await cover(false);
    expect(dismiss).not.toHaveBeenCalled();
    expect(isHidden()).toBe(false);
  });

  it('hides the conversation when chosen with no cover', async () => {
    await openSheet();
    await choose(HIDE);
    expect(isHidden()).toBe(true);
  });
});
