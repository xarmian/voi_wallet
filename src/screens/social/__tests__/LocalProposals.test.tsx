import {
  deferred,
  disk,
  history,
  known,
  lastRound,
  page,
  row,
  rows,
} from '@/services/messaging/groups/__tests__/reads';
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { ThemeProvider } from '@/contexts/ThemeContext';
import { b, ring } from '@/services/messaging/groups/__tests__/fixtures';
import {
  bodies,
  carried,
  group,
  params,
  pay,
  signatures,
} from '@/services/messaging/groups/__tests__/proposalFixtures';
import messaging from '@/services/messaging';
import { GroupService } from '@/services/messaging/groups';
import {
  clearGroupSession,
  groupSession,
} from '@/services/messaging/groups/session';
import * as send from '@/services/messaging/groups/send';
import * as proposals from '@/services/messaging/groups/proposals';
import {
  approveProposal,
  proposeToGroup,
} from '@/services/messaging/groups/approve';
import { NetworkService } from '@/services/network';
import { runWipeResets } from '@/services/wipe/gate';
import { AppLockSignal } from '@/services/secure/appLockState';
import { SecureKeyManager } from '@/services/secure/keyManager';
import {
  registerFreshAuthPrompter,
  withFreshAuth,
} from '@/services/secure/freshAuth';
import { useGroupsStore } from '@/store/groupsStore';
import { useWalletStore } from '@/store/walletStore';
import { AccountType, type Wallet } from '@/types/wallet';
import { holdDraft } from '../useGroupProposals';
import { groupTimeline } from '../groupTimeline';
import GroupChatScreen from '../GroupChatScreen';
import GroupProposalReviewScreen from '../GroupProposalReviewScreen';

jest.mock('react-native-reanimated', () =>
  require('react-native-reanimated/mock')
);
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('@/components/account/AccountAvatar', () => () => null);
jest.mock('@/components/social/MessageInput', () => () => null);
jest.mock('@/components/social/MessagingInfoModal', () => () => null);
jest.mock('../ChatKeyBanner', () => ({ ChatKeyBanner: () => null }));
jest.mock('../useGroupComposer', () => ({
  useGroupComposer: () => ({ registration: {}, leftOut: [] }),
}));
jest.mock('../useMemberNames', () => ({
  useMemberNames: () => (address: string) => address,
}));
const mockPop = jest.fn();
const mockInput = { account: b.addr, group, id: pay().txID(), maxFee: 1000n };
jest.mock('@react-navigation/native', () => ({
  ...jest.requireActual('@react-navigation/native'),
  useNavigation: () => ({ pop: mockPop, isFocused: () => true }),
  useRoute: () => ({ params: { proposalId: mockInput.id, mode: 'propose' } }),
  useFocusEffect: (effect: () => void) =>
    require('react').useEffect(effect, [effect]),
}));
jest.mock('../GroupRoute', () => ({
  GroupRoute: ({ screen: Screen }: any) => (
    <Screen group={mockInput.group} address={mockInput.account} ready />
  ),
  useGroupRead: () => ({ finished: true }),
}));
jest.mock('@/services/messaging/groups/sendReads', () => ({
  ...jest.requireActual('@/services/messaging/groups/sendReads'),
  checkSend: async () => ({ quote: { total: 1000n } }),
}));

const draft = {
  ...mockInput,
  description: 'Trip fare',
  txns: [pay()],
  window: 1 as const,
};
const store = useGroupsStore.getState;
const thread = () => store().groups[group];
const cards = () =>
  groupTimeline(thread(), b.addr).filter((item) => item.kind === 'proposal');
const post = jest.fn();
const sign = jest.fn();
const submit = jest.fn();
const prompt = jest.fn();
const confirmed = { confirmed: true, txId: 'note', fee: 1000n };
let unregister: () => void;
let setup: Awaited<ReturnType<typeof history>>;
jest.setTimeout(30000);
beforeEach(async () => {
  runWipeResets();
  setup = await history();
  useWalletStore.setState({
    wallet: {
      activeAccountId: b.addr,
      accounts: [{ id: b.addr, address: b.addr, type: AccountType.STANDARD }],
    } as Wallet,
  });
  submit.mockReset().mockResolvedValue({ confirmed: true, txId: mockInput.id });
  jest.spyOn(NetworkService, 'getInstance').mockReturnValue({
    ...NetworkService.getInstance(),
    getSuggestedParams: async () => params,
    getAccountBalance: async () => ({
      address: group,
      amount: 500000000n,
      assets: [],
    }),
    submitTransaction: submit,
  } as unknown as NetworkService);
  jest.spyOn(messaging, 'getKeyRing').mockResolvedValue(ring as never);
  jest.spyOn(messaging, 'isKeyRegistered').mockResolvedValue(true);
  unregister = registerFreshAuthPrompter(
    prompt.mockReset().mockResolvedValue(true)
  );
  jest
    .spyOn(send, 'sendProposalNote')
    .mockImplementation(post.mockReset().mockResolvedValue(confirmed));
  jest
    .spyOn(SecureKeyManager, 'signGroupApproval')
    .mockImplementation(
      sign.mockReset().mockResolvedValue(signatures([pay()], b))
    );
  await GroupService.discover(ring, known);
  await store().openGroup(group);
});
afterEach(() => {
  unregister();
  clearGroupSession();
  jest.restoreAllMocks();
  jest.useRealTimers();
});
function mount(screen = <GroupChatScreen />) {
  return render(
    <SafeAreaProvider
      initialMetrics={{
        frame: { x: 0, y: 0, width: 375, height: 800 },
        insets: { top: 0, left: 0, right: 0, bottom: 0 },
      }}
    >
      <ThemeProvider>{screen}</ThemeProvider>
    </SafeAreaProvider>
  );
}
const propose = () =>
  withFreshAuth('propose_group_payment', (cap) => proposeToGroup(draft, cap));
const approve = () =>
  withFreshAuth('approve_group_payment', (cap) =>
    approveProposal(mockInput, cap)
  );

it('shows posting at handoff, then waiting, then one synced card with the same key', async () => {
  const delivered = deferred();
  const confirm = deferred();
  post.mockImplementationOnce(async (...args) => {
    args[6]?.('note');
    delivered.resolve();
    await confirm.promise;
    return confirmed;
  });
  const v = await mount();
  let returned = false;
  const work = propose().then(() => {
    returned = true;
  });
  try {
    await act(async () => delivered.promise);
    expect(v.queryByText('Posting proposal...')).toBeTruthy();
    expect(returned).toBe(true);
    expect(v.queryByLabelText('Approve')).toBeNull();
    expect(v.queryByLabelText('Reject')).toBeNull();
    expect(v.queryByText('No messages yet')).toBeNull();
    const key = cards()[0].id;
    await act(async () => confirm.resolve());
    expect(v.getByText('1 more needed')).toBeTruthy();
    expect(v.getByText(/Expires in about/)).toBeTruthy();
    expect(v.getByText('You approved.')).toBeTruthy();
    rows.push(row(carried(setup.create, post.mock.calls[0][2], b), 1));
    await act(async () => store().refresh());
    expect(cards().map((item) => item.id)).toEqual([key]);
    expect(thread().proposals).toHaveLength(1);
    expect(v.getAllByText(/Trip fare/)).toHaveLength(1);
    expect(groupSession(ring).get(group)?.localProposals.size).toBe(0);
  } finally {
    confirm.resolve();
    await work;
  }
});

it('retries a failed note with the held signatures and discards a second failure', async () => {
  post
    .mockRejectedValueOnce(Error('offline'))
    .mockRejectedValueOnce(Error('timeout'));
  await propose();
  const v = await mount();
  expect(v.queryByText("Couldn't post this proposal.")).toBeTruthy();
  await fireEvent.press(v.getByLabelText('Try again'));
  expect(post).toHaveBeenCalledTimes(2);
  expect(post.mock.calls[1][2]).toEqual(post.mock.calls[0][2]);
  expect(sign).toHaveBeenCalledTimes(1);
  expect(prompt).toHaveBeenCalledTimes(1);
  await fireEvent.press(v.getByLabelText('Discard'));
  expect(cards()).toHaveLength(0);
  expect(v.queryByText(/Trip fare/)).toBeNull();
});

it('polls every four seconds, warns after a minute and expires past the last valid round', async () => {
  jest.useFakeTimers();
  await propose();
  const v = await mount();
  page.mockClear();
  await act(async () => jest.advanceTimersByTimeAsync(4000));
  expect(page).toHaveBeenCalledTimes(1);
  await act(async () => jest.advanceTimersByTimeAsync(55999));
  expect(v.queryByText('Still waiting for the network...')).toBeNull();
  await act(async () => jest.advanceTimersByTimeAsync(1));
  expect(v.getByText('Still waiting for the network...')).toBeTruthy();
  lastRound.mockResolvedValue(params.lastValid + 1n);
  await act(async () => jest.advanceTimersByTimeAsync(4000));
  expect(cards()).toHaveLength(0);
  expect(groupSession(ring).get(group)?.localProposals.size).toBe(0);
});

it('clears local proposals on lock and never saves the draft', async () => {
  await propose();
  const live = groupSession(ring).get(group)!;
  expect(cards()).toHaveLength(1);
  expect([...disk.values()].join('')).not.toContain(draft.description);
  AppLockSignal.setUnlocked(false);
  expect(live.localProposals.size).toBe(0);
  expect(thread()).toBeUndefined();
});

it('keeps the local proposal out of verified events and threshold submission even with an early approval', async () => {
  const reduce = jest.spyOn(proposals, 'proposalStates');
  await propose();
  expect(cards()).toHaveLength(1);
  rows.push(
    row(
      carried(setup.create, {
        ...bodies()[1],
        signatures: signatures([pay()]),
      }),
      1
    )
  );
  await store().refresh();
  expect(
    reduce.mock.calls.flatMap(([events]) => events).some((e) => e.type === 6)
  ).toBe(false);
  expect(thread().proposals).toEqual([]);
  expect(submit).not.toHaveBeenCalled();
});

it('returns to the thread without an alert for an unconfirmed proposal', async () => {
  post.mockResolvedValueOnce({ ...confirmed, confirmed: false });
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const release = holdDraft(draft);
  mockPop.mockClear();
  try {
    const v = await mount(<GroupProposalReviewScreen />);
    await fireEvent.press(v.getByLabelText('Propose'));
    await act(async () => {});
    expect(mockPop).toHaveBeenCalledWith(2);
    expect(alert).not.toHaveBeenCalledWith(
      'Group payment',
      'Waiting for confirmation.'
    );
  } finally {
    release();
  }
});

it('shows the local approval immediately and keeps it after verification without counting it early', async () => {
  rows.push(row(carried(setup.create, bodies()[0]), 1));
  await store().refresh();
  const v = await mount();
  await act(async () => {
    await approve();
  });
  expect(v.queryByText('You approved.')).toBeTruthy();
  expect(v.queryByLabelText('Approve')).toBeNull();
  await act(async () => store().refresh());
  expect(thread().proposals[0].approvals.size).toBe(1);
  expect(submit).not.toHaveBeenCalled();
  rows.push(row(carried(setup.create, bodies()[1], b), 2));
  await act(async () => store().refresh());
  expect(thread().proposals[0].approvals.size).toBe(2);
  expect(v.getByText('You approved.')).toBeTruthy();
  expect(submit).toHaveBeenCalledTimes(1);
});

it('restores Send approval again when a handed-off approval fails', async () => {
  rows.push(row(carried(setup.create, bodies()[0]), 1));
  await store().refresh();
  const fail = deferred();
  const delivered = deferred();
  post.mockImplementationOnce(async (...args) => {
    args[6]?.('note');
    delivered.resolve();
    await fail.promise;
    throw Error('offline');
  });
  const v = await mount();
  const work = approve().catch(() => undefined);
  try {
    await act(async () => delivered.promise);
    expect(v.queryByText('You approved.')).toBeTruthy();
    await act(async () => fail.resolve());
    expect(v.getByLabelText('Send approval again')).toBeTruthy();
    expect(v.queryByText('You approved.')).toBeNull();
  } finally {
    fail.resolve();
    await work;
  }
});

it('checks a pending note by transaction ID when the initial confirmation wait ends', async () => {
  post.mockResolvedValueOnce({ ...confirmed, confirmed: false });
  const lookup = jest.fn(() => ({ do: async () => ({ confirmedRound: 30n }) }));
  Object.assign(NetworkService.getInstance(), {
    getAlgodClient: () => ({ pendingTransactionInformation: lookup }),
  });
  await propose();
  await store().refresh();
  expect(lookup).toHaveBeenCalledWith('note');
  const v = await mount();
  expect(v.getByText('1 more needed')).toBeTruthy();
  expect(thread().proposals).toEqual([]);
});
