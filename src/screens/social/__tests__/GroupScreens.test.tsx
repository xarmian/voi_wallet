import React from 'react';
import GroupChatScreen from '../GroupChatScreen';
import GroupInviteScreen from '../GroupInviteScreen';
import GroupInfoScreen from '../GroupInfoScreen';
import MessagesInboxScreen from '../MessagesInboxScreen';
import { Alert } from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { ThemeProvider } from '@/contexts/ThemeContext';
import { useWalletStore } from '@/store/walletStore';
import { useFriendsStore } from '@/store/friendsStore';
import { useNetworkStore } from '@/store/networkStore';
import { useExperimentalStore } from '@/store/experimentalStore';
import { useGroupsStore, type GroupRow } from '@/store/groupsStore';
import { useMessagesStore } from '@/store/messagesStore';
import { AccountType, type Wallet } from '@/types/wallet';
import { pendingJoins, joinId } from '@/services/messaging/groups/session';
import { AppLockSignal } from '@/services/secure/appLockState';
import { messagingNetworkId } from '@/services/messaging/messagingNetwork';
import {
  GroupKeyPendingError,
  GroupMemberUncheckedError,
} from '@/services/messaging/groups/types';
import { MessageFeeChangedError } from '@/services/messaging/types';
import { TransactionMaybeSubmittedError } from '@/types/network';
import { toUnsettledTransactionAlert } from '@/utils/errorMapping';
import type { LocalGroup } from '@/services/messaging/groups/storage';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('@gorhom/bottom-sheet', () => ({ BottomSheetModal: () => null }));
jest.mock('react-native-reanimated', () =>
  require('react-native-reanimated/mock')
);
jest.mock(
  'react-native-gesture-handler/ReanimatedSwipeable',
  () => require('react-native').View
);
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
const mockNav = {
  navigate: jest.fn(),
  replace: jest.fn(),
  goBack: jest.fn(),
  isFocused: () => true,
};
let mockAddress = 'G';
jest.mock('@react-navigation/native', () => ({
  ...jest.requireActual('@react-navigation/native'),
  useRoute: () => ({ params: { groupAddress: mockAddress } }),
  useNavigation: () => mockNav,
  useFocusEffect: (effect: () => void) =>
    require('react').useEffect(effect, [effect]),
}));
jest.mock('@/services/secure/AccountSecureStorage', () => ({
  AccountSecureStorage: { probeSecretPresenceStrict: async () => true },
}));
let mockFalcon = false;
jest.mock('@/services/secure/keyManager', () => ({
  SecureKeyManager: {
    resolveSigningRoute: async (signingAddress: string) => ({
      kind: mockFalcon ? 'falcon' : 'standard',
      signingAccountId: 'me',
      signingAddress,
    }),
  },
}));
const mockRekey = jest.fn();
jest.mock('@/services/network', () => ({
  NetworkService: {
    getInstance: () => ({
      getAccountRekeyInfo: (address: string) => mockRekey(address),
    }),
  },
}));
let mockOffline = false;
jest.mock('@/services/network/offline', () => ({
  shouldSkipForOffline: () => mockOffline,
}));
const mockNames = jest.fn();
jest.mock('@/services/envoi', () => ({
  getEnvoi: () => ({
    getNames: mockNames,
    getAvatarUrl: async () => null,
    getName: async () => null,
  }),
}));
const mockOwn = jest.fn();
jest.mock('@/services/messaging', () => ({
  __esModule: true,
  default: {
    isKeyRegistered: async () => true,
    getKeyRing: async (accountAddress: string) => ({
      accountAddress,
      complete: true,
      current: { pk: 'test' },
      previous: [],
      registered: new Set(),
    }),
    getOwnChatKeyStatus: () => mockOwn(),
    fetchAllConversations: async () => ({
      conversations: new Map(),
      failed: [],
      confirmedIds: [],
      stop: 'complete',
      maxId: null,
    }),
    clearKeyCache: () => {},
  },
  checkPendingRegistration: async () => 'none',
}));
let mockLocal: Record<string, LocalGroup>;
let mockBlocked: string[];
jest.mock('@/services/messaging/groups/storage', () => ({
  readAccountGroups: async () => ({ groups: mockLocal }),
  updateAccountGroups: async (_: string, edit: (data: unknown) => void) => {
    const data = { groups: mockLocal };
    edit(data);
    return data;
  },
  readBlocked: async () => mockBlocked,
  saveBlocked: async (value: string[]) => {
    mockBlocked = value;
  },
}));
const mockService = {
  syncGroup: jest.fn(),
  syncAccount: jest.fn(),
  prepareSend: jest.fn(),
  sendGroupMessage: jest.fn(),
  joinGroup: jest.fn(),
  openInvite: jest.fn(),
};
jest.mock('@/services/messaging/groups', () => ({
  get GroupService() {
    return mockService;
  },
}));

const members = ['ME', 'A', 'B'].map((account) => ({
  account,
  signer: account,
}));
function note(round: number, sender = 'A') {
  return { sender, round, intra: 0, txId: 'tx' + round, time: round * 1000 };
}
let name: string;
function live(receiver: string) {
  const create = {
    list: {
      name: receiver === 'I' && name === 'Garden' ? 'Picnic' : name,
      threshold: 2,
      members,
    },
    note: { ...note(1), receiver },
    kind: 'closed',
  };
  return {
    create,
    keys: [create],
    messages: [{ text: 'Welcome', note: note(3) }],
    accepts: [],
    unreadable: [],
    newest: note(3),
  };
}
const group = () => useGroupsStore.getState().groups.G;
async function patch(data: Partial<GroupRow>) {
  await act(async () => {
    useGroupsStore.setState({ groups: { G: { ...group(), ...data } } });
  });
}
const screens = {
  invite: GroupInviteScreen,
  chat: GroupChatScreen,
  info: GroupInfoScreen,
  inbox: MessagesInboxScreen,
};
async function mount(which: keyof typeof screens) {
  mockAddress = which === 'invite' ? 'I' : 'G';
  const Screen = screens[which];
  return render(
    <SafeAreaProvider
      initialMetrics={{
        frame: { x: 0, y: 0, width: 375, height: 800 },
        insets: { top: 0, bottom: 0, left: 0, right: 0 },
      }}
    >
      <ThemeProvider>
        <Screen />
      </ThemeProvider>
    </SafeAreaProvider>
  );
}
beforeEach(() => {
  mockOffline = false;
  mockFalcon = false;
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  AppLockSignal.setUnlocked(true);
  useNetworkStore.setState({ currentNetwork: messagingNetworkId() });
  useExperimentalStore.setState({ messagingEnabled: true });
  useWalletStore.setState({
    wallet: {
      accounts: [
        { address: 'ME', label: 'Main', type: AccountType.STANDARD, id: 'me' },
      ],
      activeAccountId: 'me',
    } as Wallet,
  });
  useFriendsStore.setState({
    isInitialized: true,
    friends: [
      {
        address: 'A',
        envoiName: 'Alice',
        id: '1',
        addedAt: 0,
        isFavorite: false,
        profileLastUpdated: 0,
      },
    ],
  });
  useMessagesStore.setState({
    isInitialized: true,
    currentUserAddress: 'ME',
    threads: {},
    showHiddenThreads: false,
    hiddenThreads: new Set(),
  });
  mockRekey.mockResolvedValue({ isRekeyed: false });
  mockOwn.mockResolvedValue({ kind: 'current', isReadable: true });
  mockNames.mockResolvedValue(new Map([['B', { name: 'Bob' }]]));
  name = 'Garden';
  mockLocal = {
    G: { creator: 'A', createRound: 1, state: 'joined', readTo: note(1) },
    I: { creator: 'A', state: 'invited', createRound: 2 },
  };
  mockBlocked = [];
  mockService.syncGroup.mockImplementation(async () => live('G'));
  mockService.syncAccount.mockImplementation(async (_, options) => {
    for (const [id, entry] of Object.entries(mockLocal)) {
      if (entry.state === 'joined') options.onGroup(live(id), entry);
      else if (entry.creator === 'A' || options.includeUnknown)
        options.onInvite(live(id));
    }
    return { account: { groups: mockLocal }, failed: [] };
  });
  mockService.prepareSend.mockResolvedValue({
    needsUpdate: false,
    total: 1000n,
    changed: [],
  });
  mockService.openInvite.mockImplementation(async (_, id, onOpen) => {
    onOpen(live(id));
    return { kind: 'allowed', changed: ['B'], fee: 1000n };
  });
  mockService.joinGroup.mockResolvedValue({ confirmed: true });
  mockService.sendGroupMessage.mockResolvedValue({
    confirmed: true,
    txId: 'sent',
  });
});
afterEach(async () => {
  await act(async () => {
    AppLockSignal.setUnlocked(false);
    useMessagesStore.getState().stopPolling();
  });
  jest.restoreAllMocks();
});

const cannot =
  "This invite can't be opened on this device. It was made for a chat key that isn't here.";
const own =
  "Your account's signing key has changed since this invite, so it can't approve for this group. Ask Alice to create it again.";
it.each([
  [{ kind: 'cannotOpen' }, cannot],
  [
    { kind: 'rejected', reason: 'creator-changed' },
    "Alice's signing key has changed since this invite, so it can't be confirmed. Ask Alice to create the group again.",
  ],
  [{ kind: 'rejected', reason: 'own-changed' }, own],
  [
    { kind: 'rejected', reason: 'unproven', account: 'B' },
    "This group lists a key for Bob that isn't theirs, so you can't join it.",
  ],
  [{ kind: 'rejected', reason: 'wrap' }, cannot],
  [
    { kind: 'retry' },
    "Couldn't check this invite. Check your connection and try again.",
  ],
] as const)('invite %j shows only safe actions', async (result, copy) => {
  mockService.openInvite.mockResolvedValueOnce(result);
  const v = await mount('invite');
  expect(v.getByText(copy)).toBeTruthy();
  expect(v.queryByLabelText('Join')).toBeNull();
  expect(v.getByLabelText('Ignore')).toBeTruthy();
  expect(v.getByLabelText('Block Alice')).toBeTruthy();
  if (result.kind === 'retry') {
    await fireEvent.press(v.getByLabelText('Retry'));
    expect(v.getByLabelText('Join')).toBeTruthy();
  }
});
it('warns about strangers and confirms before blocking', async () => {
  mockLocal.I.creator = 'B';
  const v = await mount('invite');
  expect(
    v.getByText("You don't know this account. Check who it is before you join.")
  ).toBeTruthy();
  await fireEvent.press(v.getByLabelText('Block Bob'));
  expect(mockBlocked).toEqual([]);
  const [title, body, buttons] = jest.mocked(Alert.alert).mock.calls[0];
  expect([title, body].join(' ')).toBe(
    "Block Bob? You won't see group invites from this account again. They aren't told, and you can still message each other."
  );
  await act(async () => {
    buttons!.find((b) => b.style === 'destructive')!.onPress!();
  });
  expect(mockBlocked).toEqual(['B']);
});
it('shows the member list and price, joins once and waits without a second Join', async () => {
  let finish!: (result: unknown) => void;
  mockService.joinGroup.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    })
  );
  const v = await mount('invite');
  for (const text of [
    'Alice invited you to Picnic',
    '2 of 3 people must approve',
    'Changed signing key',
    'Bob',
    "If you join, your account's key is one of the 3 that can approve for this group. Joining costs 0.001 VOI.",
  ])
    expect(v.getByText(text)).toBeTruthy();
  const button = v.getByLabelText('Join');
  await act(async () => {
    await fireEvent.press(button);
    await fireEvent.press(button);
  });
  expect(mockService.joinGroup.mock.calls).toEqual([
    ['ME', 'I', 1000n, undefined],
  ]);
  expect(v.getByText('Joining...')).toBeTruthy();
  await act(async () => finish({ confirmed: false }));
  expect(v.getByText('Waiting for confirmation')).toBeTruthy();
  expect(v.queryByLabelText('Join')).toBeNull();
});
it('gives the reason when a join payment fails', async () => {
  const message = 'Transaction failed: Insufficient VOI balance';
  mockService.joinGroup.mockRejectedValueOnce(
    new Error(message, { cause: new Error('Insufficient VOI balance') })
  );
  const v = await mount('invite');
  await fireEvent.press(v.getByLabelText('Join'));
  expect(Alert.alert).toHaveBeenCalledWith('Group invite', message);
});
it('requires another Join press at the higher price', async () => {
  mockService.joinGroup.mockRejectedValueOnce(
    new MessageFeeChangedError(2500n)
  );
  mockService.openInvite.mockResolvedValueOnce({
    kind: 'allowed',
    fee: 1000n,
    changed: [],
  });
  const v = await mount('invite');
  await fireEvent.press(v.getByLabelText('Join'));
  expect(v.getByText(/Joining costs 0.0025 VOI/)).toBeTruthy();
  expect(mockService.joinGroup).toHaveBeenCalledTimes(1);
  await fireEvent.press(v.getByLabelText('Join'));
  expect(mockService.joinGroup.mock.calls[1][2]).toBe(2500n);
  expect(mockNav.replace).toHaveBeenCalledWith('GroupChat', {
    groupAddress: 'I',
  });
});
it.each([
  [false, [], 'Each message costs 0.002 VOI'],
  [true, ['A'], 'This message costs 0.002 VOI, because Alice changed keys.'],
  [
    true,
    ['A', 'B'],
    'This message costs 0.002 VOI, because 2 people changed keys.',
  ],
  [
    true,
    [],
    "This message costs 0.002 VOI, because the group's key needs an update.",
  ],
] as const)(
  'quotes once for %s %j, then again on key or exclusion changes',
  async (needsUpdate, changed, copy) => {
    mockService.prepareSend.mockResolvedValue({
      needsUpdate,
      changed,
      total: 2000n,
    });
    const v = await mount('chat');
    expect(v.getByText(copy)).toBeTruthy();
    const count = mockService.prepareSend.mock.calls.length;
    await fireEvent.changeText(
      v.getByPlaceholderText('Type a message...'),
      'hello'
    );
    expect(mockService.prepareSend).toHaveBeenCalledTimes(count);
    await patch({ keyChanges: [{ ...note(6), changed: ['A'] }] });
    expect(mockService.prepareSend).toHaveBeenCalledTimes(count + 1);
    await patch({ leftOut: ['B'] });
    expect(mockService.prepareSend).toHaveBeenCalledTimes(count + 2);
    expect(
      v.getByText(
        "Bob changed keys and hasn't updated chat yet. They can't read new messages until they do."
      )
    ).toBeTruthy();
  }
);
it('keeps the failed text and retries only after another press at the changed fee', async () => {
  const error = new MessageFeeChangedError(4500n);
  error.message =
    'The group key was updated, but the message fee changed. Your message was not sent.';
  mockService.sendGroupMessage.mockRejectedValueOnce(error);
  const v = await mount('chat');
  await fireEvent.changeText(
    v.getByPlaceholderText('Type a message...'),
    'hello'
  );
  const button = v.getByLabelText('Send message');
  await act(async () => {
    await fireEvent.press(button);
    await fireEvent.press(button);
  });
  expect(Alert.alert).toHaveBeenCalledWith(
    'Message Fee Changed',
    expect.stringContaining(error.message)
  );
  expect(v.getByText(/0.0045 VOI/)).toBeTruthy();
  expect(v.getByText('hello')).toBeTruthy();
  expect(v.queryByDisplayValue('hello')).toBeNull();
  expect(mockService.sendGroupMessage).toHaveBeenCalledTimes(1);
  const id = group().outgoing[0].id;
  await fireEvent.press(v.getByLabelText('Retry sending message'));
  expect(
    mockService.sendGroupMessage.mock.calls.map((c) => c.slice(0, 4))
  ).toEqual([
    ['ME', 'G', 'hello', 1000n],
    ['ME', 'G', 'hello', 4500n],
  ]);
  expect(group().outgoing.map((m) => m.id)).toEqual([id]);
});
it('sorts events, names senders, groups only adjacent misses and marks truncated history', async () => {
  const v = await mount('chat');
  await patch({
    olderDropped: true,
    unknown: true,
    unreadable: [note(2), note(4), note(5)],
    joins: [note(6, 'B')],
    keyChanges: [{ ...note(7), changed: ['B'] }],
  });
  expect(v.getByText('Alice')).toBeTruthy();
  expect(v.getByText('Alice created the group')).toBeTruthy();
  expect(v.getByText('Bob joined')).toBeTruthy();
  expect(
    v.getByText('Bob changed keys. New messages are sealed with a new key.')
  ).toBeTruthy();
  expect(v.getByText('Update the app to see this.')).toBeTruthy();
  expect(
    v.getByText("Older messages aren't kept on this device.")
  ).toBeTruthy();
  expect(v.getAllByText(/can't be read on this device/)).toHaveLength(2);
  expect(v.getByText("2 messages can't be read on this device.")).toBeTruthy();
  let list = v.getByText('Welcome');
  while (list.type !== 'RCTScrollView') list = list.parent!;
  expect(list.props.invertStickyHeaders).toBe(true);
  expect(list.props.maintainVisibleContentPosition.minIndexForVisible).toBe(0);
});
it('offers retry only on failed outgoing messages', async () => {
  const v = await mount('chat');
  await patch({
    outgoing: (['pending', 'confirmed', 'failed', 'unsettled'] as const).map(
      (status) => ({
        id: status,
        text: status + ' text',
        attemptedAt: 100,
        status,
      })
    ),
  });
  for (const status of ['pending', 'confirmed', 'failed', 'unsettled'])
    expect(
      v.getByLabelText(new RegExp(status + ' text.*' + status, 'i'))
    ).toBeTruthy();
  expect(v.getAllByLabelText('Retry sending message')).toHaveLength(1);
  await fireEvent.press(v.getByLabelText('Retry sending message'));
  expect(mockService.sendGroupMessage.mock.calls[0][2]).toBe('failed text');
});
it.each([
  [
    new GroupKeyPendingError(),
    "The group's key update is waiting for confirmation. Try again in a moment. Nothing was sent.",
  ],
  [
    new GroupMemberUncheckedError('B'),
    "Bob's chat key can't be checked on this device. Nothing was sent.",
  ],
  [
    new Error('read failed'),
    "Couldn't check everyone's chat keys. Check your connection and try again. Nothing was sent.",
  ],
  [
    new Error('Transaction failed: Insufficient VOI balance', {
      cause: new Error('Insufficient VOI balance'),
    }),
    'Transaction failed: Insufficient VOI balance',
  ],
  [new Error('Group key changed. Try again.'), 'Group key changed. Try again.'],
] as const)('explains a stopped send %s', async (error, copy) => {
  mockService.sendGroupMessage.mockRejectedValueOnce(error);
  const v = await mount('chat');
  await fireEvent.changeText(
    v.getByPlaceholderText('Type a message...'),
    'hello'
  );
  await fireEvent.press(v.getByLabelText('Send message'));
  expect(Alert.alert).toHaveBeenCalledWith('Message Failed', copy);
  expect(v.getByText('hello')).toBeTruthy();
});
it('shows the unsettled alert without a retry', async () => {
  const error = new TransactionMaybeSubmittedError();
  mockService.sendGroupMessage.mockRejectedValueOnce(error);
  const v = await mount('chat');
  await fireEvent.changeText(
    v.getByPlaceholderText('Type a message...'),
    'hello'
  );
  await fireEvent.press(v.getByLabelText('Send message'));
  const alert = toUnsettledTransactionAlert(error)!;
  expect(Alert.alert).toHaveBeenCalledWith(alert.title, alert.message);
  expect(v.queryByLabelText('Retry sending message')).toBeNull();
});
it('orders invites and mixed threads, expands unknown invites and searches by group or member', async () => {
  mockLocal.U = { state: 'invited', creator: 'B', createRound: 5 };
  const v = await mount('inbox');
  await act(async () => {
    useGroupsStore.setState({
      moreInvites: { known: true, unknown: false, ignored: false },
    });
    useMessagesStore.setState({
      threads: Object.fromEntries(
        (
          [
            ['First', 4000],
            ['Last', 2000],
          ] as const
        ).map(([friend, t]) => [
          friend,
          {
            friendAddress: friend,
            friendEnvoiName: friend,
            lastMessageTimestamp: t,
            unreadCount: 0,
            messages: [],
          },
        ])
      ),
    });
  });
  const toggle = "Invites from people you don't know (1)";
  expect(
    v
      .getAllByText(/^(Alice invited|Invites from|First$|Garden$|Last$)/)
      .map((t) => t.props.children)
  ).toEqual(['Alice invited you to Picnic', toggle, 'First', 'Garden', 'Last']);
  expect(v.getByLabelText(/Garden.*Alice: Welcome.*1 unread/)).toBeTruthy();
  expect(v.getByText("Older invites aren't shown.")).toBeTruthy();
  expect(v.queryByText(/Bob invited/)).toBeNull();
  await fireEvent.press(v.getByText(toggle));
  expect(v.getByText(/Bob invited/)).toBeTruthy();
  const search = v.getByPlaceholderText('Search conversations');
  for (const query of ['gard', 'BOB', 'Main']) {
    await fireEvent.changeText(search, query);
    expect(v.getByText('Garden')).toBeTruthy();
    expect(v.queryByText('First')).toBeNull();
  }
  await fireEvent.changeText(search, 'none');
  expect(v.queryByText('Garden')).toBeNull();
});
it('says when a group could not be loaded', async () => {
  const v = await mount('inbox');
  const row = { name: undefined, members: undefined, messages: [] };
  await patch({ ...row, loading: true });
  expect(v.getByText('Loading...')).toBeTruthy();
  await patch({ ...row, loading: false, failed: true });
  expect(v.getByText("Couldn't load this group")).toBeTruthy();
  expect(v.queryByText('No messages yet')).toBeNull();
});
it('hides and unhides groups and exposes ignored invites and blocked senders', async () => {
  mockLocal.I.state = 'ignored';
  mockBlocked = ['B'];
  const v = await mount('inbox');
  const change = async (action: string) => {
    await fireEvent(v.getByText('Garden'), 'longPress');
    const buttons = jest.mocked(Alert.alert).mock.calls.at(-1)![2]!;
    await act(async () => {
      buttons.find((b) => b.text?.startsWith(action))!.onPress!();
    });
  };
  await change('Hide');
  expect(v.queryByText('Garden')).toBeNull();
  await fireEvent.press(v.getByLabelText('Show hidden conversations'));
  expect(v.getByText('Ignored')).toBeTruthy();
  expect(v.getByText('Blocked from inviting you')).toBeTruthy();
  expect(v.getByText('Bob')).toBeTruthy();
  await fireEvent.press(v.getByText('Unblock'));
  expect(mockBlocked).toEqual([]);
  await change('Unhide');
  expect(group().hidden).toBe(false);
});
it('shows membership and safety details, opens chat and saves preferences', async () => {
  mockRekey.mockImplementation(async (address) =>
    address === 'B'
      ? { isRekeyed: true, authAddress: 'NEW' }
      : { isRekeyed: false }
  );
  const v = await mount('info');
  expect(v.getByText('You')).toBeTruthy();
  expect(v.getByText('Changed signing key')).toBeTruthy();
  expect(v.queryByLabelText(/^Main, You/)).toBeNull();
  expect(v.getByText(/Created by Alice on/)).toBeTruthy();
  expect(v.getByText('2 of 3 people must approve')).toBeTruthy();
  expect(
    v.getByText(
      "Invited people can read this chat before they join. Don't send funds to this group yet. The app can't move them out until a later update."
    )
  ).toBeTruthy();
  await fireEvent.press(v.getByText('Alice'));
  expect(mockNav.navigate).toHaveBeenCalledWith(
    'Chat',
    expect.objectContaining({ friendAddress: 'A' })
  );
  await fireEvent(v.getByLabelText('Notifications'), 'valueChange', false);
  expect(group().muted).toBe(true);
  await fireEvent.press(v.getByLabelText('Hide group'));
  expect(group().hidden).toBe(true);
});
it.each(['inbox', 'invite', 'chat', 'info'] as const)(
  '%s clears on lock, resumes reads and avoids technical terms',
  async (which) => {
    const v = await mount(which);
    const old = which === 'invite' ? /Picnic/ : /Garden/;
    expect(v.getAllByText(old).length).toBeGreaterThan(0);
    expect(v.queryAllByText(/multisig|epoch|auth address/i)).toEqual([]);
    if (which === 'chat')
      await fireEvent.changeText(
        v.getByPlaceholderText('Type a message...'),
        'private draft'
      );
    const read =
      which === 'invite'
        ? mockService.openInvite
        : which === 'inbox'
          ? mockService.syncAccount
          : mockService.syncGroup;
    read.mockClear();
    await act(async () => AppLockSignal.setUnlocked(false));
    expect(v.queryByText(old)).toBeNull();
    expect(v.queryByDisplayValue('private draft')).toBeNull();
    name = 'Fresh';
    await act(async () => AppLockSignal.setUnlocked(true));
    expect(read).toHaveBeenCalled();
    expect(v.queryByText(old)).toBeNull();
    expect(v.queryByDisplayValue('private draft')).toBeNull();
    expect(v.getAllByText(/Fresh/).length).toBeGreaterThan(0);
  }
);
it('treats an upgrade to a post-quantum signer as an own key change', async () => {
  mockFalcon = true;
  mockService.openInvite.mockResolvedValueOnce({
    kind: 'rejected',
    reason: 'own-changed',
    account: 'ME',
  });
  const v = await mount('invite');
  expect(v.getByText(own)).toBeTruthy();
  expect(v.queryByText('Join')).toBeNull();
});
it('lets an ignored invite be joined without sending on Ignore', async () => {
  const v = await mount('invite');
  await fireEvent.press(v.getByLabelText('Ignore'));
  expect(mockLocal.I.state).toBe('ignored');
  expect(mockService.joinGroup).not.toHaveBeenCalled();
  await v.unmount();
  const reopened = await mount('invite');
  await fireEvent.press(reopened.getByLabelText('Join'));
  expect(mockService.joinGroup).toHaveBeenCalledTimes(1);
});
it('keeps the draft through fee lookup failure and refuses a send before a price is visible', async () => {
  mockService.prepareSend.mockRejectedValueOnce(
    new GroupMemberUncheckedError('B')
  );
  const v = await mount('chat');
  expect(
    v.getByText(
      "Bob's chat key can't be checked on this device. Nothing was sent."
    )
  ).toBeTruthy();
  await fireEvent.changeText(
    v.getByPlaceholderText('Type a message...'),
    'draft'
  );
  expect(v.getByLabelText('Send message')).toBeDisabled();
  await fireEvent.press(v.getByLabelText('Try again'));
  expect(v.getByText('Each message costs 0.001 VOI')).toBeTruthy();
  expect(v.getByDisplayValue('draft')).toBeTruthy();
  expect(mockService.sendGroupMessage).not.toHaveBeenCalled();
  mockOffline = true;
  await fireEvent.press(v.getByLabelText('Send message'));
  expect(v.getByDisplayValue('draft')).toBeTruthy();
  expect(group().outgoing).toEqual([]);
});
it('uses the own key banner for a previous version of the chat key', async () => {
  mockOwn.mockResolvedValue({ kind: 'v1-only', isReadable: true });
  const v = await mount('chat');
  expect(
    v.getByText('Your chat key is out of date. Update it to send messages.')
  ).toBeTruthy();
  expect(v.getByLabelText('Send message')).toBeDisabled();
});
it('uses one line for late names, preserves the draft and shows the group disclosure', async () => {
  let resolve!: (names: Map<string, { name: string }>) => void;
  mockNames.mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    })
  );
  const v = await mount('chat');
  await patch({
    messages: [{ ...note(5, 'B'), direction: 'received', text: '<hello>' }],
  });
  await fireEvent.changeText(
    v.getByPlaceholderText('Type a message...'),
    'draft'
  );
  const long = 'Bob'.repeat(32);
  await act(async () => resolve(new Map([['B', { name: long }]])));
  expect(v.getByText(long).props.numberOfLines).toBe(1);
  expect(v.getByText('<hello>')).toBeTruthy();
  expect(v.getByDisplayValue('draft')).toBeTruthy();
  await fireEvent.press(v.getByLabelText('Show messaging info'));
  expect(
    v.getByText(
      'Everyone invited to a group can read it from the start. Who is in a group, and when people write, is visible on the blockchain.'
    )
  ).toBeTruthy();
});
// A new screen's effects run before the one it covers is blurred.
it.each([
  ['inbox', 'invite', 'syncAccount', 30000],
  ['chat', 'info', 'syncGroup', 10000],
] as const)(
  'goes on reading when the %s opens the %s screen',
  async (from, to, read, interval) => {
    jest.useFakeTimers();
    try {
      const old = await mount(from);
      const next = await mount(to);
      await act(async () => old.unmount());
      mockService[read].mockClear();
      await act(async () => jest.advanceTimersByTimeAsync(interval));
      expect(mockService[read]).toHaveBeenCalledTimes(1);
      await act(async () => next.unmount());
      await act(async () => jest.advanceTimersByTimeAsync(interval));
      expect(mockService[read]).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  }
);
it('keeps the search text of the inbox across a lock', async () => {
  const v = await mount('inbox');
  await fireEvent.changeText(
    v.getByPlaceholderText('Search conversations'),
    'Gar'
  );
  await act(async () => AppLockSignal.setUnlocked(false));
  expect(v.queryByText('Garden')).toBeNull();
  await act(async () => AppLockSignal.setUnlocked(true));
  expect(v.getByDisplayValue('Gar')).toBeTruthy();
  expect(v.getByText('Garden')).toBeTruthy();
});
it('clears the draft and reads again even if unlock immediately follows lock', async () => {
  const v = await mount('chat');
  await fireEvent.changeText(
    v.getByPlaceholderText('Type a message...'),
    'draft'
  );
  mockService.syncGroup.mockClear();
  await act(async () => {
    AppLockSignal.setUnlocked(false);
    AppLockSignal.setUnlocked(true);
  });
  expect(mockService.syncGroup).toHaveBeenCalled();
  expect(v.queryByDisplayValue('draft')).toBeNull();
});
it('keeps a pending invite disabled until the pending join expires and checks it again', async () => {
  const id = joinId('ME', 'I');
  pendingJoins.set(id, { txId: 'tx', lastValid: 1n });
  try {
    const v = await mount('invite');
    expect(v.getByText('Waiting for confirmation')).toBeTruthy();
    expect(v.queryByText('Join')).toBeNull();
    pendingJoins.delete(id);
    await act(async () => useGroupsStore.getState().refresh());
    expect(v.getByText('Join')).toBeTruthy();
  } finally {
    pendingJoins.delete(id);
  }
});

it.each(['inbox', 'invite', 'chat', 'info'] as const)(
  '%s reads for the new account after a switch',
  async (which) => {
    const v = await mount(which);
    if (which === 'chat')
      await fireEvent.changeText(
        v.getByPlaceholderText('Type a message...'),
        'old draft'
      );
    name = 'Next';
    const wallet = useWalletStore.getState().wallet!;
    await act(async () =>
      useWalletStore.setState({
        wallet: {
          ...wallet,
          activeAccountId: 'next',
          accounts: [
            ...wallet.accounts,
            { ...wallet.accounts[0], address: 'NEXT', id: 'next' },
          ],
        },
      })
    );
    expect(useGroupsStore.getState().account).toBe('NEXT');
    expect(v.queryByDisplayValue('old draft')).toBeNull();
    expect(v.queryByText(/Garden|Picnic/)).toBeNull();
    expect(v.getAllByText(/Next/).length).toBeGreaterThan(0);
  }
);
it('keeps group reads behind the messaging setting', async () => {
  useExperimentalStore.setState({ messagingEnabled: false });
  const v = await mount('chat');
  expect(mockNav.goBack).toHaveBeenCalled();
  expect(v.queryByText('Garden')).toBeNull();
  expect(mockService.syncGroup).not.toHaveBeenCalled();
  expect(mockService.prepareSend).not.toHaveBeenCalled();
});
it('shows each received sender and merges events by round and position', async () => {
  const v = await mount('chat');
  await patch({
    messages: [
      { ...note(4, 'B'), intra: 2, direction: 'received', text: 'second' },
      {
        ...note(4),
        txId: 'early',
        intra: 0,
        direction: 'received',
        text: 'first',
      },
    ],
    joins: [{ ...note(4, 'B'), intra: 1, txId: 'join' }],
  });
  expect(
    v
      .getAllByText(/^(first|second|Bob joined|Alice|Bob)$/)
      .map((t) => t.props.children)
  ).toEqual(['Bob', 'second', 'Bob joined', 'Alice', 'first']);
});
