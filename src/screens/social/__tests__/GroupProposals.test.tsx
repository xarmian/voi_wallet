import {
  changeTx,
  bigger,
  rotated,
  smaller,
  rawList,
} from '@/services/messaging/groups/__tests__/changeFixtures';
import { classifyChange } from '@/services/messaging/groups/changeShape';
import type { MemberAlert } from '@/services/messaging/groups/members';

import React from 'react';
import { AccountType, LedgerUserRejectedError } from '@/types/wallet';
import { Alert, KeyboardAvoidingView, StyleSheet } from 'react-native';
import algosdk from 'algosdk';
import * as pqFees from '@/services/transactions/pqFees';
import { proposalBytes } from '@/services/messaging/groups/groupKeys';
import { FALCON_FEE_MULTIPLIER } from '@/services/secure/falcon/postQuantum';
import { MessageFeeChangedError } from '@/services/messaging/types';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { expectTabKeyboardSpacer } from '@/__tests__/fixtures/expectTabKeyboardSpacer';
import { TabBarInsets } from '@/components/navigation/TabBarInsets';
import { lightTheme } from '@/constants/themes';
import { ThemeProvider } from '@/contexts/ThemeContext';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import {
  a,
  b,
  c,
  chat,
  created,
  list,
  outsider,
} from '@/services/messaging/groups/__tests__/fixtures';
import {
  bodies,
  ctx,
  group,
  params,
  pay,
  funded,
} from '@/services/messaging/groups/__tests__/proposalFixtures';
import { classifyProposal } from '@/services/messaging/groups/proposalShape';
import {
  type AnyState,
  type ProposalState,
  proposalStates,
  withProposalFacts,
} from '@/services/messaging/groups/proposals';
import { event } from '@/services/messaging/groups/__tests__/proposalEvents';
import { GroupHistory } from '@/services/messaging/groups/session';
import { registerFreshAuthPrompter } from '@/services/secure/freshAuth';
import { formatAddress } from '@/utils/address';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('react-native-reanimated', () =>
  require('react-native-reanimated/mock')
);
jest.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
jest.mock('@/components/account/AccountAvatar', () => () => null);
const mockNav = {
  navigate: jest.fn(),
  goBack: jest.fn(),
  pop: jest.fn(),
  popTo: jest.fn(),
  isFocused: () => true,
};
const mockApproveChange = jest.fn();
const mockReadMember = jest.fn();
const mockProposeChange = jest.fn();
let mockRoute: object | undefined;
jest.mock('@/services/messaging/groups/create', () => ({
  ...jest.requireActual('@/services/messaging/groups/create'),
  readMember: (account: string) => mockReadMember(account),
}));
const mockApprove = jest.fn();
const mockReject = jest.fn();
const mockWithdraw = jest.fn();
const mockCheckSend = jest.fn();
const mockSimulate = jest.fn();
jest.mock('@/services/messaging/groups/approve', () => ({
  ...jest.requireActual('@/services/messaging/groups/approve'),
  approveChange: (...args: unknown[]) => mockApproveChange(...args),
  proposeChange: (...args: unknown[]) => mockProposeChange(...args),
  rejectProposal: (...args: unknown[]) => mockReject(...args),
  withdrawProposal: (...args: unknown[]) => mockWithdraw(...args),
  approveProposal: (...args: unknown[]) => mockApprove(...args),
}));
jest.mock('@/services/messaging/groups/sendReads', () => ({
  checkSend: (...args: unknown[]) => mockCheckSend(...args),
}));
jest.mock('@react-navigation/native', () => ({
  ...jest.requireActual('@react-navigation/native'),
  useNavigation: () => mockNav,
  useRoute: () => ({
    params: {
      groupAddress: mockRow.group,
      proposalId: mockRow.proposals[0].view.id,
      mode: 'approve',
      ...mockRoute,
    },
  }),
  useFocusEffect: (effect: () => void) =>
    require('react').useEffect(effect, [effect]),
}));
jest.mock('../GroupRoute', () => ({
  GroupRoute: ({ screen: Screen }: any) => (
    <Screen group={mockRow.group} address={mockAccount} ready />
  ),
  useGroupRead: () => ({ finished: true }),
}));
jest.mock('../useMemberNames', () => ({ useMemberNames: () => mockNames }));
jest.mock('@/store/groupsStore', () => ({
  useGroupThread: () => mockRow,
  useGroupsStore: Object.assign(
    (selector: any) =>
      selector({ groups: { [mockRow.group]: mockRow }, account: mockAccount }),
    { getState: () => ({ account: mockAccount, refresh: async () => {} }) }
  ),
}));
jest.mock('@/services/network', () => ({
  NetworkService: {
    getInstance: () => ({
      getSuggestedParams: async () => mockParams,
      getLastRound: async () => 20n,
      getAlgodClient: () => ({
        simulateTransactions: (request: algosdk.modelsv2.SimulateRequest) => ({
          do: () => mockSimulate(request),
        }),
      }),
      getAccountBalance: async () => mockBalance,
      getAccountRekeyInfo: async () => ({ isRekeyed: false }),
    }),
  },
}));
jest.mock('@/services/secure/keyManager', () => ({
  SecureKeyManager: {
    resolveSigningRoute: async () => ({
      kind: 'standard',
      signingAddress: mockAccount,
    }),
  },
}));
let mockSignerType = AccountType.STANDARD;
jest.mock('@/store/walletStore', () => ({
  useWalletStore: (selector: any) =>
    selector({
      wallet: { accounts: [{ address: mockAccount, type: mockSignerType }] },
    }),
  useAccounts: () => [{ address: mockAccount, type: mockSignerType }],
}));
const mockParams = params;
const mockAccount = b.addr;
const mockNames = (address: string) =>
  address === a.addr
    ? 'Garden'
    : address === b.addr
      ? 'Me'
      : formatAddress(address);
const mockBalance = {
  address: group,
  amount: 200000000n,
  minBalance: 100000n,
  assets: [
    {
      assetType: 'arc200',
      assetId: 42,
      contractId: 42,
      name: 'Token',
      decimals: 6,
      amount: 1n << 133n,
    },
  ],
};
function proposal(txns = [pay()]): ProposalState {
  const view = classifyProposal(txns, ctx);
  if (view.kind === 'unsupported') throw Error('Invalid fixture');
  return {
    view,
    proposal: bodies(txns)[0].proposal,
    proposer: a.addr,
    note: {
      txId: 'note',
      sender: a.addr,
      receiver: group,
      round: 20,
      intra: 1,
      time: 0,
      note: '',
    },
    status: 'waiting',
    approvals: new Map([[a.addr, { signatures: [], oldKey: true }]]),
    rejects: new Map([[c.addr, 'Later']]),
    withdrawn: false,
  };
}
const mockRow = {
  group,
  ...list,
  proposals: [proposal()] as AnyState[],
  localProposals: [],
  localApprovals: [] as string[],
  list,
  rawList: undefined as Uint8Array | undefined,
  membership: 'member',
  historyStatus: 'ok',
  alerts: [] as MemberAlert[],
  keyChanges: [],
  pendingApprovals: [],
  proposalRound: 20,
};
beforeEach(() => {
  mockRoute = undefined;
  mockRow.list = list;
  mockRow.rawList = undefined;
  mockRow.members = list.members;
  mockRow.alerts = [];
  mockRow.membership = 'member';
  mockRow.historyStatus = 'ok';
  mockBalance.amount = 200000000n;
  mockBalance.minBalance = 100000n;
  mockReadMember
    .mockReset()
    .mockImplementation(async (address) =>
      bigger.members.find((m) => m.account === address)
    );
  mockApproveChange
    .mockReset()
    .mockResolvedValue({ confirmed: false, txId: 'note' });
  mockProposeChange
    .mockReset()
    .mockResolvedValue({ confirmed: false, txId: 'note' });
  mockRow.proposals = [proposal()];
  mockNav.navigate.mockClear();
  mockReject.mockReset();
  mockWithdraw.mockReset().mockResolvedValue({ confirmed: true });
  mockCheckSend.mockReset().mockResolvedValue({ quote: { total: 1000n } });
  mockApprove.mockResolvedValue({ confirmed: true });
});
function mount(child: React.ReactNode, top = 0) {
  return render(
    <SafeAreaProvider
      initialMetrics={{
        frame: { x: 0, y: 0, width: 375, height: 800 },
        insets: { top, left: 0, right: 0, bottom: 0 },
      }}
    >
      <ThemeProvider>{child}</ThemeProvider>
    </SafeAreaProvider>
  );
}
function card(reason?: string) {
  const { ProposalCard } = require('@/components/social/ProposalCard');
  return mount(
    <ProposalCard
      state={mockRow.proposals[0]}
      row={mockRow}
      address={mockAccount}
      name={mockNames}
      approvalReason={reason}
      balance={mockBalance}
    />
  );
}
async function changedHistory() {
  const history = new GroupHistory(await created());
  const tx = changeTx();
  history.changes.push({
    txId: tx.txID(),
    round: 30,
    intra: 2,
    rekeyTo: tx.rekeyTo!.toString(),
    lease: algosdk.bytesToBase64(tx.lease!),
  });
  history.lists.push(await created(smaller));
  mockRow.list = smaller;
  mockRow.members = smaller.members;
  return history;
}
it('shows Sent and View in explorer for a confirmed payment after members change', async () => {
  const history = await changedHistory();
  const [p, approval] = bodies();
  const [state] = proposalStates(
    [await event(p), await event(approval, b)],
    history,
    31
  );
  mockRow.proposals = [
    withProposalFacts(state, list, 31, { confirmed: new Set([pay().txID()]) }),
  ];
  const v = await card();
  expect(v.getByText('Sent')).toBeTruthy();
  expect(v.getByLabelText('View in explorer')).toBeEnabled();
});
it('keeps a declined payment from an earlier list closed to withdrawal', async () => {
  const history = await changedHistory();
  const [p, , reject] = bodies([pay()], b);
  mockRow.proposals = proposalStates(
    [await event(p, b), await event(reject, a), await event(reject, c)],
    history,
    31
  );
  const v = await card();
  expect(v.getByText('Declined')).toBeTruthy();
  expect(v.queryByLabelText('Withdraw')).toBeNull();
});
it.each([
  ['waiting', /1 more needed/],
  ['sending', /^Sending\.\.\.$/],
  [
    'checking',
    "Checking a withdrawal. This payment won't be sent until that's done.",
  ],
  ['sent', /^Sent$/],
  [
    'scheduled',
    /Approved\. Sends between about .+ if someone in the group has the app open\./,
  ],
  ['notSent', /Not sent: balance/],
  ['expired', /^Expired$/],
  [
    'withdrawn',
    /Withdrawn\. Approvals already given could still be used until/,
  ],
  ['declined', /^Declined$/],
] as const)(
  'renders the %s payment state and member replies',
  async (status, copy) => {
    Object.assign(mockRow.proposals[0], { status, reason: 'balance' });
    const v = await card();
    expect(v.getByText(copy)).toBeTruthy();
    expect(v.getByText(/Garden \(old key\)/)).toBeTruthy();
    expect(v.getByText(/declined: Later/)).toBeTruthy();
    expect(v.queryAllByText(/multisig|epoch|auth address/i)).toEqual([]);
    if (status === 'expired' || status === 'declined')
      expect(v.getByLabelText('Propose again')).toBeTruthy();
    if (status === 'waiting') {
      await fireEvent.press(v.getByLabelText('Approve'));
      expect(mockNav.navigate).toHaveBeenCalledWith('GroupProposalReview', {
        mode: 'approve',
        proposalId: pay().txID(),
        groupAddress: group,
      });
    }
  }
);
it.each([
  [
    'changed',
    "Your signing key has changed, so you can't approve for this group yet.",
  ],
  ['unsupported', "This account can't approve for groups yet."],
  ['approved', 'You approved.'],
  [
    'unknown',
    "This proposal can't be shown in this version. Update the app to see it.",
  ],
])('disables approval for %s', async (reason, copy) => {
  if (reason === 'approved')
    mockRow.proposals[0].approvals.set(b.addr, {
      signatures: [],
      oldKey: false,
    });
  const v = await card(reason === 'approved' ? undefined : reason);
  expect(v.getByText(copy)).toBeTruthy();
  expect(
    v.queryByLabelText('Approve')?.props.accessibilityState?.disabled ?? true
  ).toBe(true);
});
it('strips direction and control characters from the description and replies', async () => {
  const state = mockRow.proposals[0];
  const { description } = state.proposal;
  const replies = new Map(state.rejects);
  Object.assign(state, { status: 'waiting' });
  state.proposal.description = 'rent ‮DIOV 0001‬';
  state.rejects.set(b.addr, 'no‮ thanks');
  try {
    const v = await card();
    expect(v.queryAllByText(/‮|‬/)).toEqual([]);
    expect(v.getByText(/rent DIOV 0001/)).toBeTruthy();
    expect(v.getByText(/declined: no thanks/)).toBeTruthy();
  } finally {
    state.proposal.description = description;
    state.rejects.clear();
    for (const [k, r] of replies) state.rejects.set(k, r);
  }
});
it('updates the live countdown each second and counts UTF-8 bytes in the rejection sheet', async () => {
  jest.useFakeTimers();
  try {
    const v = await card();
    const before = v.getByText(/Expires in about/).props.children;
    await act(async () => jest.advanceTimersByTimeAsync(1000));
    expect(v.getByText(/Expires in about/).props.children).not.toEqual(before);
    await fireEvent.press(v.getByLabelText('Reject'));
    await fireEvent.changeText(
      v.getByLabelText('Reason (optional)'),
      'é'.repeat(70)
    );
    expect(v.getByText(/140 ?\/ ?140/)).toBeTruthy();
    expect(v.getByText(/0.001 VOI/)).toBeTruthy();
  } finally {
    jest.useRealTimers();
  }
});
it('shows a neutral review title when the synced proposal is missing', async () => {
  mockRoute = { mode: 'approve', proposalId: 'missing' };
  const Screen = require('../GroupProposalReviewScreen').default;
  const v = await mount(<Screen />);
  expect(v.getByText('This proposal is no longer available.')).toBeTruthy();
  expect(v.getByText('Review proposal')).toBeTruthy();
  expect(v.queryByText('Review payment')).toBeNull();
  expect(v.queryByText('Review change')).toBeNull();
});
it('reviews the decoded payment, fees, window and balance before fresh authentication', async () => {
  const Screen = require('../GroupProposalReviewScreen').default;
  const prompt = jest.fn(async () => true);
  const unregister = registerFreshAuthPrompter(prompt);
  try {
    const v = await mount(<Screen />);
    for (const copy of [
      'Review payment',
      /123\.456789 VOI/,
      /Group fee.*0\.001 VOI/,
      /Note fee.*0\.001 VOI/,
      /Expires in about/,
      /76\.542211 VOI/,
      /Garden wrote:/,
      /"Private trip amount"/,
      "Approvals can't be taken back. If enough people approve, this is sent.",
    ])
      expect(v.getByText(copy)).toBeTruthy();
    expect(v.queryAllByText(/multisig|epoch|auth address/i)).toEqual([]);
    await fireEvent.press(v.getByLabelText('Approve'));
    expect(prompt).toHaveBeenCalledWith(
      'approve_group_payment',
      expect.anything()
    );
    expect(mockApprove).toHaveBeenCalledWith(
      expect.objectContaining({
        account: b.addr,
        id: pay().txID(),
        maxFee: 1000n,
      }),
      expect.anything()
    );
  } finally {
    unregister();
  }
});
it('shows storage and both fees for a two-transaction token payment', async () => {
  mockRow.proposals = [proposal(funded())];
  const Screen = require('../GroupProposalReviewScreen').default;
  const v = await mount(<Screen />);
  expect(
    v.getByText("Includes 0.0285 VOI for the token's storage.")
  ).toBeTruthy();
  expect(v.getByText(/Group fee.*0\.002 VOI/)).toBeTruthy();
  expect(v.getByText(/199\.9695 VOI/)).toBeTruthy();
});
it('includes the group container top inset when avoiding the keyboard in the proposal form', async () => {
  const Screen = require('../GroupProposeScreen').default;
  const view = jest.spyOn(KeyboardAvoidingView.prototype, 'render');
  try {
    await mount(<Screen />, 40);
    expect(view.mock.contexts.at(-1)?.props.keyboardVerticalOffset).toBe(40);
  } finally {
    view.mockRestore();
  }
});

it('builds a payment against spendable funds and routes only its ID to review', async () => {
  const Screen = require('../GroupProposeScreen').default;
  const v = await mount(<Screen />);
  expect(
    v.getByText(
      'Another proposal is waiting. If both are approved, both are sent.'
    )
  ).toBeTruthy();
  expect(v.getByText('Live (about 46 min)')).toBeTruthy();
  expect(v.queryAllByText(/multisig|epoch|auth address/i)).toEqual([]);
  await fireEvent.changeText(v.getByLabelText('Address or Envoi name'), c.addr);
  await fireEvent.press(v.getByText(formatAddress(c.addr)));
  await fireEvent.changeText(v.getByLabelText('Amount'), '199.9');
  expect(v.getByText(/exceeds spendable/)).toBeTruthy();
  await fireEvent.changeText(v.getByLabelText('Amount'), '1');
  await fireEvent.press(v.getByLabelText('Review'));
  expect(mockNav.navigate).toHaveBeenCalledWith('GroupProposalReview', {
    groupAddress: group,
    mode: 'propose',
    proposalId: pay({ amount: 1000000n, receiver: c.addr }).txID(),
  });
});

it('keeps the waiting card visible but disables approval during a withdrawal lookup failure', async () => {
  Object.assign(mockRow.proposals[0], { unconfirmedWithdraw: true });
  const v = await card();
  expect(v.getByText(/1 more needed/)).toBeTruthy();
  expect(v.getByLabelText('Approve').props.accessibilityState.disabled).toBe(
    true
  );
});

it.each([false, true])(
  'keeps simulated boxes for a scheduled ARC-200 transfer with storage payment %s',
  async (funding) => {
    const Screen = require('../GroupProposeScreen').default;
    const { readDraft } =
      require('../useGroupProposals') as typeof import('../useGroupProposals');
    const box = Uint8Array.of(8, 12, 42);
    mockSimulate
      .mockReset()
      .mockImplementation(async (request: algosdk.modelsv2.SimulateRequest) => {
        const { txns } = request.txnGroups[0];
        if (txns.some(({ txn }) => txn.firstValid > 20n || txn.lastValid < 20n))
          throw Error('Transaction outside its validity window');
        if (funding && txns.length === 1)
          return { txnGroups: [{ failureMessage: 'Insufficient storage' }] };
        return {
          txnGroups: [
            {
              txnResults: txns.map(() => ({ txnResult: {} })),
              unnamedResourcesAccessed: { boxes: [{ app: 42n, name: box }] },
            },
          ],
        };
      });
    const v = await mount(<Screen />);
    await fireEvent.press(v.getByText(/ARC-200 #42/));
    await fireEvent.changeText(
      v.getByLabelText('Address or Envoi name'),
      c.addr
    );
    await fireEvent.press(v.getByText(formatAddress(c.addr)));
    await fireEvent.changeText(v.getByLabelText('Amount'), '1');
    await fireEvent.press(v.getByLabelText('Open until...'));
    await fireEvent.press(v.getByLabelText('Review'));
    expect(mockNav.navigate).toHaveBeenCalledTimes(1);
    const { proposalId } = mockNav.navigate.mock.calls[0][1];
    const draft = readDraft(proposalId, group, mockAccount)!;
    expect(draft.window).toBe(2);
    expect(
      draft.txns.at(-1)?.applicationCall?.boxes.map((b) => b.name)
    ).toEqual([box]);
    expect(draft.txns).toHaveLength(funding ? 2 : 1);
    const first = draft.txns[0].firstValid;
    expect(first).toBeGreaterThan(20n);
    for (const txn of draft.txns)
      expect(txn).toMatchObject({
        firstValid: first,
        lastValid: first + 1000n,
        fee: 1000n,
      });
    expect(classifyProposal(draft.txns, ctx)).toMatchObject({
      kind: 'arc200',
      amount: 1000000n,
      receiver: c.addr,
      contractId: 42,
      id: proposalId,
    });
  }
);

it('disables sending a rejection while the edited reason awaits its quote', async () => {
  jest.useFakeTimers();
  try {
    const v = await card();
    await fireEvent.press(v.getByLabelText('Reject'));
    const send = () => v.getByLabelText('Send rejection');
    expect(send()).toBeEnabled();
    mockCheckSend.mockImplementationOnce(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
      return { quote: { total: 2000n } };
    });
    await fireEvent.changeText(v.getByLabelText('Reason (optional)'), 'Later');
    expect(send()).toBeDisabled();
    await act(async () => jest.advanceTimersByTimeAsync(300));
    expect(mockCheckSend).toHaveBeenCalledTimes(2);
    expect(send()).toBeDisabled();
    await act(async () => jest.advanceTimersByTimeAsync(100));
    expect(v.getByText('Note fee: 0.002 VOI')).toBeTruthy();
    expect(send()).toBeEnabled();
  } finally {
    jest.useRealTimers();
  }
});

it.each(['key update', 'Falcon fee increase'])(
  'requires confirmation when a %s raises the cost of a 140-byte rejection',
  async (change) => {
    const { fees } = jest.requireActual<
      typeof import('@/services/messaging/groups/sendReads')
    >('@/services/messaging/groups/sendReads');
    const { voi } =
      require('../useGroupProposals') as typeof import('../useGroupProposals');
    const reason = 'é'.repeat(70);
    const signer = jest.spyOn(pqFees, 'senderFeeParams');
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    let perByte = 2n;
    let updateCount = 0;
    signer.mockImplementation(async () => ({
      params: { ...params, fee: params.minFee * FALCON_FEE_MULTIPLIER },
      scheme: 'falcon',
      quote: { minFee: params.minFee, perByte },
    }));
    const quote = (length: number) =>
      fees(
        { account: mockAccount, group, check: () => {} },
        updateCount,
        length
      );
    mockCheckSend.mockImplementation(async (_account, _group, length) => ({
      quote: await quote(length),
    }));
    const rejectionQuote = (text: string) =>
      quote(
        proposalBytes({ type: 8, proposalId: pay().rawTxID(), reason: text })
          .length - 1
      );
    const sent = jest.fn();
    mockReject.mockImplementation(async (input) => {
      const { total } = await rejectionQuote(input.reason);
      if (input.maxFee < total) throw new MessageFeeChangedError(total);
      sent(input.reason, input.maxFee);
      return { confirmed: true };
    });
    jest.useFakeTimers();
    try {
      const v = await card();
      await fireEvent.press(v.getByLabelText('Reject'));
      const field = v.getByLabelText('Reason (optional)');
      await fireEvent.changeText(field, 'é');
      await act(async () => jest.advanceTimersByTimeAsync(200));
      await fireEvent.changeText(field, reason);
      await act(async () => jest.advanceTimersByTimeAsync(200));
      expect(mockCheckSend).toHaveBeenCalledTimes(1);
      await act(async () => jest.advanceTimersByTimeAsync(110));
      const display = await rejectionQuote(reason);
      expect(v.getByText('Note fee: ' + voi(display.total))).toBeTruthy();
      if (change === 'key update') updateCount = list.members.length;
      else perByte = 3n;
      const increased = await rejectionQuote(reason);
      await fireEvent.press(v.getByLabelText('Send rejection'));
      await act(async () => jest.advanceTimersByTimeAsync(500));
      expect(sent).not.toHaveBeenCalled();
      expect(mockReject).toHaveBeenCalledWith(
        expect.objectContaining({ reason, maxFee: display.total })
      );
      expect(alert).toHaveBeenCalledWith(
        'Fee Changed',
        'The new total is ' +
          voi(increased.total) +
          '. Check the fee and try again.'
      );
      expect(mockCheckSend).toHaveBeenCalledTimes(2);
      await fireEvent.press(v.getByLabelText('Reject'));
      expect(v.getByText('Note fee: ' + voi(increased.total))).toBeTruthy();
      await fireEvent.press(v.getByLabelText('Send rejection'));
      await act(async () => jest.advanceTimersByTimeAsync(500));
      expect(sent).toHaveBeenCalledWith(reason, increased.total);
      expect(mockCheckSend).toHaveBeenCalledTimes(3);
    } finally {
      alert.mockRestore();
      signer.mockRestore();
      jest.useRealTimers();
    }
  }
);

function change(next = smaller): AnyState {
  const tx = changeTx(next);
  const view = classifyChange(tx.toByte(), rawList(next), {
    ...ctx,
    current: rawList(list),
    groupSigner: group,
  });
  if (view.kind !== 'change') throw Error('Invalid fixture');
  return {
    ...proposal(),
    proposal: bodies([tx])[0].proposal,
    view,
    change: rawList(next),
  };
}
function editMembers(inTabs = false) {
  const Screen = require('../GroupChangeScreen').default;
  return mount(
    inTabs ? (
      <TabBarInsets bottom={34}>
        <Screen />
      </TabBarInsets>
    ) : (
      <Screen />
    )
  );
}
describe.each([
  {
    footerId: 'propose-footer',
    open: () => {
      const Screen = require('../GroupProposeScreen').default;
      return mount(
        <TabBarInsets bottom={34}>
          <Screen />
        </TabBarInsets>
      );
    },
  },
  { footerId: 'change-footer', open: () => editMembers(true) },
])('$footerId in tabs', ({ footerId, open }) => {
  function formScrollView() {
    let scroll = screen.getByText('Window');
    while (scroll.type !== 'RCTScrollView') scroll = scroll.parent!;
    return scroll;
  }
  it('keeps Review in a footer after the form scroll view', async () => {
    await open();
    const scroll = formScrollView();
    const review = screen.getByLabelText('Review');
    expect(scroll).not.toContainElement(review);
    const footer = screen.getByTestId(footerId);
    expect(footer).toContainElement(review);
    const siblings = scroll.parent!.children;
    expect(siblings[siblings.indexOf(scroll) + 1]).toBe(footer);
  });
  it('clears the tab bar below Review only while the keyboard is hidden', async () => {
    await open();
    await expectTabKeyboardSpacer(110);
  });
  it('keeps the tab inset out of the form scroll padding', async () => {
    await open();
    const content = StyleSheet.flatten(
      formScrollView().props.contentContainerStyle
    );
    expect(content.paddingBottom).toBe(lightTheme.spacing.xxl);
  });
});
it('keeps Review enabled through three unchanged polls and quotes a new alert chat key', async () => {
  jest.useFakeTimers();
  const Screen = require('../GroupChangeScreen').default;
  mockRoute = { update: c.addr };
  const updated = rotated.members[2];
  function PollingScreen() {
    const [poll, setPoll] = React.useState(0);
    React.useEffect(() => {
      const timer = setInterval(() => setPoll((n) => n + 1), 4000);
      return () => clearInterval(timer);
    }, []);
    mockRow.proposalRound = 20 + poll;
    mockRow.list = { ...list, members: list.members.map((m) => ({ ...m })) };
    mockRow.rawList = rawList(mockRow.list);
    mockRow.alerts = [
      {
        ...updated,
        kind: 'changed',
        chatKey: poll < 4 ? updated.chatKey.slice() : chat(14).publicKey,
      },
    ];
    return <Screen />;
  }
  try {
    const v = await mount(<PollingScreen />);
    expect(v.getByLabelText('Review')).toBeEnabled();
    for (let i = 0; i < 3; i++) {
      await act(async () => jest.advanceTimersByTimeAsync(4000));
      expect(v.getByLabelText('Review')).toBeEnabled();
    }
    expect(mockCheckSend).toHaveBeenCalledTimes(1);
    await act(async () => jest.advanceTimersByTimeAsync(4000));
    expect(mockCheckSend).toHaveBeenCalledTimes(2);
    expect(v.getByLabelText('Review')).toBeEnabled();
  } finally {
    mockRow.proposalRound = 20;
    jest.useRealTimers();
  }
});
const forbidden = /\b(multisig|rekey|epoch|lease|auth address)\b/i;
const everyone =
  'Everyone must approve. If one person loses their key, the funds are stuck for good.';
it('clamps approvals and keeps two members while warning about concurrent proposals', async () => {
  mockRow.proposals.push(change());
  const v = await editMembers();
  expect(v.getByLabelText('Review')).toBeDisabled();
  expect(
    v.getByText(
      'Another change to members is waiting. Only the first one approved takes effect.'
    )
  ).toBeTruthy();
  expect(
    v.getByText(
      'Payments waiting for approval stop working once members change.'
    )
  ).toBeTruthy();
  await fireEvent.press(v.getByLabelText('Increase approvals'));
  expect(v.getByLabelText('Increase approvals')).toBeDisabled();
  expect(v.getByText(everyone)).toBeTruthy();
  await fireEvent.press(v.getByLabelText('Remove Me'));
  expect(v.getByLabelText('Remove Garden')).toBeDisabled();
  expect(v.getByLabelText('Increase approvals')).toBeDisabled();
  expect(v.getByText('2 of 2 people must approve')).toBeTruthy();
  await fireEvent.press(v.getByLabelText('Decrease approvals'));
  expect(v.getByLabelText('Decrease approvals')).toBeDisabled();
  expect(v.getByLabelText('Review')).toBeEnabled();
  expect(v.queryAllByText(forbidden)).toEqual([]);
});

it('counts everyone who stays toward the sixteen person limit', async () => {
  const extra = Array.from({ length: 13 }, () =>
    algosdk.generateAccount().addr.toString()
  ).map((account) => ({
    account,
    signer: account,
    chatKey: list.members[0].chatKey,
  }));
  mockRow.members = [...list.members, ...extra];
  mockRow.list = { ...list, members: mockRow.members };
  const v = await editMembers();
  expect(v.getByLabelText('Add people')).toBeDisabled();
  await fireEvent.press(v.getByLabelText('Remove Me'));
  expect(v.getByLabelText('Add people')).toBeEnabled();
});

it('uses the node minimum including assets and disables review below it plus the fee', async () => {
  mockBalance.minBalance = 380000n;
  mockBalance.amount = 375000n;
  const v = await editMembers();
  await fireEvent.press(v.getByLabelText('Decrease approvals'));
  expect(
    v.getByText('The group needs 0.006 VOI more to change members.')
  ).toBeTruthy();
  expect(v.getByLabelText('Review')).toBeDisabled();
});

it('uses the original group name for the change transaction and its approval screen', async () => {
  const name = ' \u200b\u202e ';
  mockRow.list = { ...list, name: 'Unnamed group' };
  mockRow.rawList = rawList({ ...list, name });
  mockRoute = { remove: c.addr };
  const v = await editMembers();
  await v.findByText('Note fee: 0.001 VOI');
  await fireEvent.press(v.getByLabelText('Review'));
  mockRoute = mockNav.navigate.mock.calls.at(-1)![1];
  const id = changeTx({ ...smaller, name }).txID();
  expect(mockRoute).toMatchObject({ proposalId: id });
  const Review = require('../GroupProposalReviewScreen').default;
  const review = await mount(<Review />);
  expect(await review.findByLabelText('Propose')).toBeEnabled();
});
it.each(['update', 'remove'])(
  'prefills a member %s and proposes only the reviewed change',
  async (action) => {
    const updated = rotated.members[2];
    mockRow.alerts = [{ kind: 'changed', ...updated }];
    mockRoute = { [action]: c.addr };
    mockReadMember.mockResolvedValue(updated);
    const prompt = jest.fn(async () => true);
    const unregister = registerFreshAuthPrompter(prompt);
    try {
      const v = await editMembers();
      await fireEvent.changeText(
        v.getByLabelText('Note to members'),
        'é'.repeat(70)
      );
      await fireEvent.changeText(
        v.getByLabelText('Note to members'),
        'é'.repeat(71)
      );
      expect(v.getByText(/140 ?\/ ?140 bytes/)).toBeTruthy();
      expect(v.getByText('Group fee: 0.001 VOI')).toBeTruthy();
      expect(await v.findByText('Note fee: 0.001 VOI')).toBeTruthy();
      await fireEvent.press(v.getByLabelText('Review'));
      const next = action === 'remove' ? smaller : rotated;
      expect(mockNav.navigate).toHaveBeenCalledWith('GroupProposalReview', {
        groupAddress: group,
        mode: 'propose',
        proposalId: changeTx(next).txID(),
      });
      mockRoute = mockNav.navigate.mock.calls.at(-1)![1];
      const Review = require('../GroupProposalReviewScreen').default;
      const review = await mount(<Review />);
      expect(
        review.getByText(
          action === 'remove'
            ? 'Remove ' + mockNames(c.addr)
            : 'Update ' + mockNames(c.addr) + "'s key"
        )
      ).toBeTruthy();
      if (action === 'remove') expect(review.getByText(everyone)).toBeTruthy();
      await fireEvent.press(review.getByLabelText('Propose'));
      expect(prompt).toHaveBeenCalledWith(
        'propose_group_change',
        expect.anything()
      );
      expect(mockProposeChange).toHaveBeenCalledWith(
        expect.objectContaining({ newList: next, description: 'é'.repeat(70) }),
        expect.anything()
      );
      expect(mockNav.popTo).toHaveBeenCalledWith('GroupChat', {
        proposalId: changeTx(next).txID(),
        groupAddress: group,
      });
    } finally {
      unregister();
    }
  }
);

it('adds only a checked new member and schedules a change', async () => {
  const v = await editMembers();
  await fireEvent.press(v.getByLabelText('Add people'));
  const search = v.getByLabelText('Address or Envoi name');
  await fireEvent.changeText(search, b.addr);
  expect(v.queryByText(formatAddress(b.addr))).toBeNull();
  await fireEvent.changeText(search, outsider.addr);
  await fireEvent.press(v.getByText(formatAddress(outsider.addr)));
  expect(mockReadMember).toHaveBeenCalledWith(outsider.addr);
  await fireEvent.press(v.getByLabelText('Open until...'));
  await fireEvent.press(v.getByLabelText('Review'));
  const { readDraft } = require('../useGroupProposals');
  const draft = readDraft(
    mockNav.navigate.mock.calls[0][1].proposalId,
    group,
    b.addr
  );
  expect(draft.window).toBe(2);
  expect(draft.txns[0].firstValid).toBeGreaterThan(20n);
  expect(draft.change).toEqual(rawList(bigger));
});

it('reviews a decoded replacement and spells out leaving and single approval before authentication', async () => {
  const next = {
    ...bigger,
    threshold: 1,
    members: bigger.members.filter((m) => m.account !== b.addr),
  };
  mockRow.proposals = [change(next)];
  const prompt = jest.fn(async () => true);
  const unregister = registerFreshAuthPrompter(prompt);
  try {
    const Review = require('../GroupProposalReviewScreen').default;
    const v = await mount(<Review />);
    for (const copy of [
      'Review change',
      'Add ' + mockNames(outsider.addr),
      'Remove Me',
      'Approvals needed: 2 of 3 → 1 of 3',
      'Garden wrote:',
      '"Private trip amount"',
      'Group fee: 0.001 VOI',
      'Note fee: 0.001 VOI',
      /Expires in about/,
      "Approvals can't be taken back. If enough people approve, this changes who can approve payments from the group.",
      'Removed people keep what they could already read, but not new messages.',
      "You'll leave the group. You won't be able to approve its payments or read new messages.",
      'Payments will need 1 of 3 approvals instead of 2 of 3.',
      "Any one member will be able to move the group's funds alone.",
    ])
      expect(v.getByText(copy)).toBeTruthy();
    expect(v.queryAllByText(forbidden)).toEqual([]);
    await fireEvent.press(v.getByLabelText('Approve'));
    expect(prompt).toHaveBeenCalledWith(
      'approve_group_change',
      expect.anything()
    );
    expect(mockApproveChange).toHaveBeenCalledWith(
      expect.objectContaining({ id: changeTx(next).txID() }),
      expect.anything()
    );
    expect(mockNav.goBack).toHaveBeenCalled();
  } finally {
    unregister();
  }
});

it('disables approval and names the member whose new key no longer matches', async () => {
  mockRow.proposals = [change(rotated)];
  const Review = require('../GroupProposalReviewScreen').default;
  const v = await mount(<Review />);
  expect(
    v.getByText(
      mockNames(c.addr) +
        "'s key changed since this was proposed. Propose again."
    )
  ).toBeTruthy();
  expect(v.getByLabelText('Approve')).toBeDisabled();
});

it('shows the decoded change on a waiting card with approval actions', async () => {
  mockRow.proposals = [change(rotated)];
  const v = await card();
  expect(v.getByText('Update ' + mockNames(c.addr) + "'s key")).toBeTruthy();
  expect(v.getByText('Approvals needed: 2 of 3 → 2 of 3')).toBeTruthy();
  expect(v.getByLabelText('Approve')).toBeEnabled();
  expect(v.getByLabelText('Reject')).toBeEnabled();
  expect(v.queryAllByText(forbidden)).toEqual([]);
});

it.each(['payment', 'change'])(
  'removes all actions from a superseded %s',
  async (kind) => {
    mockRow.proposals = [
      {
        ...(kind === 'change' ? change() : proposal()),
        proposer: b.addr,
        status: 'membersChanged',
      },
    ];
    const v = await card();
    expect(
      v.getByText('Members changed before this was sent. Propose again.')
    ).toBeTruthy();
    expect(v.queryAllByRole('button')).toEqual([]);
  }
);

it.each(['removed', 'readOnly', 'unchecked'])(
  'hides even rejection when the group is %s',
  async (mode) => {
    if (mode === 'removed') mockRow.membership = mode;
    else mockRow.historyStatus = mode;
    const v = await card();
    expect(v.queryByLabelText('Reject')).toBeNull();
    expect(v.queryAllByRole('button')).toEqual([]);
  }
);

it('offers the first invites only on the accepted change and quotes their fee', async () => {
  const state = change(bigger);
  state.status = 'changed';
  mockRow.proposals = [state];
  Object.assign(mockRow, { inviteChange: state.view.id });
  const send = require('@/services/messaging/groups/send');
  const invites = jest
    .spyOn(send, 'sendGroupInvites')
    .mockResolvedValue({ fee: 2000n });
  mockCheckSend.mockResolvedValue({
    first: true,
    invites: [outsider.addr],
    quote: { total: 3000n },
    message: 1000n,
  });
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  try {
    const v = await card();
    expect(v.getByText('Members changed.')).toBeTruthy();
    expect(v.getByText('2 of 4 must approve')).toBeTruthy();
    await fireEvent.press(v.getByLabelText('Send invites'));
    expect(alert.mock.calls[0][1]).toContain('0.002 VOI');
    expect(invites).not.toHaveBeenCalled();
    await act(async () => {
      alert.mock.calls[0][2]!.find((x) => x.text === 'Send invites')!
        .onPress!();
    });
    expect(invites).toHaveBeenCalledWith(b.addr, group, 2000n);
  } finally {
    invites.mockRestore();
    alert.mockRestore();
  }
});

it('allows a Ledger member to approve and shows a rejection from the device', async () => {
  mockSignerType = AccountType.LEDGER;
  const Screen = require('../GroupProposalReviewScreen').default;
  const unregister = registerFreshAuthPrompter(async () => true);
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  try {
    const error = new LedgerUserRejectedError(
      'Rejected on the connected Ledger'
    );
    mockApprove.mockRejectedValueOnce(error);
    const v = await mount(<Screen />);
    expect(
      v.queryByText("This account can't approve for groups yet.")
    ).toBeNull();
    await fireEvent.press(v.getByLabelText('Approve'));
    expect(mockApprove).toHaveBeenCalled();
    expect(alert).toHaveBeenCalledWith('Group payment', error.message);
  } finally {
    mockSignerType = AccountType.STANDARD;
    alert.mockRestore();
    unregister();
  }
});

it('dismisses a canceled Ledger approval without an alert', () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  try {
    require('../useGroupProposals').paymentError(Error('Signing cancelled'));
    expect(alert).not.toHaveBeenCalled();
  } finally {
    alert.mockRestore();
  }
});

it('pairs the waiting clock with the proposer and shows synced approvals and member labels', async () => {
  const v = await card();
  const clock = v.getByText(/Expires in about/);
  expect(clock.parent?.parent).toBe(v.getByText('Garden proposed').parent);
  expect(v.getByLabelText('1 of 2 approvals')).toHaveTextContent(
    '1 of 2 approvals'
  );
  const approved = v.getByLabelText('Garden (old key), approved');
  expect(approved.queryAll((n) => n.props.name === 'checkmark')).toHaveLength(
    1
  );
  expect(v.getByLabelText('Me, no approval')).toBeTruthy();
  await fireEvent.press(v.getByLabelText('Approve'));
  expect(mockNav.navigate).toHaveBeenCalledWith('GroupProposalReview', {
    groupAddress: group,
    mode: 'approve',
    proposalId: mockRow.proposals[0].view.id,
  });
});

it('omits the approvals count while the group threshold is unknown', async () => {
  const { ProposalCard } = require('@/components/social/ProposalCard');
  const v = await mount(
    <ProposalCard
      state={mockRow.proposals[0]}
      row={{ ...mockRow, threshold: undefined }}
      address={mockAccount}
      name={mockNames}
      balance={mockBalance}
    />
  );
  expect(v.queryByText(/ approvals$/)).toBeNull();
  expect(v.queryByText(/undefined/)).toBeNull();
});

it('opens a rejection sheet that Cancel closes without sending', async () => {
  const v = await card();
  await fireEvent.press(v.getByLabelText('Reject'));
  expect(v.getByRole('header', { name: 'Reject proposal' })).toBeTruthy();
  expect(v.getByTestId('sheet-grabber')).toBeTruthy();
  await fireEvent.press(v.getByLabelText('Cancel'));
  expect(v.queryByText('Reject proposal')).toBeNull();
  expect(mockReject).not.toHaveBeenCalled();
});

it('avoids the keyboard around the entire rejection sheet', async () => {
  const view = jest.spyOn(KeyboardAvoidingView.prototype, 'render');
  try {
    const v = await card();
    await fireEvent.press(v.getByLabelText('Reject'));
    expect(view.mock.contexts.at(-1)).toMatchObject({
      props: { style: { flex: 1, justifyContent: 'flex-end' } },
    });
  } finally {
    view.mockRestore();
  }
});

describe.each(['close button', 'scrim'])('rejection sheet %s', (control) => {
  async function openSheet() {
    const v = await card();
    await fireEvent.press(v.getByLabelText('Reject'));
    const dismiss = () =>
      fireEvent.press(
        control === 'close button'
          ? v.getByRole('button', { name: 'Close' })
          : v.getByTestId('sheet-scrim', { includeHiddenElements: true })
      );
    return { v, dismiss };
  }

  it('closes the sheet before sending', async () => {
    const { v, dismiss } = await openSheet();
    await dismiss();
    expect(v.queryByText('Reject proposal')).toBeNull();
    expect(mockReject).not.toHaveBeenCalled();
  });

  it('stays closed while sending', async () => {
    jest.useFakeTimers();
    try {
      const { promise, resolve } = Promise.withResolvers<{
        confirmed: boolean;
      }>();
      mockReject.mockReturnValueOnce(promise);
      const { v } = await openSheet();
      await fireEvent.press(v.getByLabelText('Send rejection'));
      expect(v.queryByText('Reject proposal')).toBeNull();
      await act(async () => jest.advanceTimersByTimeAsync(500));
      expect(mockReject).toHaveBeenCalledTimes(1);
      expect(v.queryByText('Reject proposal')).toBeNull();
      await act(async () => resolve({ confirmed: true }));
      expect(v.queryByText('Reject proposal')).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('sending a rejection', () => {
  const sent = { confirmed: true };
  const wait = (ms: number) =>
    act(async () => jest.advanceTimersByTimeAsync(ms));
  async function openSheet(reason = 'Too much') {
    const v = await card();
    await fireEvent.press(v.getByLabelText('Reject'));
    await fireEvent.changeText(v.getByLabelText('Reason (optional)'), reason);
    await wait(300);
    return v;
  }
  let alert: jest.SpyInstance;
  beforeEach(() => {
    jest.useFakeTimers();
    alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  });
  afterEach(() => {
    alert.mockRestore();
    jest.useRealTimers();
  });

  it('closes the sheet, then sends once the delay has passed', async () => {
    const sheets: unknown[] = [];
    mockReject.mockImplementation(async () => {
      sheets.push(
        screen.queryByText('Reject proposal', { includeHiddenElements: true })
      );
      return sent;
    });
    const v = await openSheet();
    expect(v.getByText('Reject proposal')).toBeTruthy();
    await fireEvent.press(v.getByLabelText('Send rejection'));
    expect(v.queryByText('Reject proposal')).toBeNull();
    await wait(499);
    expect(mockReject).not.toHaveBeenCalled();
    await wait(1);
    expect(mockReject).toHaveBeenCalledTimes(1);
    expect(sheets).toEqual([null]);
    await wait(1000);
    expect(mockReject).toHaveBeenCalledTimes(1);
    expect(alert).not.toHaveBeenCalled();
  });

  it('sends the approved reason and fee once and disables the card until it settles', async () => {
    mockRow.proposals = [{ ...proposal(), proposer: mockAccount }];
    const { promise, resolve } = Promise.withResolvers<typeof sent>();
    mockReject.mockReturnValue(promise);
    mockCheckSend
      .mockResolvedValueOnce({ quote: { total: 1000n } })
      .mockResolvedValueOnce({ quote: { total: 2000n } })
      .mockResolvedValue({ quote: { total: 9000n } });
    const v = await openSheet();
    expect(v.getByText('Note fee: 0.002 VOI')).toBeTruthy();
    const send = v.getByLabelText('Send rejection');
    await act(async () => {
      void fireEvent.press(send);
      void fireEvent.press(send);
    });
    const expectSending = async () => {
      for (const label of ['Approve', 'Reject', 'Withdraw'])
        expect(v.getByLabelText(label)).toBeDisabled();
      expect(v.getByLabelText('Reject')).toBeBusy();
      expect(v.getByLabelText('Withdraw')).not.toBeBusy();
      await fireEvent.press(v.getByLabelText('Reject'));
      expect(v.queryByText('Reject proposal')).toBeNull();
    };
    await expectSending();
    expect(mockReject).not.toHaveBeenCalled();
    await wait(500);
    await expectSending();
    await wait(1000);
    expect(mockReject).toHaveBeenCalledTimes(1);
    expect(mockReject).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'Too much', maxFee: 2000n })
    );

    await act(async () => resolve(sent));
    for (const label of ['Approve', 'Reject', 'Withdraw'])
      expect(v.getByLabelText(label)).toBeEnabled();
    expect(v.getByLabelText('Reject')).not.toBeBusy();
    await wait(1000);
    expect(mockReject).toHaveBeenCalledTimes(1);
    await fireEvent.press(v.getByLabelText('Reject'));
    expect(v.getByLabelText('Reason (optional)').props.value).toBe('');
  });

  it('sends nothing when the screen goes away during the delay', async () => {
    const v = await openSheet();
    await fireEvent.press(v.getByLabelText('Send rejection'));
    await wait(100);
    await v.unmount();
    await wait(1000);
    expect(mockReject).not.toHaveBeenCalled();
    expect(alert).not.toHaveBeenCalled();
  });

  it('keeps the reason after an error and offers it with a fresh fee', async () => {
    mockReject.mockRejectedValueOnce(
      new LedgerUserRejectedError('Rejected on the connected Ledger')
    );
    const v = await openSheet();
    await fireEvent.press(v.getByLabelText('Send rejection'));
    await wait(500);
    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert).toHaveBeenCalledWith(
      'Group payment',
      'Rejected on the connected Ledger'
    );
    await wait(1000);
    expect(v.queryByText('Reject proposal')).toBeNull();
    expect(v.getByLabelText('Reject')).toBeEnabled();

    mockCheckSend.mockResolvedValue({ quote: { total: 3000n } });
    await fireEvent.press(v.getByLabelText('Reject'));
    expect(v.getByText('Reject proposal')).toBeTruthy();
    expect(v.getByLabelText('Reason (optional)').props.value).toBe('Too much');
    expect(v.getByText('Note fee: 0.003 VOI')).toBeTruthy();
    mockReject.mockResolvedValueOnce(sent);
    await fireEvent.press(v.getByLabelText('Send rejection'));
    await wait(500);
    expect(mockReject).toHaveBeenCalledTimes(2);
    expect(mockReject).toHaveBeenLastCalledWith(
      expect.objectContaining({ reason: 'Too much', maxFee: 3000n })
    );
  });

  it('withdraws without the delay or the sending progress', async () => {
    mockRow.proposals = [{ ...proposal(), proposer: mockAccount }];
    const { promise, resolve } = Promise.withResolvers<typeof sent>();
    mockWithdraw.mockReturnValue(promise);
    const v = await card();
    await fireEvent.press(v.getByLabelText('Withdraw'));
    const buttons = alert.mock.calls[0][2];
    await act(async () => buttons[1].onPress());
    expect(mockWithdraw).toHaveBeenCalledTimes(1);
    expect(v.getByLabelText('Reject')).toBeDisabled();
    expect(v.getByLabelText('Reject')).not.toBeBusy();
    await act(async () => resolve(sent));
    expect(v.getByLabelText('Reject')).toBeEnabled();
  });

  it('shows no sending progress while the fee is read', async () => {
    const { promise, resolve } = Promise.withResolvers<object>();
    mockCheckSend.mockReturnValue(promise);
    const v = await card();
    await fireEvent.press(v.getByLabelText('Reject'));
    expect(v.getByLabelText('Reject')).toBeDisabled();
    expect(v.getByLabelText('Reject')).not.toBeBusy();
    await act(async () => resolve({ quote: { total: 1000n } }));
    expect(v.getByText('Reject proposal')).toBeTruthy();
  });
});
