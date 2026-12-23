import React from 'react';
import { expectTabKeyboardSpacer } from '@/__tests__/fixtures/expectTabKeyboardSpacer';
import { TabBarInsets } from '@/components/navigation/TabBarInsets';
import { FABRadialMenu } from '@/components/navigation/FABRadialMenu';
import { makeAddress } from '@/__tests__/fixtures/algorand';
import { formatAddress } from '@/utils/address';
import ChatScreen from '../ChatScreen';
import GroupChatScreen from '../GroupChatScreen';
import GroupInviteScreen from '../GroupInviteScreen';
import GroupInfoScreen from '../GroupInfoScreen';
import MessagesInboxScreen from '../MessagesInboxScreen';
import {
  Alert,
  Dimensions,
  KeyboardAvoidingView,
  Platform,
} from 'react-native';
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
import * as chatKeys from '@/services/messaging/chatKeyRecords';
import { approvalCopy } from '../useGroupProposals';
import {
  pendingCreations,
  pendingJoins,
  joinId,
} from '@/services/messaging/groups/session';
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
import {
  bodies,
  ctx,
  pay,
} from '@/services/messaging/groups/__tests__/proposalFixtures';
import { classifyProposal } from '@/services/messaging/groups/proposalShape';
import type { ProposalState } from '@/services/messaging/groups/proposals';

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
const mockTabs = { navigate: jest.fn() };
const mockNav = {
  getParent: () => mockTabs,
  navigate: jest.fn(),
  replace: jest.fn(),
  goBack: jest.fn(),
  isFocused: () => true,
};
let mockAddress = 'G';
let mockFocus = 0;
let mockChat: object | undefined;
jest.mock('@react-navigation/native', () => ({
  ...jest.requireActual('@react-navigation/native'),
  useRoute: () => ({ params: mockChat ?? { groupAddress: mockAddress } }),
  useNavigation: () => mockNav,
  useFocusEffect: (effect: () => void) =>
    require('react').useEffect(effect, [effect, mockFocus]),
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
let mockBalance = 0n;
const mockRekey = jest.fn();
jest.mock('@/services/network', () => ({
  NetworkService: {
    getInstance: () => ({
      getSuggestedParams: async () => ({ minFee: 1000n }),
      getAccountRekeyInfo: (address: string) => mockRekey(address),
      getAccountBalance: async (address: string) => ({
        address,
        amount: mockBalance,
        minBalance: 100000n,
        assets: [],
      }),
    }),
  },
}));
let mockOffline = false;
jest.mock('@/services/network/offline', () => ({
  shouldSkipForOffline: () => mockOffline,
}));
const mockNames = jest.fn();
jest.mock('@/services/envoi', () => ({
  EnvoiService: {
    forNetwork: () => ({
      getNames: mockNames,
      getAvatarUrl: async () => null,
      getName: async () => null,
    }),
  },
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
    getMessageFee: async () => ({ fee: 1000n, minFee: 1000n }),
    fetchMessages: async () => ({ messages: [], confirmedIds: [] }),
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
  readChatKeyState: async () => ({ kind: 'current' }),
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
    lists: { current: create, lists: [create], changes: [] },
    historyStatus: 'ok',
    membership: 'member',
    alerts: [],
    allProposals: [],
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
  fab: FABRadialMenu,
  direct: ChatScreen,
};
function tree(which: keyof typeof screens, top = 0) {
  const Screen = screens[which];
  return (
    <SafeAreaProvider
      initialMetrics={{
        frame: { x: 0, y: 0, width: 375, height: 800 },
        insets: { top, bottom: 0, left: 0, right: 0 },
      }}
    >
      <ThemeProvider>
        <Screen />
      </ThemeProvider>
    </SafeAreaProvider>
  );
}
async function mount(which: keyof typeof screens, top = 0) {
  mockAddress = which === 'invite' ? 'I' : 'G';
  return render(tree(which, top));
}
beforeEach(() => {
  mockBalance = 0n;
  mockChat = undefined;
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
  mockService.syncGroup.mockImplementation(async (_, id) => live(id));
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
    leftOut: [],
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
    "This group lists a key for Bob (B) that isn't theirs, so you can't join it.",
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
  await fireEvent.press(v.getByLabelText('Block Bob (B)'));
  expect(mockBlocked).toEqual([]);
  const [title, body, buttons] = jest.mocked(Alert.alert).mock.calls[0];
  expect([title, body].join(' ')).toBe(
    "Block Bob (B)? You won't see group invites from this account again. They aren't told, and you can still message each other."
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
    'Bob (B)',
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
  ['chat', 'android', 'height', 40],
  ['chat', 'ios', 'padding', 40],
  ['direct', 'android', 'height', 0],
  ['direct', 'ios', 'padding', 0],
] as const)(
  '%s keeps keyboard avoidance enabled in tabs on %s',
  async (which, os, behavior, offset) => {
    jest.replaceProperty(Platform, 'OS', os);
    mockAddress = 'G';
    if (which === 'direct') mockChat = { friendAddress: 'A' };
    const view = jest.spyOn(KeyboardAvoidingView.prototype, 'render');
    await render(<TabBarInsets bottom={34}>{tree(which, 40)}</TabBarInsets>);
    const props = view.mock.contexts.at(-1)!.props;
    expect(props.enabled).not.toBe(false);
    expect(props).toMatchObject({ behavior, keyboardVerticalOffset: offset });
    await expectTabKeyboardSpacer(110);
  }
);
it.each([
  [false, [], 'Each message costs 0.002 VOI'],
  [
    true,
    ['A'],
    "This message costs 0.002 VOI, because the group's key needs an update.",
  ],
  [
    true,
    ['A', 'B'],
    "This message costs 0.002 VOI, because the group's key needs an update.",
  ],
  [
    true,
    [],
    "This message costs 0.002 VOI, because the group's key needs an update.",
  ],
] as const)(
  'quotes once for %s %j, then again on a key update',
  async (needsUpdate, leftOut, copy) => {
    mockService.prepareSend.mockResolvedValue({
      needsUpdate,
      leftOut,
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
    await patch({ keyChanges: [note(6)] });
    expect(mockService.prepareSend).toHaveBeenCalledTimes(count + 1);
    expect(v.queryAllByText(/changed keys and hasn't/)).toHaveLength(
      leftOut.length
    );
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
    keyChanges: [note(7)],
  });
  expect(v.getByText('Alice')).toBeTruthy();
  expect(v.getByText('Alice created the group')).toBeTruthy();
  expect(v.getByText('Bob (B) joined')).toBeTruthy();
  expect(v.getByText("Alice updated the group's key.")).toBeTruthy();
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
    "Bob (B)'s chat key can't be checked on this device. Nothing was sent.",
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
  expect(v.queryByText(/Bob \(B\) invited/)).toBeNull();
  await fireEvent.press(v.getByText(toggle));
  expect(v.getByText(/Bob \(B\) invited/)).toBeTruthy();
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
    const [title, , buttons] = jest.mocked(Alert.alert).mock.calls.at(-1)!;
    expect(title).toBe(`${action} group?`);
    await act(async () => {
      buttons!.find((b) => b.text?.startsWith(action))!.onPress!();
    });
  };
  await change('Hide');
  expect(v.queryByText('Garden')).toBeNull();
  await fireEvent.press(v.getByLabelText('Show hidden conversations'));
  expect(v.getByText('Ignored')).toBeTruthy();
  expect(v.getByText('Blocked from inviting you')).toBeTruthy();
  expect(v.getByText('Bob (B)')).toBeTruthy();
  await fireEvent.press(v.getByText('Unblock'));
  expect(mockBlocked).toEqual([]);
  await change('Unhide');
  expect(group().hidden).toBe(false);
});
it('shows membership and safety details, opens chat and saves preferences', async () => {
  mockService.syncGroup.mockResolvedValueOnce({
    ...live('G'),
    alerts: [{ kind: 'changed', account: 'B', signer: 'NEW' }],
  });
  const v = await mount('info');
  expect(v.getByText('You')).toBeTruthy();
  expect(v.getByText('Changed keys')).toBeTruthy();
  expect(v.queryByLabelText(/^Main, You/)).toBeNull();
  expect(v.getByText(/Created by Alice on/)).toBeTruthy();
  expect(v.getByText('2 of 3 people must approve')).toBeTruthy();
  expect(
    v.getByText(
      "Approvals can't be taken back. Anyone in the group can see proposals and who approved."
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
    expect(
      v.queryAllByText(/multisig|rekey|epoch|lease|auth address/i)
    ).toEqual([]);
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
      "Bob (B)'s chat key can't be checked on this device. Nothing was sent."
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
  const window = Dimensions.get('window');
  Dimensions.set({ window: { ...window, width: 375, fontScale: 1 } });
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
  const sender = v.getByText(/^Bob.*\(B\)$/);
  const lines = sender.props.numberOfLines;
  await act(async () => Dimensions.set({ window }));
  expect(v.getByText(/^Bob.*\(B\)$/).props.numberOfLines).toBeUndefined();
  expect(lines).toBe(1);
  expect(sender.props.ellipsizeMode).toBe('head');
  expect(v.getByLabelText(/^Bob.*\(B\): <hello>/)).toBeTruthy();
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
      .getAllByText(/^(first|second|Bob \(B\) joined|Alice|Bob \(B\))$/)
      .map((t) => t.props.children)
  ).toEqual(['Bob (B)', 'second', 'Bob (B) joined', 'Alice', 'first']);
});

it('distinguishes a same-named inviter from a saved friend in the title and roster', async () => {
  mockLocal.I.creator = 'B';
  mockNames.mockResolvedValue(new Map([['B', { name: 'A\u200blice\u202e' }]]));
  const v = await mount('invite');
  expect(v.getByText('Alice (B) invited you to Picnic')).toBeTruthy();
  expect(v.getByText('Alice')).toBeTruthy();
  expect(v.getByText('Alice (B)')).toBeTruthy();
});

it('distinguishes same-named senders on bubbles and system lines', async () => {
  mockNames.mockResolvedValue(new Map([['B', { name: 'Alice' }]]));
  const v = await mount('chat');
  await patch({
    messages: [
      ...group().messages,
      { ...note(5, 'B'), direction: 'received', text: 'Hi' },
    ],
    joins: [note(4, 'B')],
  });
  expect(v.getByText('Alice created the group')).toBeTruthy();
  expect(v.getByText('Alice (B) joined')).toBeTruthy();
  expect(v.getByText('Alice')).toBeTruthy();
  expect(v.getByText('Alice (B)')).toBeTruthy();
});

it.each([
  ['Al\u202eice\u200b', 'Al ice (B)'],
  ['W'.repeat(200), 'W'.repeat(60) + ' (B)'],
  ['\u200b\u202e\u200d', 'B'],
  [42, 'B'],
] as const)(
  'uses a safe name and address in the roster, and the bare name for the chat, case %#',
  async (value, expected) => {
    mockNames.mockResolvedValue(new Map([['B', { name: value }]]));
    const v = await mount('info');
    const member = v.getByLabelText(expected + ', Invited');
    expect(
      v.getAllByText(expected).some((t) => t.props.numberOfLines === undefined)
    ).toBe(true);
    await fireEvent.press(member);
    expect(mockNav.navigate).toHaveBeenCalledWith('Chat', {
      friendAddress: 'B',
      friendEnvoiName: expected.replace(/ \(B\)$/, ''),
    });
  }
);

it('cleans saved labels and friend names without adding addresses', async () => {
  const wallet = useWalletStore.getState().wallet!;
  useWalletStore.setState({
    wallet: {
      ...wallet,
      accounts: [{ ...wallet.accounts[0], label: 'M\u200bain' }],
    },
  });
  useFriendsStore.setState({
    friends: [
      { ...useFriendsStore.getState().friends[0], envoiName: 'A\u202elice' },
    ],
  });
  const v = await mount('info');
  expect(v.getByText('Main')).toBeTruthy();
  expect(v.getByText('A lice')).toBeTruthy();
});

it('uses the short address even after a long remote name in the thread', async () => {
  const sender = makeAddress('sender');
  const suffix = '(' + formatAddress(sender) + ')';
  mockNames.mockResolvedValue(new Map([[sender, { name: 'W'.repeat(200) }]]));
  const v = await mount('chat');
  await patch({
    members: [...members, { account: sender, signer: sender }],
    joins: [note(4, sender)],
    messages: [{ ...note(5, sender), direction: 'received', text: 'Hi' }],
  });
  const joined = v.getByText('W'.repeat(60) + ' ' + suffix + ' joined');
  expect(joined.props.numberOfLines).toBeUndefined();
  const bubble = v.getByText(/^W.*\)$/);
  expect(bubble.props.children.endsWith(suffix)).toBe(true);
  expect(bubble.props.ellipsizeMode).toBe('head');
});

it('cleans both incoming and outgoing group previews and omits only the preview address', async () => {
  mockNames.mockResolvedValue(new Map([['B', { name: 'B\u200bob' }]]));
  const v = await mount('inbox');
  await patch({
    messages: [
      { ...note(5, 'B'), direction: 'received', text: 'Hi\u202eth\u200bere' },
    ],
  });
  expect(v.getByLabelText(/Garden, Bob: Hi there,/)).toBeTruthy();
  await fireEvent.changeText(
    v.getByPlaceholderText('Search conversations'),
    'bob'
  );
  expect(v.getByText('Bob: Hi there')).toBeTruthy();
  await patch({
    outgoing: [
      {
        id: 'draft',
        text: '\u202eDr\u200baft',
        attemptedAt: 6000,
        status: 'pending',
      },
    ],
  });
  expect(v.getByText('You: Draft')).toBeTruthy();
});

const status = "Changed keys and hasn't updated chat yet";
const warning =
  "Bob (B) changed keys and hasn't updated chat yet. They can't read new messages until they do.";
function posted(...entries: number[]) {
  mockService.syncGroup.mockImplementation(async () => {
    const data = live('G');
    return {
      ...data,
      keys: [1, ...entries].map((value, i) => ({
        ...data.create,
        kind: 'opened',
        note: note(i + 1),
        keys: [1, 1, value].map((byte) => new Uint8Array(32).fill(byte)),
      })),
    };
  });
}
it('credits the poster once per update even for zero, unrelated and unchanged entries', async () => {
  posted(0, 79, 79);
  const v = await mount('chat');
  expect(v.queryByText(/changed keys/)).toBeNull();
  expect(v.getAllByText("Alice updated the group's key.")).toHaveLength(3);
});
it.each([0, 79])(
  'ignores a posted entry of %i for a current member',
  async (value) => {
    posted(value);
    const v = await mount('chat');
    expect(v.queryByText(/changed keys/)).toBeNull();
    expect(v.getByText("Alice updated the group's key.")).toBeTruthy();
    await v.unmount();
    const info = await mount('info');
    expect(info.queryByText(status)).toBeNull();
    expect(info.getByLabelText('Bob (B), Invited')).toBeTruthy();
  }
);
it.each([true, false])(
  'shows the checked exclusion in both screens when already omitted is %s',
  async (already) => {
    posted(already ? 0 : 1);
    mockService.prepareSend.mockResolvedValue({
      total: 1000n,
      needsUpdate: !already,
      leftOut: ['B', 'ME'],
    });
    const v = await mount('chat');
    expect(v.getByText(warning)).toBeTruthy();
    expect(v.queryByText(/^Main changed/)).toBeNull();
    await v.unmount();
    mockService.prepareSend.mockResolvedValue({
      total: 1000n,
      needsUpdate: !already,
      leftOut: ['B'],
    });
    const info = await mount('info');
    expect(info.getByLabelText('Bob (B), ' + status)).toBeTruthy();
    mockService.prepareSend.mockResolvedValue({
      total: 1000n,
      needsUpdate: true,
      leftOut: [],
    });
    mockFocus++;
    await info.rerender(tree('info'));
    expect(info.queryByText(status)).toBeNull();
    expect(info.getByText('Invited')).toBeTruthy();
  }
);
it('drops a previous info status when the focus quote fails', async () => {
  posted(0);
  mockService.prepareSend.mockResolvedValue({
    total: 1000n,
    needsUpdate: false,
    leftOut: ['B'],
  });
  const v = await mount('info');
  expect(v.getByText(status)).toBeTruthy();
  mockService.prepareSend.mockRejectedValue(Error());
  mockFocus++;
  await v.rerender(tree('info'));
  expect(v.queryByText(status)).toBeNull();
  expect(v.getByText('Invited')).toBeTruthy();
});
it('keeps the last exclusion through a pending and failed quote until a successful retry', async () => {
  mockService.prepareSend.mockResolvedValue({
    total: 1000n,
    needsUpdate: false,
    leftOut: ['B'],
  });
  const v = await mount('chat');
  expect(v.getByText(warning)).toBeTruthy();
  let reject!: () => void;
  mockService.prepareSend.mockReturnValueOnce(
    new Promise((_, fail) => {
      reject = () => fail(Error());
    })
  );
  await patch({ keyChanges: [note(7)] });
  expect(v.getByText('Checking the message fee...')).toBeTruthy();
  expect(v.getByText(warning)).toBeTruthy();
  await act(async () => reject());
  expect(v.getByText(warning)).toBeTruthy();
  mockService.prepareSend.mockResolvedValue({
    total: 1000n,
    needsUpdate: false,
    leftOut: [],
  });
  await fireEvent.press(v.getByLabelText('Try again'));
  expect(v.queryByText(warning)).toBeNull();
});
it.each(['group', 'account'])(
  'does not carry a warning to another %s',
  async (which) => {
    mockService.prepareSend.mockResolvedValue({
      total: 1000n,
      needsUpdate: false,
      leftOut: ['B'],
    });
    const v = await mount('chat');
    expect(v.getByText(warning)).toBeTruthy();
    mockService.prepareSend.mockRejectedValue(Error());
    if (which === 'group') {
      mockAddress = 'H';
      mockLocal.H = { ...mockLocal.G };
      await v.rerender(tree('chat'));
    } else {
      const wallet = useWalletStore.getState().wallet!;
      await act(async () =>
        useWalletStore.setState({
          wallet: {
            ...wallet,
            accounts: [{ ...wallet.accounts[0], address: 'NEXT' }],
          },
        })
      );
    }
    expect(v.getByLabelText('Try again')).toBeTruthy();
    expect(v.queryByText(warning)).toBeNull();
  }
);
it.each([
  [2, 1, 0, '3 unread messages'],
  [0, 0, 2, '2 group invites'],
  [2, 1, 1, '3 unread messages, 1 group invite'],
  [0, 1, 1, '1 unread message, 1 group invite'],
] as const)(
  'announces %s direct, %s group messages and %s invites separately',
  async (direct, unreadCount, count, label) => {
    await useGroupsStore.getState().startInbox('ME');
    const state = useGroupsStore.getState();
    useGroupsStore.setState({
      groups: { G: { ...group(), unreadCount } },
      invites: Object.fromEntries(
        Array.from({ length: count }, (_, i) => [
          i,
          { ...state.invites.I, group: String(i) },
        ])
      ),
    });
    useMessagesStore.setState({
      threads: {
        A: {
          friendAddress: 'A',
          lastMessageTimestamp: 1,
          unreadCount: direct,
          messages: [],
        },
      },
    });
    const v = await mount('fab');
    expect(
      v.getByText(String(direct + unreadCount + count), {
        includeHiddenElements: true,
      })
    ).toBeTruthy();
    expect(v.getByTestId('fab-button').props.accessibilityLabel).toBe(
      'Open actions menu, ' + label
    );
  }
);

it.each(['W'.repeat(200), 42])(
  'shows the address in a direct chat opened from group info, case %#',
  async (value) => {
    const address = makeAddress('chat');
    mockNames.mockResolvedValue(new Map([[address, { name: value }]]));
    const v = await mount('info');
    await patch({
      members: [...members, { account: address, signer: address }],
    });
    const short = formatAddress(address);
    const named = typeof value === 'string';
    const bare = named ? 'W'.repeat(60) : short;
    await fireEvent.press(v.getByText(named ? `${bare} (${short})` : short));
    mockChat = mockNav.navigate.mock.calls.at(-1)![1];
    expect(mockChat).toEqual({ friendAddress: address, friendEnvoiName: bare });
    await v.unmount();
    const chat = await mount('direct');
    expect(chat.getByRole('header')).toHaveTextContent(bare);
    // Once: as the subtitle below a name, or as the title itself.
    expect(chat.getAllByText(short)).toHaveLength(1);
  }
);

it('shows funding instructions and group record controls', async () => {
  const chat = await mount('chat');
  expect(chat.getByText('3 people · 0 VOI')).toBeTruthy();
  expect(
    chat.getByText(
      'Add funds to this group to send from it. Every member can see its address in Group info.'
    )
  ).toBeTruthy();
  await chat.unmount();
  const info = await mount('info');
  for (const label of ['Copy', 'Show QR', 'Export group record'])
    expect(info.getByLabelText(label)).toBeTruthy();
});

it('opens a payment proposal from Group info for a joined member', async () => {
  const info = await mount('info');
  const propose = info.getByLabelText('Propose payment');
  expect(propose).toBeEnabled();
  expect(info.getByLabelText('Add funds')).toBeEnabled();
  await fireEvent.press(propose);
  expect(mockNav.navigate).toHaveBeenCalledWith('GroupPropose', {
    groupAddress: 'G',
  });
});

it.each(['checking', 'unavailable', 'changed', 'unsupported'] as const)(
  'explains why Propose payment is disabled for %s',
  async (reason) => {
    const read = jest.spyOn(chatKeys, 'readAuthAddress');
    // Enough for a member change, so that only the key keeps it off.
    mockBalance = 4000000n;
    if (reason === 'checking') read.mockReturnValue(new Promise(() => {}));
    if (reason === 'unavailable') read.mockRejectedValue(Error());
    if (reason === 'changed') read.mockResolvedValue('NEW');
    if (reason === 'unsupported') {
      const data = live('G');
      data.create.list.members = [
        { account: 'ME', signer: 'OTHER' },
        ...members.slice(1),
      ];
      mockService.syncGroup.mockResolvedValueOnce(data);
      read.mockImplementation(async (a) => (a === 'ME' ? 'OTHER' : a));
    }
    const info = await mount('info');
    expect(info.getByLabelText('Propose payment')).toBeDisabled();
    expect(info.getByText(approvalCopy[reason])).toBeTruthy();
    expect(info.getByLabelText('Change members')).toBeDisabled();
    expect(info.getByLabelText('Add funds')).toBeEnabled();
  }
);

it.each(['info', 'chat'] as const)(
  'opens Send with the group as recipient from %s',
  async (which) => {
    const v = await mount(which);
    await fireEvent.press(v.getByLabelText('Add funds'));
    expect(mockTabs.navigate).toHaveBeenCalledWith('Home', {
      screen: 'Send',
      params: { recipient: 'G' },
      initial: false,
    });
  }
);

it('keeps payment actions out of a funded thread and opens Group info from the header', async () => {
  mockBalance = 4000000n;
  const v = await mount('chat');
  expect(v.queryByLabelText(/^Propose( payment)?$/)).toBeNull();
  expect(v.queryByLabelText('Add funds')).toBeNull();
  expect(v.getByLabelText('Send message')).toBeTruthy();
  await fireEvent.press(v.getByLabelText('Group info'));
  expect(mockNav.navigate).toHaveBeenCalledWith('GroupInfo', {
    groupAddress: 'G',
  });
});

it('shows setup until account discovery finds the group and then polls the thread', async () => {
  jest.useFakeTimers();
  try {
    const created = mockLocal.G;
    delete mockLocal.G;
    const v = await mount('chat');
    expect(v.getByText('Setting up the group...')).toBeTruthy();
    expect(v.queryByLabelText('Retry')).toBeNull();
    expect(mockService.syncAccount).toHaveBeenCalledTimes(1);
    mockService.syncAccount.mockImplementationOnce(async (_, options) => {
      mockLocal.G = created;
      options.onGroup(live('G'), created);
      return { account: { groups: mockLocal }, failed: [] };
    });
    await act(async () => jest.advanceTimersByTimeAsync(2000));
    expect(v.queryByText('Setting up the group...')).toBeNull();
    expect(v.getByText('Welcome')).toBeTruthy();
    expect(mockService.syncGroup).not.toHaveBeenCalled();
    await act(async () => jest.advanceTimersByTimeAsync(10000));
    expect(mockService.syncGroup).toHaveBeenCalledTimes(1);
    expect(mockService.syncAccount).toHaveBeenCalledTimes(2);
  } finally {
    jest.useRealTimers();
  }
});

it('discovers a new group on inbox focus during a discovery retry delay', async () => {
  const created = { ...mockLocal.G, creator: 'ME' };
  delete mockLocal.G;
  mockService.syncAccount.mockResolvedValueOnce({
    account: { groups: mockLocal },
    failed: [],
    discoveryFailed: true,
  });
  const v = await mount('inbox');
  expect(v.queryByText('Garden')).toBeNull();
  pendingCreations.set('ME', { group: 'G', lastValid: 200n });
  try {
    mockService.syncAccount.mockImplementationOnce(async (_, options) => {
      if (!options.deferDiscovery) {
        mockLocal.G = created;
        options.onGroup(live('G'), created);
      }
      return { account: { groups: mockLocal }, failed: [] };
    });
    mockFocus++;
    await v.rerender(tree('inbox'));
    expect(v.getByText('Garden')).toBeTruthy();
  } finally {
    pendingCreations.delete('ME');
  }
});

it('accounts for the top inset once in a direct chat on iOS', async () => {
  jest.replaceProperty(Platform, 'OS', 'ios');
  mockChat = { friendAddress: 'A' };
  const view = jest.spyOn(KeyboardAvoidingView.prototype, 'render');
  await mount('direct', 40);
  expect(view.mock.contexts.at(-1)).toMatchObject({
    props: { behavior: 'padding', keyboardVerticalOffset: 0 },
  });
});

it('slows discovery after a minute and stops when the thread closes', async () => {
  jest.useFakeTimers();
  try {
    delete mockLocal.G;
    const v = await mount('chat');
    await act(async () => jest.advanceTimersByTimeAsync(60000));
    expect(mockService.syncAccount).toHaveBeenCalledTimes(31);
    await act(async () => jest.advanceTimersByTimeAsync(10000));
    expect(mockService.syncAccount).toHaveBeenCalledTimes(32);
    expect(v.getByText('Setting up the group...')).toBeTruthy();
    await v.unmount();
    await act(async () => jest.advanceTimersByTimeAsync(10000));
    expect(mockService.syncAccount).toHaveBeenCalledTimes(32);
  } finally {
    jest.useRealTimers();
  }
});

it('explains group record export in plain language', async () => {
  const v = await mount('info');
  await fireEvent.press(v.getByLabelText('Export group record'));
  const message = jest.mocked(Alert.alert).mock.calls.at(-1)![1];
  expect(message).toContain("members' keys");
  expect(message).not.toMatch(/multisig|rekey|epoch|lease|auth address/i);
});

it('disables proposing while Group info rechecks the signing key on focus', async () => {
  const v = await mount('info');
  expect(v.getByLabelText('Propose payment')).toBeEnabled();
  jest
    .spyOn(chatKeys, 'readAuthAddress')
    .mockReturnValue(new Promise(() => {}));
  mockFocus++;
  await v.rerender(tree('info'));
  expect(v.getByLabelText('Propose payment')).toBeDisabled();
  expect(v.getByText(approvalCopy.checking)).toBeTruthy();
});

async function heldKeyCheckInNewRound() {
  const { promise, resolve } = Promise.withResolvers<string>();
  const read = jest.spyOn(chatKeys, 'readAuthAddress').mockReturnValue(promise);
  await patch({ proposalRound: 21 });
  expect(read).toHaveBeenCalledTimes(1);
  return (auth: string) => act(async () => resolve(auth));
}

it('keeps the Group info buttons in place while a new round checks the signing key again', async () => {
  mockBalance = 4000000n;
  const v = await mount('info');
  const answer = await heldKeyCheckInNewRound();
  expect(v.queryByText(approvalCopy.checking)).toBeNull();
  expect(v.getByLabelText('Propose payment')).toBeEnabled();
  expect(v.getByLabelText('Change members')).toBeEnabled();
  await answer('NEW');
  expect(v.getByText(approvalCopy.changed)).toBeTruthy();
  expect(v.getByLabelText('Propose payment')).toBeDisabled();
  expect(v.getByLabelText('Change members')).toBeDisabled();
});

it('keeps Approve on a proposal card in the chat while a new round checks the signing key again', async () => {
  const txns = [pay()];
  const view = classifyProposal(txns, ctx);
  if (view.kind === 'unsupported') throw Error('Invalid fixture');
  const proposal: ProposalState = {
    view,
    proposal: bodies(txns)[0].proposal,
    proposer: 'A',
    note: { ...note(20), receiver: 'G', note: '' },
    status: 'waiting',
    approvals: new Map([['A', { signatures: [], oldKey: false }]]),
    rejects: new Map(),
    withdrawn: false,
  };
  const v = await mount('chat');
  await patch({ proposals: [proposal], proposalRound: 20 });
  expect(v.getByLabelText('Approve')).toBeEnabled();
  const answer = await heldKeyCheckInNewRound();
  expect(v.queryByText(approvalCopy.checking)).toBeNull();
  expect(v.getByLabelText('Approve')).toBeEnabled();
  await answer('NEW');
  expect(v.getByText(approvalCopy.changed)).toBeTruthy();
  expect(v.queryByLabelText('Approve')).toBeNull();
});

it.each([
  [
    'changed',
    "Alice changed keys. Until the group updates, Alice's old key can still approve.",
    'Update group',
  ],
  [
    'cantApprove',
    "Alice's account now uses a key that can't approve in groups yet. Until the group updates, Alice's old key can still approve.",
    'Remove Alice',
  ],
  [
    'noChatKey',
    "Alice changed keys and hasn't updated chat yet. Until the group updates, Alice's old key can still approve.",
    'Remove Alice',
  ],
  [
    'self',
    'You changed keys. Ask a member to update the group so you can approve again.',
    '',
  ],
  [
    'waiting',
    "A change for Alice's new key is waiting for approval.",
    'View change',
  ],
] as const)(
  'shares the %s alert and action between chat and info',
  async (kind, copy, action) => {
    const account = kind === 'self' ? 'ME' : 'A';
    mockService.syncGroup.mockResolvedValue({
      ...live('G'),
      alerts: [
        {
          account,
          kind: kind === 'waiting' ? 'changed' : kind,
          signer: 'NEW',
          chatKey: new Uint8Array(32),
          proposalId: kind === 'waiting' ? 'fix' : undefined,
        },
      ],
    });
    for (const screen of ['chat', 'info'] as const) {
      const v = await mount(screen);
      expect(v.getByText(copy)).toBeTruthy();
      if (screen === 'info') expect(v.getByText('Changed keys')).toBeTruthy();
      if (action) {
        await fireEvent.press(v.getByLabelText(action));
        if (kind === 'waiting') {
          if (screen === 'info')
            expect(mockNav.navigate).toHaveBeenCalledWith(
              'GroupChat',
              { groupAddress: 'G', proposalId: 'fix' },
              { pop: true }
            );
        } else
          expect(mockNav.navigate).toHaveBeenCalledWith('GroupChange', {
            groupAddress: 'G',
            [kind === 'changed' ? 'update' : 'remove']: account,
          });
      } else expect(v.queryByLabelText(/Update group|Remove Main/)).toBeNull();
      await v.unmount();
    }
  }
);

it.each([
  [
    'readOnly',
    "This group's approvers were changed outside Voi Wallet, so it can't be used here.",
  ],
  ['unchecked', "Couldn't check this group"],
  [
    'removed',
    "You're no longer a member of this group. You can still read what was sent before.",
  ],
] as const)(
  'keeps messages and replaces the composer when %s',
  async (mode, copy) => {
    mockService.syncGroup.mockResolvedValue({
      ...live('G'),
      membership: mode === 'removed' ? 'removed' : 'unknown',
      historyStatus: mode === 'removed' ? 'ok' : mode,
    });
    const v = await mount('chat');
    expect(v.getByText(copy)).toBeTruthy();
    expect(v.getByText('Welcome')).toBeTruthy();
    expect(v.queryByLabelText('Send message')).toBeNull();
    expect(mockService.prepareSend).not.toHaveBeenCalled();
    if (mode === 'unchecked') {
      mockService.syncGroup.mockResolvedValueOnce(live('G'));
      await fireEvent.press(v.getByLabelText('Retry'));
      expect(v.getByLabelText('Send message')).toBeTruthy();
    }
    await v.unmount();
    const info = await mount('info');
    expect(info.getByText(copy)).toBeTruthy();
    expect(info.getByLabelText('Change members')).toBeDisabled();
    expect(info.queryByLabelText('Propose payment')).toBeNull();
  }
);

it('shows history without inventing a roster when the latest list is closed', async () => {
  mockService.syncGroup.mockResolvedValue({
    ...live('G'),
    lists: {
      lists: [undefined, undefined],
      keysFor: () => [],
      changes: [{ round: 2, intra: 0, txId: 'change' }],
    },
    membership: 'unknown',
    historyStatus: 'readOnly',
  });
  const v = await mount('chat');
  expect(v.getByText('Welcome')).toBeTruthy();
  expect(v.queryByText('Garden')).toBeNull();
  expect(v.queryByLabelText('Send message')).toBeNull();
});

it('shows an invite before a key update and opens the joined thread with the new signer', async () => {
  mockService.openInvite.mockResolvedValueOnce({
    kind: 'rejected',
    reason: 'own-changed',
  });
  const v = await mount('invite');
  expect(v.getByText(own)).toBeTruthy();
  const current = {
    list: {
      name: 'Picnic',
      threshold: 1,
      members: [members[1], { account: 'ME', signer: 'NEW' }],
    },
  };
  mockLocal.I.state = 'joined';
  mockService.syncAccount.mockImplementationOnce(async (_, options) => {
    options.onGroup(
      { ...live('I'), lists: { current, lists: [current], changes: [] } },
      mockLocal.I
    );
    return { account: { groups: mockLocal }, failed: [] };
  });
  await act(async () => useGroupsStore.getState().refresh());
  expect(mockNav.replace).toHaveBeenCalledWith('GroupChat', {
    groupAddress: 'I',
  });
  expect(useGroupsStore.getState().groups.I.members).toEqual(
    current.list.members
  );
});

it('names the adding sender and shows only the readable history after joining', async () => {
  const current = {
    list: {
      name: 'Picnic',
      threshold: 1,
      members: members.filter((m) => m.account !== 'A'),
    },
  };
  const added = {
    ...live('I'),
    inviter: 'B',
    lists: {
      current,
      lists: [undefined, current],
      keysFor: () => [],
      changes: [{ round: 2, intra: 0, txId: 'added' }],
    },
    messages: [{ text: 'After joining', note: note(4, 'B') }],
  };
  mockService.openInvite.mockImplementationOnce(async (_, id, show) => {
    show(added);
    return { kind: 'allowed', changed: [], fee: 1000n };
  });
  const v = await mount('invite');
  expect(
    v.getByText('Bob (B) added you to Picnic (1 of 2 approve)')
  ).toBeTruthy();
  await fireEvent.press(v.getByLabelText('Join'));
  expect(mockNav.replace).toHaveBeenCalledWith('GroupChat', {
    groupAddress: 'I',
  });
  await v.unmount();
  mockLocal.I.state = 'joined';
  mockService.syncGroup.mockResolvedValueOnce(added);
  const chat = await render(tree('chat'));
  expect(chat.getByText('After joining')).toBeTruthy();
  expect(chat.queryByText(/created the group/)).toBeNull();
  expect(chat.getByText('2 people · 0 VOI')).toBeTruthy();
});

it('orders membership changes by confirmation position and shows the new approval count', async () => {
  const data = live('G');
  const current = {
    list: {
      ...data.create.list,
      threshold: 1,
      members: [members[0], members[1], { account: 'D', signer: 'D' }],
    },
  };
  mockService.syncGroup.mockResolvedValue({
    ...data,
    lists: {
      current,
      lists: [data.create, current],
      keysFor: () => [],
      changes: [{ round: 3, intra: 1, txId: 'change' }],
    },
  });
  const v = await mount('chat');
  expect(
    v.getAllByText(/Members changed:|Welcome/).map((t) => t.props.children)
  ).toEqual([
    'Members changed: D joined, Bob (B) left. 1 of 3 must approve.',
    'Welcome',
  ]);
  await v.unmount();
  mockBalance = 101000n;
  const info = await mount('info');
  expect(info.getByText('1 of 3 people must approve')).toBeTruthy();
  expect(info.getByLabelText('D, Invited')).toBeTruthy();
  await fireEvent.press(info.getByLabelText('Change members'));
  expect(mockNav.navigate).toHaveBeenCalledWith('GroupChange', {
    groupAddress: 'G',
  });
});

it('explains the shortfall below the minimum balance plus the change fee', async () => {
  mockBalance = 100999n;
  const v = await mount('info');
  expect(v.getByLabelText('Change members')).toBeDisabled();
  expect(
    v.getByText('The group needs 0.000001 VOI more to change members.')
  ).toBeTruthy();
});

it.each(['current', 'none'])(
  'shows the group encryption label only with a ready chat key when the key is %s',
  async (kind) => {
    mockOwn.mockResolvedValue({ kind, isReadable: true });
    const view = await mount('chat');
    expect(!!view.queryByText('Encrypted messages')).toBe(kind === 'current');
  }
);
