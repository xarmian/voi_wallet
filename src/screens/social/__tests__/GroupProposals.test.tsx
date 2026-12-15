import React from 'react';
import { Alert } from 'react-native';
import type algosdk from 'algosdk';
import * as pqFees from '@/services/transactions/pqFees';
import { proposalBytes } from '@/services/messaging/groups/groupKeys';
import { FALCON_FEE_MULTIPLIER } from '@/services/secure/falcon/postQuantum';
import { MessageFeeChangedError } from '@/services/messaging/types';
import { act, fireEvent, render } from '@testing-library/react-native';
import { ThemeProvider } from '@/contexts/ThemeContext';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { a, b, c, list } from '@/services/messaging/groups/__tests__/fixtures';
import {
  bodies,
  ctx,
  group,
  params,
  pay,
  funded,
} from '@/services/messaging/groups/__tests__/proposalFixtures';
import { classifyProposal } from '@/services/messaging/groups/proposalShape';
import type { ProposalState } from '@/services/messaging/groups/proposals';
import { registerFreshAuthPrompter } from '@/services/secure/freshAuth';
import { formatAddress } from '@/utils/address';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('react-native-reanimated', () =>
  require('react-native-reanimated/mock')
);
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('@/components/account/AccountAvatar', () => () => null);
const mockNav = {
  navigate: jest.fn(),
  goBack: jest.fn(),
  pop: jest.fn(),
  isFocused: () => true,
};
const mockApprove = jest.fn();
const mockReject = jest.fn();
const mockCheckSend = jest.fn();
const mockSimulate = jest.fn();
jest.mock('@/services/messaging/groups/approve', () => ({
  rejectProposal: (...args: unknown[]) => mockReject(...args),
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
jest.mock('@/store/walletStore', () => ({
  useWalletStore: (selector: any) =>
    selector({
      wallet: { accounts: [{ address: mockAccount, type: 'standard' }] },
    }),
  useAccounts: () => [{ address: mockAccount, type: 'standard' }],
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
  proposals: [proposal()],
  keyChanges: [],
  pendingApprovals: [],
  proposalRound: 20,
};
beforeEach(() => {
  mockRow.proposals = [proposal()];
  mockNav.navigate.mockClear();
  mockReject.mockReset();
  mockCheckSend.mockReset().mockResolvedValue({ quote: { total: 1000n } });
  mockApprove.mockResolvedValue({ confirmed: true });
});
function mount(child: React.ReactNode) {
  return render(
    <SafeAreaProvider
      initialMetrics={{
        frame: { x: 0, y: 0, width: 375, height: 800 },
        insets: { top: 0, left: 0, right: 0, bottom: 0 },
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
it('reviews the decoded payment, fees, window and balance before fresh authentication', async () => {
  const Screen = require('../GroupProposalReviewScreen').default;
  const prompt = jest.fn(async () => true);
  const unregister = registerFreshAuthPrompter(prompt);
  try {
    const v = await mount(<Screen />);
    for (const copy of [
      /123\.456789 VOI/,
      /Group fee.*0\.001 VOI/,
      /Note fee.*0\.001 VOI/,
      /Expires in about/,
      /76\.542211 VOI/,
      /Garden wrote:/,
      /“Private trip amount”/,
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
      expect(v.getByText('Note fee: ' + voi(increased.total))).toBeTruthy();
      await fireEvent.press(v.getByLabelText('Send rejection'));
      expect(sent).toHaveBeenCalledWith(reason, increased.total);
      expect(mockCheckSend).toHaveBeenCalledTimes(2);
    } finally {
      alert.mockRestore();
      signer.mockRestore();
      jest.useRealTimers();
    }
  }
);
