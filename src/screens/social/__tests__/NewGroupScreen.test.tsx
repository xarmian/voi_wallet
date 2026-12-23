import React from 'react';
import { expectTabKeyboardSpacer } from '@/__tests__/fixtures/expectTabKeyboardSpacer';
import { TabBarInsets } from '@/components/navigation/TabBarInsets';
import algosdk from 'algosdk';
import {
  Alert,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
} from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import Toast from 'react-native-toast-message';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { ThemeProvider } from '@/contexts/ThemeContext';
import { lightTheme } from '@/constants/themes';
import { useWalletStore } from '@/store/walletStore';
import { useNetworkStore } from '@/store/networkStore';
import { useExperimentalStore } from '@/store/experimentalStore';
import { useFriendsStore } from '@/store/friendsStore';
import { AccountType, type Wallet } from '@/types/wallet';
import {
  TransactionExpiredError,
  TransactionRejectedError,
} from '@/types/network';
import {
  makeAccount,
  makeAddress,
  paymentTxn,
} from '@/__tests__/fixtures/algorand';
import { messagingNetworkId } from '@/services/messaging/messagingNetwork';
import { registerWalletBuiltGroup } from '@/services/transactions/walletBuiltGroups';
import { AppLockSignal } from '@/services/secure/appLockState';
import {
  getNavigationCallbacks,
  clearAllNavigationCallbacks,
} from '@/services/navigation/callbackRegistry';
import { lapseEpoch } from '@/services/auth/flowLapse';
import { isGroupSendInFlight } from '@/components/signing/useSignBuiltGroup';
import { pendingCreations } from '@/services/messaging/groups/session';
import { GroupMemberError } from '@/services/messaging/groups/create';
import { PENDING_TRANSACTION_ALERT, toErrorAlert } from '@/utils/errorMapping';
import { formatAddress } from '@/utils/address';
import NewGroupScreen from '../NewGroupScreen';
import NewMessageScreen from '../NewMessageScreen';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('react-native-reanimated', () =>
  require('react-native-reanimated/mock')
);
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('@gorhom/bottom-sheet', () => ({ BottomSheetModal: () => null }));
const mockNav = {
  navigate: jest.fn(),
  replace: jest.fn(),
  popTo: jest.fn(),
  goBack: jest.fn(),
  isFocused: jest.fn(() => true),
};
let mockFocus = 0;
jest.mock('@react-navigation/native', () => ({
  ...jest.requireActual('@react-navigation/native'),
  useNavigation: () => mockNav,
  usePreventRemove: jest.fn(),
  useFocusEffect: (fn: () => void) =>
    require('react').useEffect(fn, [fn, mockFocus]),
}));
jest.mock('@/services/secure/AccountSecureStorage', () => ({
  AccountSecureStorage: { probeSecretPresenceStrict: async () => true },
}));
jest.mock('@/services/secure/keyManager', () => ({
  SecureKeyManager: {
    resolveSigningRoute: async (signingAddress: string) => ({
      kind: 'software',
      signingAddress,
    }),
  },
}));
const mockSubmit = jest.fn();
jest.mock('@/services/network', () => ({
  NetworkService: {
    getInstance: () => ({
      getAccountRekeyInfo: async () => ({ isRekeyed: false }),
      submitTransaction: mockSubmit,
    }),
  },
}));
jest.mock('@/services/network/offline', () => ({
  shouldSkipForOffline: () => false,
}));
const mockSearchNames = jest.fn();
jest.mock('@/services/envoi', () => ({
  EnvoiService: {
    forNetwork: () => ({
      searchNames: mockSearchNames,
      getNames: async () => new Map(),
    }),
  },
  getEnvoi: () => ({
    getNames: async () => new Map(),
    getAvatarUrl: async () => null,
    getName: async () => null,
  }),
}));
jest.mock('@/services/messaging', () => ({
  __esModule: true,
  default: {
    isKeyRegistered: async () => true,
    clearKeyCache: () => {},
    getKeyRing: async (accountAddress: string) => ({
      accountAddress,
      complete: true,
    }),
  },
}));
const mockBuild = jest.fn(),
  mockCheck = jest.fn(),
  mockCreator = jest.fn(),
  mockQuote = jest.fn(),
  mockSeen = jest.fn(),
  mockSync = jest.fn(),
  mockSave = jest.fn();
jest.mock('@/services/messaging/groups/create', () => ({
  ...jest.requireActual('@/services/messaging/groups/create'),
  buildGroupCreation: (...args: unknown[]) => mockBuild(...args),
  readMember: (address: string) => mockCheck(address),
  checkCreator: (address: string) => mockCreator(address),
  quoteCreation: (...args: unknown[]) => mockQuote(...args),
  waitForCreation: (...args: unknown[]) => mockSeen(...args),
}));
jest.mock('@/services/messaging/groups', () => ({
  GroupService: { syncAccount: (...args: unknown[]) => mockSync(...args) },
}));
jest.mock('@/services/messaging/groups/storage', () => ({
  readBlocked: async () => [],
  readAccountGroups: async () => ({ groups: {} }),
  updateAccountGroups: (...args: unknown[]) => mockSave(...args),
}));
const owner = makeAccount('creator'),
  account = owner.addr,
  group = makeAddress('group');
const networkId = messagingNetworkId();
const tx = paymentTxn(account, { receiver: group }),
  signed = tx.signTxn(owner.sk);
const built = {
  account,
  group,
  networkId,
  transactions: [algosdk.bytesToBase64(tx.toByte())],
  auth: account,
  lastValid: 200n,
};
const friends = Array.from({ length: 16 }, (_, i) => ({
  id: '' + i,
  address: makeAddress(i),
  envoiName: ['Alice', 'Bob', 'Carol'][i] ?? 'Friend ' + i,
  addedAt: 0,
  isFavorite: false,
  profileLastUpdated: 0,
}));
const alice = friends[0].address;
const found = {
  account: {
    groups: { [group]: { creator: account, createRound: 1, state: 'joined' } },
  },
  failed: [],
};
const member = (address: string) => ({ account: address, signer: address });
const confirmed = { confirmed: true, txId: 'tx' };
function paused() {
  let finish!: () => void;
  const wait = new Promise<void>((resolve) => {
    finish = resolve;
  });
  return { wait, finish };
}
beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  jest.spyOn(Toast, 'show').mockImplementation(() => {});
  AppLockSignal.setUnlocked(true);
  useNetworkStore.setState({ currentNetwork: networkId });
  useExperimentalStore.setState({ messagingEnabled: true });
  useWalletStore.setState({
    wallet: {
      accounts: [
        {
          address: account,
          type: AccountType.STANDARD,
          id: 'me',
          label: 'Main',
        },
      ],
      activeAccountId: 'me',
    } as Wallet,
  });
  useFriendsStore.setState({
    isInitialized: true,
    friends: friends.slice(0, 3),
  });
  mockCreator.mockReset().mockImplementation(async () => member(account));
  mockCheck.mockReset().mockImplementation(async (address) => member(address));
  mockQuote.mockReset().mockResolvedValue(2000n);
  mockBuild.mockReset().mockImplementation(async () => {
    registerWalletBuiltGroup(built.transactions, networkId);
    return built;
  });
  mockSave.mockReset().mockImplementation(async (_, edit) => {
    const data = { discovered: true };
    edit(data);
    return data;
  });
  mockSubmit.mockReset().mockResolvedValue(confirmed);
  mockSeen.mockReset().mockResolvedValue(undefined);
  mockSync.mockReset().mockResolvedValue(found);
});
afterEach(async () => {
  await act(async () => AppLockSignal.setUnlocked(false));
  pendingCreations.clear();
  clearAllNavigationCallbacks();
  jest.restoreAllMocks();
});
function tree(Screen: React.ComponentType, top = 0) {
  return (
    <SafeAreaProvider
      initialMetrics={{
        frame: { width: 375, height: 800, x: 0, y: 0 },
        insets: { left: 0, right: 0, top, bottom: 0 },
      }}
    >
      <ThemeProvider>
        <Screen />
      </ThemeProvider>
    </SafeAreaProvider>
  );
}
async function mount(inTabs = false) {
  const group = tree(NewGroupScreen);
  await render(
    inTabs ? <TabBarInsets bottom={34}>{group}</TabBarInsets> : group
  );
}
const press = (label: string) => fireEvent.press(screen.getByLabelText(label));
const pick = (name: string) => fireEvent.press(screen.getByText(name));
const next = () => screen.getByLabelText('Next');
const create = () => screen.getByLabelText('Create group');
const type = (name: string) =>
  fireEvent.changeText(screen.getByLabelText('Group name'), name);
const search = (query: string) =>
  fireEvent.changeText(
    screen.getByPlaceholderText('Address or Envoi name'),
    query
  );
async function details(n = 2, inTabs = false) {
  if (n > 4) useFriendsStore.setState({ friends });
  await mount(inTabs);
  for (const f of friends.slice(0, n - 1)) await pick(f.envoiName);
  await press('Next');
}
async function draft() {
  await details();
  await type('  Picnic  ');
  await press('Decrease approvals');
}
function callbacks() {
  expect(mockNav.navigate).toHaveBeenCalledWith(
    'UniversalTransactionSigning',
    expect.objectContaining({ title: 'Create group' })
  );
  return getNavigationCallbacks(
    mockNav.navigate.mock.calls.at(-1)![1].callbackId
  )!;
}
const leftReview = jest.fn(() => true);
function submit() {
  return callbacks().onSuccess!(
    { signedTransactions: [signed], lapseEpoch: lapseEpoch() },
    { ...mockNav, goBack: leftReview, canGoBack: () => true }
  );
}
function kept() {
  expect(screen.getByDisplayValue('  Picnic  ')).toBeTruthy();
  expect(screen.getByText(/^1 of 2 people/)).toBeTruthy();
  expect(create()).toBeEnabled();
  expect(pendingCreations.has(account)).toBe(false);
}
it.each([
  ['android', 'height'],
  ['ios', 'padding'],
] as const)('New group keyboard avoidance on %s', async (os, behavior) => {
  jest.replaceProperty(Platform, 'OS', os);
  const view = jest.spyOn(KeyboardAvoidingView.prototype, 'render');
  await render(
    <TabBarInsets bottom={34}>{tree(NewGroupScreen, 40)}</TabBarInsets>
  );
  const props = view.mock.contexts.at(-1)!.props;
  expect(props.enabled).not.toBe(false);
  expect(props).toMatchObject({ behavior, keyboardVerticalOffset: 40 });
  await expectTabKeyboardSpacer(110);
});
function detailsScrollView() {
  let scroll = screen.getByLabelText('Group name');
  while (scroll.type !== 'RCTScrollView') scroll = scroll.parent!;
  return scroll;
}
it('keeps Create group in a footer after the details scroll view in tabs', async () => {
  await details(2, true);
  const scroll = detailsScrollView();
  expect(scroll).not.toContainElement(create());
  const footer = screen.getByTestId('new-group-footer');
  expect(footer).toContainElement(create());
  const siblings = scroll.parent!.children;
  expect(siblings[siblings.indexOf(scroll) + 1]).toBe(footer);
});
it('clears the tab bar below Create group only while the keyboard is hidden', async () => {
  await details(2, true);
  await expectTabKeyboardSpacer(110);
});
it('keeps the tab inset out of the details scroll padding', async () => {
  await details(2, true);
  const content = StyleSheet.flatten(
    detailsScrollView().props.contentContainerStyle
  );
  expect(content.paddingBottom).toBe(lightTheme.spacing.xxl);
});
it('reserves no space below Create group outside tabs', async () => {
  await details();
  await expectTabKeyboardSpacer(0);
});
it('opens New group only from an empty search and checks pending again on focus', async () => {
  const v = await render(tree(NewMessageScreen));
  await press('New group');
  expect(mockNav.navigate).toHaveBeenCalledWith('NewGroup');
  await search('A');
  expect(screen.queryByLabelText('New group')).toBeNull();
  await search('');
  pendingCreations.set(account, { group, lastValid: 100n });
  mockFocus++;
  await v.rerender(tree(NewMessageScreen));
  expect(
    screen.getByText('Your last group is still being confirmed.')
  ).toBeTruthy();
  expect(screen.getByRole('button', { name: /New group/ })).toBeDisabled();
});
it.each([
  ['none', "Alice hasn't enabled encrypted messaging yet."],
  ['v1-only', 'Alice needs to update their chat key first.'],
  ['out-of-date', "Alice changed keys and hasn't updated chat yet."],
  [
    'falcon',
    "Alice's account uses a post-quantum key, which can't sign in groups yet.",
  ],
  ['unchecked', "Alice's chat key can't be checked on this device."],
  ['failed', "Couldn't check Alice. Try again."],
] as const)(
  'keeps %s visible after searching for another person',
  async (reason, copy) => {
    mockCheck.mockRejectedValueOnce(new GroupMemberError(alice, reason));
    await mount();
    expect(next()).toBeDisabled();
    await pick('Alice');
    expect(
      screen.getByLabelText(
        new RegExp('^Alice, .*' + copy.replace(/[.]/g, '\\.'))
      )
    ).toBeTruthy();
    await search('Bob');
    expect(screen.queryByLabelText(/^Alice,/)).toBeNull();
    expect(screen.getByText(copy)).toBeTruthy();
    expect(next()).toBeDisabled();
    if (reason === 'failed') {
      await press('Retry');
      expect(next()).toBeEnabled();
    }
  }
);
it.each(['Main', 'Bob'])(
  'detects a signer shared with %s until removal',
  async (other) => {
    await mount();
    if (other === 'Bob') await pick('Bob');
    mockCheck.mockResolvedValueOnce({
      signer: other === 'Main' ? account : friends[1].address,
    });
    await pick('Alice');
    expect(
      screen.getAllByText(
        `Alice and ${other} are signed for by the same key, so only one of them can be in the group.`
      ).length
    ).toBeGreaterThan(0);
    expect(next()).toBeDisabled();
    if (other === 'Main') await pick('Bob');
    await press(other === 'Main' ? 'Remove Alice' : 'Remove Bob');
    expect(next()).toBeEnabled();
  }
);
it.each([
  [
    'falcon',
    "This account uses a post-quantum key, which can't sign in groups yet. Switch to a standard account to create a group.",
  ],
  ['out-of-date', 'Update your chat key before you create a group.'],
  [
    'failed',
    "Couldn't check your chat key. Check your connection and try again.",
  ],
] as const)('checks the creator on open for %s', async (reason, copy) => {
  mockCreator.mockRejectedValueOnce(new GroupMemberError(account, reason));
  await mount();
  expect(screen.getByText(copy)).toBeTruthy();
  await pick('Alice');
  expect(next()).toBeDisabled();
  if (reason === 'failed') {
    await press('Retry');
    expect(next()).toBeEnabled();
  }
  if (reason === 'out-of-date') {
    await press('Open Messages');
    expect(mockNav.popTo).toHaveBeenCalledWith('MessagesInbox');
  }
});
it('shows search results before chosen people', async () => {
  const address = makeAddress('result');
  mockSearchNames.mockResolvedValueOnce([{ address, name: 'Result' }]);
  await mount();
  await pick('Alice');
  await search('result');
  const row = await screen.findByLabelText(`Result, ${formatAddress(address)}`);
  const chip = screen.getByLabelText('Remove Alice');
  const buttons = screen.getAllByRole('button');
  expect(buttons.indexOf(row)).toBeGreaterThanOrEqual(0);
  expect(buttons.indexOf(row)).toBeLessThan(buttons.indexOf(chip));
});
it('shows chosen people before the Friends heading and rows after clearing search', async () => {
  await mount();
  await pick('Alice');
  await search('Bob');
  await search('');
  expect(
    screen
      .getAllByText(/^(Alice|Friends|Bob|Carol)$/)
      .map((text) => text.props.children)
  ).toEqual(['Alice', 'Friends', 'Alice', 'Bob', 'Carol']);
});
it('scrolls to the top only when the trimmed query changes', async () => {
  await mount();
  const scrollTo = jest.spyOn(ScrollView.prototype, 'scrollTo').mockClear();
  await search('B');
  expect(scrollTo).toHaveBeenCalledWith({ y: 0, animated: false });
  await search('Bo');
  expect(scrollTo).toHaveBeenCalledTimes(2);
  await pick('Bob');
  await press('Remove Bob');
  await search(' Bo ');
  expect(scrollTo).toHaveBeenCalledTimes(2);
  await search('');
  expect(scrollTo).toHaveBeenCalledTimes(3);
});
it('accepts pasted addresses and excludes the creator', async () => {
  await mount();
  await search(account);
  expect(screen.queryByText(formatAddress(account))).toBeNull();
  const address = makeAddress('typed');
  await search(' ' + address + ' ');
  await pick(formatAddress(address));
  expect(mockCheck).toHaveBeenCalledWith(address);
  expect(next()).toBeEnabled();
});
it('counts the creator toward the limit and keeps selected people removable', async () => {
  useFriendsStore.setState({ friends });
  await mount();
  for (const f of friends.slice(0, 15)) await pick(f.envoiName);
  expect(
    screen.getAllByText('A group can have up to 16 people, including you.')
      .length
  ).toBeGreaterThan(0);
  await pick('Friend 15');
  expect(mockCheck).toHaveBeenCalledTimes(15);
  await press('Remove Alice');
  await pick('Friend 15');
  expect(mockCheck).toHaveBeenCalledTimes(16);
});
it.each([
  [2, 2],
  [3, 2],
  [4, 3],
  [16, 9],
])('defaults for %i people', async (n, k) => {
  await details(n);
  expect(
    screen.getByText(
      `${k} of ${n} people must approve anything the group does with its funds. Members can change this later, if enough of them approve.`
    )
  ).toBeTruthy();
});
it('follows membership until edited and clamps on removal', async () => {
  await details(4);
  await press('Go back');
  await press('Remove Carol');
  await press('Next');
  expect(screen.getByText(/^2 of 3 people/)).toBeTruthy();
  await press('Increase approvals');
  expect(screen.getByLabelText('Increase approvals')).toBeDisabled();
  await press('Go back');
  await press('Remove Bob');
  await press('Next');
  expect(screen.getByText(/^2 of 2 people/)).toBeTruthy();
  await press('Decrease approvals');
  await press('Go back');
  await pick('Bob');
  await press('Next');
  expect(screen.getByText(/^1 of 3 people/)).toBeTruthy();
});
it('brings a chosen approval count back with the people it needs', async () => {
  await details(3);
  await press('Increase approvals');
  expect(screen.getByText(/^3 of 3 people/)).toBeTruthy();
  await press('Go back');
  await press('Remove Bob');
  await press('Remove Alice');
  await pick('Alice');
  await press('Next');
  expect(screen.getByText(/^2 of 2 people/)).toBeTruthy();
  await press('Go back');
  await pick('Bob');
  await press('Next');
  expect(screen.getByText(/^3 of 3 people/)).toBeTruthy();
});
it('shows all warnings and avoids technical terminology on both steps', async () => {
  await mount();
  const forbidden = /multisig|epoch|auth address/i;
  expect(JSON.stringify(screen.toJSON())).not.toMatch(forbidden);
  await pick('Alice');
  await press('Next');
  expect(
    screen.getByText(
      "Everyone must approve. If one person loses their key, the group's funds are locked for good."
    )
  ).toBeTruthy();
  await press('Decrease approvals');
  expect(
    screen.getByText('Any one person can act for the group alone.')
  ).toBeTruthy();
  expect(
    screen.getByText(
      'Everyone you invite can read this chat from the start, even before they join. Who is in the group is visible on the blockchain.'
    )
  ).toBeTruthy();
  expect(
    screen.getByText('Funds in a group move only when enough members approve.')
  ).toBeTruthy();
  expect(JSON.stringify(screen.toJSON())).not.toMatch(forbidden);
});
it('validates the cleaned name by code point and UTF-8 size', async () => {
  await details();
  expect(create()).toBeDisabled();
  const invalid = 'Use letters, numbers or emoji.';
  expect(screen.queryByText(invalid)).toBeNull();
  for (const name of ['a'.repeat(32), 'é'.repeat(32), '😀'.repeat(16)]) {
    await type(name);
    expect(create()).toBeEnabled();
  }
  for (const name of ['a'.repeat(33), '界'.repeat(22)]) {
    await type(name);
    expect(create()).toBeDisabled();
    expect(screen.getByText('This name is too long.')).toBeTruthy();
  }
  for (const name of ['  ', 'abc\u0001', 'a\nb', '\tname', 'a\u200b']) {
    await type(name);
    expect(create()).toBeDisabled();
    expect(screen.getByText(invalid)).toBeTruthy();
  }
  await type('');
  expect(create()).toBeDisabled();
  expect(screen.queryByText(invalid)).toBeNull();
});
it('quotes on entry and retries, with no fee required or request per letter', async () => {
  mockQuote.mockRejectedValueOnce(Error());
  await details();
  expect(screen.getByText("Network fee: couldn't be checked.")).toBeTruthy();
  await type('Hi');
  expect(create()).toBeEnabled();
  await press('Retry');
  expect(screen.getByText('Network fee: about 0.002 VOI.')).toBeTruthy();
  const calls = mockQuote.mock.calls.length;
  await type('Hey');
  await type('Hello');
  await type('Hello world');
  expect(mockQuote.mock.calls.length - calls).toBeLessThan(3);
  await screen.findByText('Network fee: about 0.002 VOI.');
  expect(mockQuote).toHaveBeenLastCalledWith(account, 2, 11);
});
it.each([true, false])(
  'ignores an older check after removal, reselected=%s',
  async (reselect) => {
    const p = paused();
    mockCheck.mockImplementationOnce(async () => {
      await p.wait;
      throw new GroupMemberError(alice, 'none');
    });
    await mount();
    await pick('Alice');
    expect(screen.getByLabelText(/^Alice, .*Checking/)).toBeTruthy();
    expect(next()).toBeDisabled();
    await press('Remove Alice');
    await pick(reselect ? 'Alice' : 'Bob');
    await act(async () => p.finish());
    expect(next()).toBeEnabled();
    expect(screen.queryByText(/hasn't enabled/)).toBeNull();
  }
);
it('runs at most four checks including the creator', async () => {
  const p = paused();
  useFriendsStore.setState({ friends: friends.slice(0, 6) });
  mockCreator.mockReturnValueOnce(p.wait.then(() => member(account)));
  mockCheck.mockImplementation(async (address) => {
    await p.wait;
    return member(address);
  });
  await mount();
  for (const f of friends.slice(0, 6)) await pick(f.envoiName);
  expect(mockCheck).toHaveBeenCalledTimes(3);
  await act(async () => p.finish());
  expect(mockCheck).toHaveBeenCalledTimes(6);
  expect(next()).toBeEnabled();
});
it('builds and reviews once on a double press and saves discovery before submit', async () => {
  const p = paused();
  mockBuild.mockImplementationOnce(async () => {
    await p.wait;
    registerWalletBuiltGroup(built.transactions, networkId);
    return built;
  });
  await draft();
  await press('Create group');
  await press('Preparing...');
  expect(mockBuild).toHaveBeenCalledTimes(1);
  expect(mockBuild).toHaveBeenCalledWith({
    account,
    members: [account, alice],
    name: 'Picnic',
    threshold: 1,
  });
  await act(async () => p.finish());
  expect(mockNav.navigate).toHaveBeenCalledTimes(1);
  const saving = paused();
  const data = { discovered: true };
  mockSave.mockImplementationOnce(async (_, edit) => {
    edit(data);
    await saving.wait;
  });
  let job!: Promise<void>;
  await act(async () => {
    job = submit();
  });
  expect(pendingCreations.get(account)).toMatchObject({
    group,
    lastValid: 200n,
  });
  expect(data.discovered).toBe(false);
  expect(mockSubmit).not.toHaveBeenCalled();
  await act(async () => {
    saving.finish();
    await job;
  });
  expect(mockSubmit).toHaveBeenCalledTimes(1);
  expect(Toast.show).toHaveBeenCalledWith(
    expect.objectContaining({ text1: 'Group created' })
  );
  expect(mockSeen).toHaveBeenCalledTimes(1);
  expect(mockSync).toHaveBeenCalledTimes(1);
  expect(mockSeen.mock.invocationCallOrder[0]).toBeLessThan(
    mockSync.mock.invocationCallOrder[0]
  );
  expect(mockNav.replace).toHaveBeenCalledWith('GroupChat', {
    groupAddress: group,
  });
});
it('opens the confirmed group even when the first refresh misses it', async () => {
  mockSync.mockResolvedValueOnce({ account: { groups: {} }, failed: [] });
  await draft();
  await press('Create group');
  await act(submit);
  expect(mockSync).toHaveBeenCalledTimes(1);
  expect(mockNav.replace).toHaveBeenCalledWith('GroupChat', {
    groupAddress: group,
  });
  expect(mockNav.popTo).not.toHaveBeenCalled();
});
it('holds an unconfirmed creation and prevents a second submit', async () => {
  mockSubmit.mockResolvedValueOnce({ ...confirmed, confirmed: false });
  await draft();
  await press('Create group');
  await act(submit);
  expect(Alert.alert).toHaveBeenCalledWith(
    PENDING_TRANSACTION_ALERT.title,
    PENDING_TRANSACTION_ALERT.message
  );
  expect(mockNav.popTo).toHaveBeenCalledWith('MessagesInbox');
  expect(pendingCreations.get(account)).toEqual({
    group,
    lastValid: 200n,
    txId: 'tx',
  });
  await act(submit);
  expect(mockSubmit).toHaveBeenCalledTimes(1);
  expect(mockSeen).not.toHaveBeenCalled();
});
it('drops the hold without sending on write failure', async () => {
  mockSave.mockRejectedValueOnce(Error('disk full'));
  await draft();
  await press('Create group');
  await act(submit);
  expect(mockSubmit).not.toHaveBeenCalled();
  kept();
});
it.each([
  new TransactionRejectedError('tx', 'overspend'),
  new TransactionExpiredError('tx', 200n),
])('keeps the draft after $name', async (error) => {
  mockSubmit.mockRejectedValueOnce(error);
  await draft();
  await press('Create group');
  await act(submit);
  expect(Alert.alert).toHaveBeenCalledWith(
    "Group wasn't created",
    toErrorAlert(error).message
  );
  kept();
});
it.each(['reject', 'back'])('keeps the draft on review %s', async (action) => {
  await draft();
  await press('Create group');
  if (action === 'reject') await callbacks().onReject!();
  mockFocus++;
  await screen.rerender(tree(NewGroupScreen));
  kept();
  expect(mockSubmit).not.toHaveBeenCalled();
});
it.each([true, false])(
  'returns to the failed member after build, own=%s',
  async (own) => {
    mockBuild.mockRejectedValueOnce(
      new GroupMemberError(own ? account : alice, 'out-of-date')
    );
    await draft();
    await press('Create group');
    expect(
      screen.getAllByText(
        own
          ? 'Update your chat key before you create a group.'
          : "Alice changed keys and hasn't updated chat yet."
      ).length
    ).toBeGreaterThan(0);
    expect(next()).toBeDisabled();
    expect(mockNav.navigate).not.toHaveBeenCalled();
    if (!own) {
      await press('Remove Alice');
      await pick('Bob');
      await press('Next');
      kept();
    }
  }
);
describe.each(['lock', 'leave'])('%s while waiting', (action) => {
  it.each(['build', 'save', 'submit', 'indexer', 'refresh'])(
    'does not navigate after %s',
    async (stage) => {
      const p = paused();
      const target = {
        build: mockBuild,
        save: mockSave,
        submit: mockSubmit,
        indexer: mockSeen,
        refresh: mockSync,
      }[stage]!;
      const original = target.getMockImplementation()!;
      target.mockImplementationOnce(async (...args) => {
        await p.wait;
        return original(...args);
      });
      await draft();
      await press('Create group');
      let job: Promise<void> | undefined;
      if (stage !== 'build')
        await act(async () => {
          job = submit();
        });
      expect(target).toHaveBeenCalledTimes(1);
      if (action === 'leave') await screen.unmount();
      else
        await act(async () => {
          AppLockSignal.setUnlocked(false);
          AppLockSignal.setUnlocked(true);
        });
      await act(async () => {
        p.finish();
        await job;
      });
      if (job) expect(leftReview).toHaveBeenCalledTimes(1);
      expect(mockNav.replace).not.toHaveBeenCalled();
      expect(mockNav.popTo).not.toHaveBeenCalled();
      if (stage === 'build') expect(mockNav.navigate).not.toHaveBeenCalled();
      if (action === 'lock') {
        expect(screen.queryByDisplayValue('  Picnic  ')).toBeNull();
        expect(screen.queryByLabelText('Remove Alice')).toBeNull();
        if (stage === 'save') expect(mockSubmit).not.toHaveBeenCalled();
      }
    }
  );
});

it('says that the group was created after the unlock when the app locked while it was sent', async () => {
  const p = paused();
  mockSubmit.mockReturnValueOnce(p.wait.then(() => confirmed));
  await draft();
  await press('Create group');
  let job!: Promise<void>;
  await act(async () => {
    job = submit();
  });
  expect(mockSubmit).toHaveBeenCalledTimes(1);
  await act(async () => AppLockSignal.setUnlocked(false));
  await act(async () => {
    p.finish();
    await job;
  });
  expect(Toast.show).not.toHaveBeenCalled();
  await act(async () => AppLockSignal.setUnlocked(true));
  expect(Toast.show).toHaveBeenCalledTimes(1);
  expect(Toast.show).toHaveBeenCalledWith(
    expect.objectContaining({ text1: 'Group created' })
  );
});

it('lets other groups be sent while it looks for the new one', async () => {
  const p = paused();
  mockSeen.mockReturnValueOnce(p.wait);
  await draft();
  await press('Create group');
  await act(submit);
  expect(mockSeen).toHaveBeenCalledTimes(1);
  expect(isGroupSendInFlight()).toBe(false);
  expect(screen.getByLabelText('Opening...')).toBeDisabled();
  expect(mockNav.replace).not.toHaveBeenCalled();
  await act(async () => p.finish());
  expect(mockNav.replace).toHaveBeenCalledTimes(1);
});
it('keeps a second review from submitting while the first is being sent', async () => {
  const p = paused();
  mockSubmit.mockReturnValueOnce(p.wait.then(() => confirmed));
  await draft();
  await press('Create group');
  const first = callbacks();
  await act(async () => {
    mockFocus++;
    await screen.rerender(tree(NewGroupScreen));
  });
  await press('Create group');
  const second = callbacks();
  expect(first).not.toBe(second);
  const result = { signedTransactions: [signed], lapseEpoch: lapseEpoch() };
  let job!: Promise<void>;
  await act(async () => {
    job = first.onSuccess!(result);
  });
  expect(mockSubmit).toHaveBeenCalledTimes(1);
  pendingCreations.delete(account);
  const another = second.onSuccess!(result);
  await act(async () => {
    p.finish();
    await Promise.all([another, job]);
  });
  expect(mockSubmit).toHaveBeenCalledTimes(1);
});
it('does not open review after backing out of details during the build', async () => {
  const p = paused();
  mockBuild.mockImplementationOnce(async () => {
    await p.wait;
    registerWalletBuiltGroup(built.transactions, networkId);
    return built;
  });
  await draft();
  await press('Create group');
  await press('Go back');
  await act(async () => p.finish());
  expect(mockNav.navigate).not.toHaveBeenCalled();
  expect(screen.getByLabelText('Remove Alice')).toBeTruthy();
});
it('rejects a signed payment different from the review before saving or sending', async () => {
  await draft();
  await press('Create group');
  const different = paymentTxn(account, { amount: 1 }).signTxn(owner.sk);
  await act(async () =>
    callbacks().onSuccess!({ signedTransactions: [different] })
  );
  expect(mockSave).not.toHaveBeenCalled();
  expect(mockSubmit).not.toHaveBeenCalled();
  expect(Alert.alert).toHaveBeenCalledWith(
    "Group wasn't created",
    expect.stringContaining('reviewed')
  );
  kept();
});
it('keeps an uncertain submission pending across an account switch', async () => {
  mockSubmit.mockRejectedValueOnce(Error('offline'));
  await draft();
  await press('Create group');
  await act(submit);
  expect(Alert.alert).toHaveBeenCalledWith(
    PENDING_TRANSACTION_ALERT.title,
    PENDING_TRANSACTION_ALERT.message
  );
  await act(async () => {
    useWalletStore.setState({
      wallet: {
        accounts: [{ address: alice, type: AccountType.STANDARD, id: 'other' }],
        activeAccountId: 'other',
      } as Wallet,
    });
  });
  expect(pendingCreations.has(account)).toBe(true);
  expect(pendingCreations.has(alice)).toBe(false);
  expect(screen.queryByDisplayValue('  Picnic  ')).toBeNull();
  expect(screen.queryByLabelText('Remove Alice')).toBeNull();
});

it('identifies a friend and a same-named search result in rows, chips and the shared signer reason', async () => {
  const address = makeAddress('other');
  const short = formatAddress(address);
  mockSearchNames.mockResolvedValueOnce([
    { address, name: 'Al\u200bice\u202e' },
  ]);
  mockCheck.mockResolvedValue(member(alice));
  await mount();
  expect(screen.getAllByText('Friend')).toHaveLength(3);
  await press(`Alice, ${formatAddress(alice)}, Friend`);
  await search('other');
  const row = await screen.findByLabelText(`Alice, ${short}`);
  await fireEvent.press(row);
  expect(screen.getByLabelText('Remove Alice')).toBeTruthy();
  const remote = `Alice (${short})`;
  expect(screen.getByLabelText(`Remove ${remote}`)).toBeTruthy();
  expect(screen.getByText(remote)).toBeTruthy();
  await search('');
  expect(
    screen.getByText(
      `${remote} and Alice are signed for by the same key, so only one of them can be in the group.`
    )
  ).toBeTruthy();
});

it('cleans a long search name and lets the address wrap in the chip and reason', async () => {
  const address = makeAddress('long');
  mockSearchNames.mockResolvedValueOnce([
    { address, name: '\u202e' + 'W'.repeat(200) },
  ]);
  mockCheck.mockRejectedValueOnce(new GroupMemberError(address, 'none'));
  await mount();
  await search('long');
  const clean = 'W'.repeat(60);
  const who = `${clean} (${formatAddress(address)})`;
  await fireEvent.press(await screen.findByText(clean));
  expect(screen.getByText(who).props.numberOfLines).toBeUndefined();
  await search('');
  expect(
    screen.getByText(`${who} hasn't enabled encrypted messaging yet.`)
  ).toBeTruthy();
});
