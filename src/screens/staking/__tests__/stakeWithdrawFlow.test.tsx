/**
 * The Stake and Withdraw screens around the signing screen: a failed balance
 * read on Stake says so and can be retried; Withdraw's Max means withdraw
 * all, whose payout is shown as a lower bound; and a return from the signing
 * screen without a submitted result drops the built group, so the next
 * Continue builds and registers a fresh one. Both screens leave when the
 * staking setting is off, and Stake links to About staking from its header
 * and from the disclaimer above Sign and stake. Before the first stake on
 * this install, Stake asks for an acknowledgement; withdrawals never do.
 */
import React from 'react';
import {
  Text as MockText,
  TextInput as MockTextInput,
  TouchableOpacity as MockTouchableOpacity,
  View as MockView,
} from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';
import algosdk from 'algosdk';
import { NetworkId } from '@/types/network';
import {
  ALGO,
  constraints as mockConstraints,
  validatorWith,
} from '@/services/reti/__tests__/ruleFixtures';
import type { BuiltStakingGroup } from '@/services/reti/groups';
import {
  clearWalletBuiltGroups,
  isWalletBuiltGroup,
  registerWalletBuiltGroup,
} from '@/services/transactions/walletBuiltGroups';
import { getNavigationCallbacks } from '@/services/navigation/callbackRegistry';
import { useExperimentalStore } from '@/store/experimentalStore';
import { useStakingPrefsStore } from '@/store/stakingPrefsStore';

const NET = NetworkId.ALGORAND_MAINNET;
const ADDRESS = algosdk.encodeAddress(new Uint8Array(32).fill(9));

const mockValidator = validatorWith([[2000n * ALGO]]);
const mockPoolKey = {
  validatorId: mockValidator.id,
  poolId: 1n,
  poolAppId: 1000n,
};
const OTHER = algosdk.encodeAddress(new Uint8Array(32).fill(8));
const mockAccount = { id: 'acct-1', address: ADDRESS, type: 'standard' };
const mockOtherAccount = { id: 'acct-2', address: OTHER, type: 'standard' };
// The active account, which a test can switch while the screen is open.
let mockActiveAccount = mockAccount;
const mockAccountListeners = new Set<() => void>();
let mockRouteParams: Record<string, string> = {};
const mockNavigation = {
  navigate: jest.fn(),
  goBack: jest.fn(),
  dispatch: jest.fn(),
  isFocused: jest.fn(() => true),
};
const mockFocusListeners = new Set<() => void>();
const mockLoadAccountFunds = jest.fn();
const mockLoadStakerInfos = jest.fn();
const mockBuildStake = jest.fn();
const mockBuildWithdraw = jest.fn();
const mockSubmit = jest.fn(async (_result: unknown) => true);
const mockStoreActions = {
  loadValidators: jest.fn(),
  lookupValidator: jest.fn(),
  loadMyStakes: jest.fn(),
};
const mockStakeBalance = 5000n * ALGO;
const mockStakes = {
  status: 'ready',
  keys: [mockPoolKey],
  boxExists: true,
  infos: [
    {
      ok: true,
      info: {
        account: ADDRESS,
        balance: mockStakeBalance,
        totalRewarded: 0n,
        rewardTokenBalance: 0n,
        entryRound: 0n,
      },
    },
  ],
  ledger: null,
  ledgerError: false,
  fetchedAt: 1,
  error: null,
  errorAt: null,
};
const mockPoolStates = new Map();
const mockLookups = {};
const mockMbr = { addStakerMbr: 0n };
const mockConfig = {
  nativeToken: 'ALGO',
  capabilities: { reti: { registryAppId: 1 } },
};
const mockNfd = { status: 'unchecked', valueToVerify: 0n, check: jest.fn() };

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@react-navigation/native', () => {
  const ReactActual = jest.requireActual('react');
  return {
    useRoute: () => ({ params: mockRouteParams }),
    useNavigation: () => mockNavigation,
    // Runs on mount (the first focus) and again on each focus() below.
    useFocusEffect: (effect: () => void | (() => void)) => {
      const latest = ReactActual.useRef(effect);
      latest.current = effect;
      ReactActual.useEffect(() => {
        const run = () => {
          latest.current();
        };
        mockFocusListeners.add(run);
        run();
        return () => {
          mockFocusListeners.delete(run);
        };
      }, []);
    },
    CommonActions: { reset: (state: unknown) => ({ type: 'RESET', state }) },
  };
});
jest.mock('@/hooks/useThemedStyles', () => ({
  useThemedStyles: () => new Proxy({}, { get: () => ({}) }),
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/components/common/NFTBackground', () => ({
  NFTBackground: MockView,
}));
// The header renders only its right action (the About staking button).
jest.mock(
  '@/components/common/UniversalHeader',
  () =>
    ({ rightAction }: { rightAction?: React.ReactNode }) =>
      rightAction ?? null
);
jest.mock('@/components/common/GlassCard', () => ({ GlassCard: MockView }));
jest.mock('@/components/common/GlassButton', () => ({
  GlassButton: (p: {
    onPress: () => void;
    label: string;
    disabled?: boolean;
    testID?: string;
  }) => (
    <MockTouchableOpacity
      onPress={p.onPress}
      disabled={!!p.disabled}
      accessibilityState={{ disabled: !!p.disabled }}
      testID={p.testID}
    >
      <MockText>{p.label}</MockText>
    </MockTouchableOpacity>
  ),
}));
jest.mock('@/components/common/GlassInput', () => ({
  GlassInput: (p: object) => <MockTextInput {...p} />,
}));
jest.mock('@/components/network/CapabilityGate', () => ({
  CapabilityGate: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/components/network/NetworkSwitchPrompt', () => ({
  RouteNetworkGate: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/store/networkStore', () => ({
  useCurrentNetworkConfig: () => mockConfig,
}));
jest.mock('@/store/walletStore', () => {
  const ReactActual = jest.requireActual('react');
  return {
    useActiveAccount: () =>
      ReactActual.useSyncExternalStore(
        (listener: () => void) => {
          mockAccountListeners.add(listener);
          return () => {
            mockAccountListeners.delete(listener);
          };
        },
        () => mockActiveAccount
      ),
  };
});
jest.mock('@/store/stakingStore', () => ({
  useStakingValidators: () => [mockValidator],
  useStakingLookups: () => mockLookups,
  useStakingListStatus: () => 'ready',
  useStakingListFetchedAt: () => 1_700_000_000_000,
  useStakingConstraints: () => mockConstraints,
  useStakingMbr: () => mockMbr,
  useStakingPoolStates: () => mockPoolStates,
  useStakesFor: () => mockStakes,
  useStakingStore: (select: (s: unknown) => unknown) =>
    select(mockStoreActions),
}));
jest.mock('@/components/staking/hooks', () => ({
  useAssetUnit: () => null,
  useGatingEligibility: () => 'met',
  useNfdSegmentCheck: () => mockNfd,
}));
jest.mock('@/components/staking/useStakingSubmit', () => ({
  useStakingSubmit: () => mockSubmit,
}));
jest.mock('@/services/secure/keyManager', () => ({
  SecureKeyManager: {
    resolveSigningRoute: async (address: string) => ({
      kind: 'software',
      signingAddress: address,
    }),
  },
}));
jest.mock('@/services/network', () => ({
  NetworkService: {
    getInstance: () => ({
      getSuggestedParams: async () => ({ minFee: 1000n }),
    }),
  },
}));
jest.mock('@/services/reti/source', () => ({
  retiSourceFor: () => ({ registryAddress: 'REGISTRY' }),
}));
jest.mock('@/services/reti/reads', () => ({
  loadAccountFunds: (...args: unknown[]) => mockLoadAccountFunds(...args),
  loadValidator: async () => mockValidator,
  loadStakerPoolKeys: async () => ({ keys: [], boxExists: true }),
  loadGatingAssetIds: async () => null,
  loadStakerInfos: (...args: unknown[]) => mockLoadStakerInfos(...args),
}));
jest.mock('@/services/reti/groups', () => ({
  ...jest.requireActual('@/services/reti/groups'),
  buildStakeGroup: (...args: unknown[]) => mockBuildStake(...args),
  buildWithdrawGroup: (...args: unknown[]) => mockBuildWithdraw(...args),
}));

import StakeAmountScreen from '../StakeAmountScreen';
import WithdrawStakeScreen from '../WithdrawStakeScreen';

const FUNDS = { spendable: 10_000n * ALGO, held: [] };

let builds = 0;
/**
 * A built group sent by `sender`, whose bytes are registered, as the real
 * builder does.
 */
function builtGroup(
  kind: 'stake' | 'withdraw',
  sender: string
): BuiltStakingGroup {
  builds += 1;
  const txn = algosdk.makePaymentTxnWithSuggestedParamsFromObject({
    sender,
    receiver: sender,
    amount: 0,
    note: new TextEncoder().encode(`${kind}-group-${builds}`),
    suggestedParams: {
      fee: 1000,
      flatFee: true,
      minFee: 1000,
      firstValid: 1,
      lastValid: 1000,
      genesisHash: new Uint8Array(32),
      genesisID: 'test',
    },
  });
  const transactions = [
    Buffer.from(algosdk.encodeUnsignedTransaction(txn)).toString('base64'),
  ];
  registerWalletBuiltGroup(transactions, NET);
  return {
    kind,
    networkId: NET,
    transactions,
    pool: mockPoolKey,
    payment: 0n,
    fees: 4000n,
    extraFee: 0n,
    postQuantumFees: 0n,
    totalLeaving: 4000n,
    scheme: 'ed25519',
    optInAssetId: null,
    firstValid: 1n,
    lastValid: 1000n,
  } as BuiltStakingGroup;
}

const focus = async () => {
  await act(async () => {
    mockFocusListeners.forEach((run) => run());
  });
};
type View = Awaited<ReturnType<typeof render>>;
const press = async (
  view: View,
  testIdOrText: { id?: string; text?: string }
) => {
  await fireEvent.press(
    testIdOrText.id
      ? view.getByTestId(testIdOrText.id)
      : view.getByText(testIdOrText.text!)
  );
};
const type = async (view: View, id: string, text: string) => {
  await fireEvent.changeText(view.getByTestId(id), text);
};
const disabled = (view: View, id: string) =>
  view.getByTestId(id).props.accessibilityState?.disabled;

beforeEach(() => {
  useExperimentalStore.setState({ stakingEnabled: true });
  // The first-stake acknowledgement has its own cases below.
  useStakingPrefsStore.setState({ firstStakeAcknowledged: true });
  clearWalletBuiltGroups();
  mockFocusListeners.clear();
  mockNavigation.navigate.mockReset();
  mockNavigation.goBack.mockReset();
  mockLoadAccountFunds.mockReset();
  mockLoadAccountFunds.mockResolvedValue(FUNDS);
  mockLoadStakerInfos.mockReset();
  mockLoadStakerInfos.mockResolvedValue(mockStakes.infos);
  mockBuildStake.mockReset();
  mockBuildStake.mockImplementation(async (input: { staker: string }) =>
    builtGroup('stake', input.staker)
  );
  mockBuildWithdraw.mockReset();
  mockBuildWithdraw.mockImplementation(async (input: { staker: string }) =>
    builtGroup('withdraw', input.staker)
  );
  mockActiveAccount = mockAccount;
  mockAccountListeners.clear();
  mockSubmit.mockReset();
  mockSubmit.mockImplementation(async () => true);
});

afterEach(() => {
  useExperimentalStore.setState({ stakingEnabled: false });
  useStakingPrefsStore.setState({ firstStakeAcknowledged: false });
});

/** Make `other` the active account, as the account switcher does. */
const switchAccount = async (other: typeof mockAccount) => {
  await act(async () => {
    mockActiveAccount = other;
    mockAccountListeners.forEach((listener) => listener());
  });
};

/** A promise the test settles. */
function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

/**
 * Sign the group handed to the signing screen and start its submit, which
 * stays in flight until the returned `settle` is called with its outcome.
 */
const signAndHoldSubmit = async () => {
  let settle: (sent: boolean) => void = () => {};
  mockSubmit.mockImplementationOnce(
    () =>
      new Promise<boolean>((resolve) => {
        settle = resolve;
      })
  );
  const params = mockNavigation.navigate.mock.calls.at(-1)?.[1] as {
    callbackId: string;
  };
  const callbacks = getNavigationCallbacks(params.callbackId);
  let sending: Promise<void> | undefined;
  await act(async () => {
    sending = callbacks?.onSuccess?.({ signedTransactions: ['c2lnbmVk'] });
  });
  return {
    settle: async (sent: boolean) => {
      await act(async () => {
        settle(sent);
        await sending;
      });
    },
  };
};

describe('Stake', () => {
  beforeEach(() => {
    mockRouteParams = { networkId: NET, validatorId: '7' };
  });

  const renderStake = async () => {
    const view = await render(<StakeAmountScreen />);
    await act(async () => {});
    return view;
  };

  it('a failed balance read says so, keeps Continue off, and Retry reads again', async () => {
    mockLoadAccountFunds.mockRejectedValueOnce(new Error('algod timeout'));
    const view = await renderStake();
    await type(view, 'stake-amount', '2000');
    expect(view.getByTestId('stake-funds-error')).toBeTruthy();
    expect(view.getByText(/Couldn't read this account's balance/)).toBeTruthy();
    expect(disabled(view, 'stake-continue')).toBe(true);

    await press(view, { id: 'stake-funds-retry' });
    expect(mockLoadAccountFunds).toHaveBeenCalledTimes(2);
    expect(view.queryByTestId('stake-funds-error')).toBeNull();
    expect(view.getByText(/Available to stake/)).toBeTruthy();
    expect(disabled(view, 'stake-continue')).toBe(false);
  });

  it('reads the balance again on focus', async () => {
    mockLoadAccountFunds.mockRejectedValueOnce(new Error('algod timeout'));
    const view = await renderStake();
    expect(view.getByTestId('stake-funds-error')).toBeTruthy();
    await focus();
    expect(mockLoadAccountFunds).toHaveBeenCalledTimes(2);
    expect(view.queryByTestId('stake-funds-error')).toBeNull();
  });

  it('Max keeps the minimum balance a reward-token opt-in adds', async () => {
    mockValidator.config.rewardTokenId = 99n;
    try {
      const view = await renderStake();
      // 10,000 less the 0.24 headroom, five fees of 0.001 and the 0.1
      // minimum balance the opt-in adds.
      expect(view.getByText('Available to stake: 9,999.655 ALGO')).toBeTruthy();
      await press(view, { text: 'Max' });
      expect(view.getByTestId('stake-amount').props.value).toBe('9999.655');
      await press(view, { id: 'stake-continue' });
      expect(mockBuildStake).toHaveBeenCalledTimes(1);
      expect(mockBuildStake.mock.calls[0][0]).toMatchObject({
        amount: 9_999_655_000n,
        optIn: true,
      });
    } finally {
      mockValidator.config.rewardTokenId = 0n;
    }
  });

  it('a return from the signing screen drops the built group; Continue builds a new one', async () => {
    const view = await renderStake();
    await type(view, 'stake-amount', '2000');
    await press(view, { id: 'stake-continue' });
    expect(mockBuildStake).toHaveBeenCalledTimes(1);
    const first: BuiltStakingGroup = await mockBuildStake.mock.results[0].value;

    await press(view, { id: 'stake-sign' });
    expect(mockNavigation.navigate).toHaveBeenCalledWith(
      'UniversalTransactionSigning',
      expect.objectContaining({
        transactions: first.transactions,
        walletBuiltFees: true,
      })
    );
    expect(isWalletBuiltGroup(first.transactions, NET)).toBe(true);

    // Back without a submitted result.
    await focus();
    expect(isWalletBuiltGroup(first.transactions, NET)).toBe(false);
    expect(view.queryByTestId('stake-sign')).toBeNull();
    expect(view.getByTestId('stake-amount').props.value).toBe('2000');

    await press(view, { id: 'stake-continue' });
    expect(mockBuildStake).toHaveBeenCalledTimes(2);
    const second: BuiltStakingGroup =
      await mockBuildStake.mock.results[1].value;
    expect(isWalletBuiltGroup(second.transactions, NET)).toBe(true);
    expect(view.getByTestId('stake-sign')).toBeTruthy();
  });
});

describe('Stake while a signed group is being sent', () => {
  beforeEach(() => {
    mockRouteParams = { networkId: NET, validatorId: '7' };
  });

  it('a return keeps the flow blocked until the send settles; a failed send then drops the group', async () => {
    const view = await render(<StakeAmountScreen />);
    await act(async () => {});
    await type(view, 'stake-amount', '2000');
    await press(view, { id: 'stake-continue' });
    await press(view, { id: 'stake-sign' });
    const held = await signAndHoldSubmit();

    // Back while the send is in flight: nothing can build or sign again.
    await focus();
    const sign = view.queryByTestId('stake-sign');
    const next = sign ?? view.getByTestId('stake-continue');
    expect(next.props.accessibilityState?.disabled).toBe(true);
    await fireEvent.press(next);
    expect(mockBuildStake).toHaveBeenCalledTimes(1);
    expect(mockNavigation.navigate).toHaveBeenCalledTimes(1);

    // The send failed: the group is dropped and Continue builds afresh.
    await held.settle(false);
    expect(view.queryByTestId('stake-sign')).toBeNull();
    expect(disabled(view, 'stake-continue')).toBe(false);
    await press(view, { id: 'stake-continue' });
    expect(mockBuildStake).toHaveBeenCalledTimes(2);
  });
});

describe('One staking send at a time, across screens', () => {
  const stakeParams = { networkId: NET, validatorId: '7' };
  const withdrawParams = {
    networkId: NET,
    validatorId: '7',
    poolAppId: '1000',
    poolId: '1',
  };

  it('a new Stake or Withdraw screen stays blocked while another one is sending', async () => {
    mockRouteParams = stakeParams;
    const view = await render(<StakeAmountScreen key="first" />);
    await act(async () => {});
    await type(view, 'stake-amount', '2000');
    await press(view, { id: 'stake-continue' });
    await press(view, { id: 'stake-sign' });
    const held = await signAndHoldSubmit();

    // The user leaves that screen while the send is still running, and
    // opens Stake again: a new mount of the screen.
    await view.rerender(<StakeAmountScreen key="again" />);
    await act(async () => {});
    await type(view, 'stake-amount', '2000');
    expect(disabled(view, 'stake-continue')).toBe(true);
    await fireEvent.press(view.getByTestId('stake-continue'));
    expect(mockBuildStake).toHaveBeenCalledTimes(1);

    // Or opens Withdraw.
    mockRouteParams = withdrawParams;
    await view.rerender(<WithdrawStakeScreen key="withdraw" />);
    await act(async () => {});
    await type(view, 'withdraw-amount', '500');
    expect(disabled(view, 'withdraw-continue')).toBe(true);

    // Once the send settles, a new flow may start.
    await held.settle(true);
    mockRouteParams = stakeParams;
    await view.rerender(<StakeAmountScreen key="after" />);
    await act(async () => {});
    await type(view, 'stake-amount', '2000');
    expect(disabled(view, 'stake-continue')).toBe(false);
  });
});

describe('Withdraw', () => {
  beforeEach(() => {
    mockRouteParams = {
      networkId: NET,
      validatorId: '7',
      poolAppId: '1000',
      poolId: '1',
    };
  });

  const renderWithdraw = async () => {
    const view = await render(<WithdrawStakeScreen />);
    await act(async () => {});
    return view;
  };

  it('Max selects withdraw all, and its payout is shown as at least', async () => {
    const view = await renderWithdraw();
    await press(view, { text: 'Max' });
    expect(view.getByLabelText('Withdraw all').props.value).toBe(true);
    expect(view.queryByTestId('withdraw-amount')).toBeNull();

    await press(view, { id: 'withdraw-continue' });
    expect(mockBuildWithdraw).toHaveBeenCalledTimes(1);
    expect(mockBuildWithdraw.mock.calls[0][0].amount).toBe(0n);
    expect(view.getByText('Back to you, at least')).toBeTruthy();
    expect(view.queryByText('Back to you')).toBeNull();
  });

  it('a partial withdrawal shows the exact amount back', async () => {
    const view = await renderWithdraw();
    await type(view, 'withdraw-amount', '500');
    await press(view, { id: 'withdraw-continue' });
    expect(mockBuildWithdraw.mock.calls[0][0].amount).toBe(500n * ALGO);
    expect(view.getByText('Back to you')).toBeTruthy();
    expect(view.getByLabelText('Back to you: 500 ALGO')).toBeTruthy();
    expect(view.queryByText('Back to you, at least')).toBeNull();
  });

  it('a return from the signing screen drops the built group', async () => {
    const view = await renderWithdraw();
    await type(view, 'withdraw-amount', '500');
    await press(view, { id: 'withdraw-continue' });
    const built: BuiltStakingGroup =
      await mockBuildWithdraw.mock.results[0].value;
    await press(view, { id: 'withdraw-sign' });
    expect(mockNavigation.navigate).toHaveBeenCalledWith(
      'UniversalTransactionSigning',
      expect.objectContaining({ transactions: built.transactions })
    );
    await focus();
    expect(isWalletBuiltGroup(built.transactions, NET)).toBe(false);
    expect(view.queryByTestId('withdraw-sign')).toBeNull();
    await press(view, { id: 'withdraw-continue' });
    expect(mockBuildWithdraw).toHaveBeenCalledTimes(2);
  });

  it('a return while the withdrawal is being sent keeps the flow blocked', async () => {
    const view = await renderWithdraw();
    await type(view, 'withdraw-amount', '500');
    await press(view, { id: 'withdraw-continue' });
    await press(view, { id: 'withdraw-sign' });
    const held = await signAndHoldSubmit();
    await focus();
    const sign = view.queryByTestId('withdraw-sign');
    const next = sign ?? view.getByTestId('withdraw-continue');
    expect(next.props.accessibilityState?.disabled).toBe(true);
    await fireEvent.press(next);
    expect(mockBuildWithdraw).toHaveBeenCalledTimes(1);
    expect(mockNavigation.navigate).toHaveBeenCalledTimes(1);
    await held.settle(true);
  });
});

describe('An account switch on Stake and Withdraw', () => {
  const cases = [
    {
      name: 'Stake',
      params: { networkId: NET, validatorId: '7' } as Record<string, string>,
      Screen: StakeAmountScreen,
      prefix: 'stake',
      build: mockBuildStake,
      kind: 'stake' as const,
      amount: '2000',
    },
    {
      name: 'Withdraw',
      params: {
        networkId: NET,
        validatorId: '7',
        poolAppId: '1000',
        poolId: '1',
      },
      Screen: WithdrawStakeScreen,
      prefix: 'withdraw',
      build: mockBuildWithdraw,
      kind: 'withdraw' as const,
      amount: '500',
    },
  ];
  const ready = async (c: (typeof cases)[number]) => {
    mockRouteParams = c.params;
    const view = await render(<c.Screen />);
    await act(async () => {});
    await type(view, `${c.prefix}-amount`, c.amount);
    expect(disabled(view, `${c.prefix}-continue`)).toBe(false);
    return view;
  };

  it.each(cases)(
    '$name: a switch while the reads are pending builds nothing and shows no review',
    async (c) => {
      const reads = deferred<unknown>();
      const view = await ready(c);
      // The next read is Continue's.
      mockLoadAccountFunds.mockReturnValueOnce(reads.promise);
      await press(view, { id: `${c.prefix}-continue` });
      await switchAccount(mockOtherAccount);
      await act(async () => {
        reads.resolve(FUNDS);
      });
      expect(c.build).not.toHaveBeenCalled();
      expect(view.queryByTestId(`${c.prefix}-sign`)).toBeNull();
      expect(view.getByTestId(`${c.prefix}-continue`)).toBeTruthy();
    }
  );

  it.each(cases)(
    '$name: a switch while the build is pending releases the group and shows no review',
    async (c) => {
      const build = deferred<BuiltStakingGroup>();
      c.build.mockReturnValueOnce(build.promise);
      const view = await ready(c);
      await press(view, { id: `${c.prefix}-continue` });
      expect(c.build).toHaveBeenCalledTimes(1);
      await switchAccount(mockOtherAccount);
      const built = builtGroup(c.kind, ADDRESS);
      await act(async () => {
        build.resolve(built);
      });
      expect(isWalletBuiltGroup(built.transactions, NET)).toBe(false);
      expect(view.queryByTestId(`${c.prefix}-sign`)).toBeNull();
      expect(view.getByTestId(`${c.prefix}-continue`)).toBeTruthy();
    }
  );

  it.each(cases)(
    '$name: a switch with the review open drops it and its group',
    async (c) => {
      const view = await ready(c);
      await press(view, { id: `${c.prefix}-continue` });
      const built: BuiltStakingGroup = await c.build.mock.results[0].value;
      expect(view.getByTestId(`${c.prefix}-sign`)).toBeTruthy();
      await switchAccount(mockOtherAccount);
      expect(view.queryByTestId(`${c.prefix}-sign`)).toBeNull();
      expect(isWalletBuiltGroup(built.transactions, NET)).toBe(false);
      expect(view.getByTestId(`${c.prefix}-continue`)).toBeTruthy();
      expect(mockNavigation.navigate).not.toHaveBeenCalledWith(
        'UniversalTransactionSigning',
        expect.anything()
      );
    }
  );

  it.each(cases)(
    '$name: Sign refuses a group sent by another account',
    async (c) => {
      c.build.mockImplementationOnce(async () => builtGroup(c.kind, OTHER));
      const view = await ready(c);
      await press(view, { id: `${c.prefix}-continue` });
      await press(view, { id: `${c.prefix}-sign` });
      expect(mockNavigation.navigate).not.toHaveBeenCalledWith(
        'UniversalTransactionSigning',
        expect.anything()
      );
      expect(view.queryByTestId(`${c.prefix}-sign`)).toBeNull();
      expect(
        view.getByText('This summary expired. Review it again.')
      ).toBeTruthy();
    }
  );
});

describe('The staking setting', () => {
  const cases: {
    name: string;
    params: Record<string, string>;
    Screen: () => React.JSX.Element;
  }[] = [
    {
      name: 'Stake',
      params: { networkId: NET, validatorId: '7' },
      Screen: StakeAmountScreen,
    },
    {
      name: 'Withdraw',
      params: {
        networkId: NET,
        validatorId: '7',
        poolAppId: '1000',
        poolId: '1',
      },
      Screen: WithdrawStakeScreen,
    },
  ];

  it.each(cases)('$name goes back on mount when staking is off', async (c) => {
    useExperimentalStore.setState({ stakingEnabled: false });
    mockRouteParams = c.params;
    await render(<c.Screen />);
    await act(async () => {});
    expect(mockNavigation.goBack).toHaveBeenCalled();
  });

  it.each(cases)('$name stays when staking is on', async (c) => {
    mockRouteParams = c.params;
    await render(<c.Screen />);
    await act(async () => {});
    expect(mockNavigation.goBack).not.toHaveBeenCalled();
  });
});

describe('About staking from Stake', () => {
  const DISCLAIMER =
    'Rewards come from the pool and are not guaranteed. Voi Wallet does not run or control any pool.';

  beforeEach(() => {
    mockRouteParams = { networkId: NET, validatorId: '7' };
  });

  it('the header has an About staking button that opens it', async () => {
    const view = await render(<StakeAmountScreen />);
    await act(async () => {});
    const help = view.getByLabelText('About staking');
    expect(help.props.accessibilityRole).toBe('button');
    await fireEvent.press(help);
    expect(mockNavigation.navigate).toHaveBeenCalledWith('StakingHelp');
  });

  it('the review step shows the disclaimer above Sign and stake, and it opens About staking', async () => {
    const view = await render(<StakeAmountScreen />);
    await act(async () => {});
    // Not on the amount step: it sits with the signing action.
    expect(view.queryByText(DISCLAIMER)).toBeNull();

    await type(view, 'stake-amount', '2000');
    await press(view, { id: 'stake-continue' });
    expect(view.getByTestId('stake-sign')).toBeTruthy();
    const line = view.getByRole('button', { name: DISCLAIMER });
    expect(line.props.accessibilityHint).toBe('Opens About staking');

    await fireEvent.press(line);
    expect(mockNavigation.navigate).toHaveBeenCalledWith('StakingHelp');
  });
});

describe('The first-stake acknowledgement', () => {
  const BULLETS = [
    "Pools are run by independent validators, not by Voi Wallet. Voi Wallet does not vet them and can't recover funds from one.",
    'Rewards come from the pool, depend on its validator, and are not guaranteed.',
    "Your ALGO stays in the pool's on-chain contract until you withdraw it. Staking and withdrawing cost network fees.",
    'Nothing here is financial, investment or tax advice.',
  ];
  const acknowledged = () =>
    useStakingPrefsStore.getState().firstStakeAcknowledged;

  beforeEach(() => {
    useStakingPrefsStore.setState({ firstStakeAcknowledged: false });
    mockRouteParams = { networkId: NET, validatorId: '7' };
  });

  const toReview = async () => {
    const view = await render(<StakeAmountScreen />);
    await act(async () => {});
    await type(view, 'stake-amount', '2000');
    await press(view, { id: 'stake-continue' });
    return view;
  };

  it('the review asks first, and offers Sign and stake only after I understand', async () => {
    const view = await toReview();
    expect(view.getByRole('header', { name: 'Before you stake' })).toBeTruthy();
    for (const bullet of BULLETS) expect(view.getByText(bullet)).toBeTruthy();
    expect(view.queryByTestId('stake-sign')).toBeNull();
    expect(view.queryByText('Sign and stake')).toBeNull();

    await press(view, { text: 'I understand' });
    expect(acknowledged()).toBe(true);
    expect(view.queryByText('Before you stake')).toBeNull();
    await press(view, { id: 'stake-sign' });
    expect(mockNavigation.navigate).toHaveBeenCalledWith(
      'UniversalTransactionSigning',
      expect.anything()
    );
  });

  it('never shows once acknowledged', async () => {
    useStakingPrefsStore.setState({ firstStakeAcknowledged: true });
    const view = await toReview();
    expect(view.queryByText('Before you stake')).toBeNull();
    expect(view.getByTestId('stake-sign')).toBeTruthy();
  });

  it('Cancel leaves it unset, signs nothing, and goes back to the amount', async () => {
    const view = await toReview();
    await press(view, { text: 'Cancel' });
    expect(acknowledged()).toBe(false);
    expect(mockNavigation.navigate).not.toHaveBeenCalled();
    expect(view.queryByText('Before you stake')).toBeNull();
    expect(view.getByTestId('stake-amount').props.value).toBe('2000');

    // The next review asks again.
    await press(view, { id: 'stake-continue' });
    expect(view.getByText('Before you stake')).toBeTruthy();
    expect(view.queryByTestId('stake-sign')).toBeNull();
  });

  it('About staking opens the help and leaves it unset', async () => {
    const view = await toReview();
    const link = view.getByTestId('stake-ack-about');
    expect(link.props.accessibilityRole).toBe('button');
    await fireEvent.press(link);
    expect(mockNavigation.navigate).toHaveBeenCalledWith('StakingHelp');
    expect(acknowledged()).toBe(false);
    expect(view.getByText('Before you stake')).toBeTruthy();
  });

  it('a withdrawal never asks', async () => {
    mockRouteParams = {
      networkId: NET,
      validatorId: '7',
      poolAppId: '1000',
      poolId: '1',
    };
    const view = await render(<WithdrawStakeScreen />);
    await act(async () => {});
    await type(view, 'withdraw-amount', '500');
    await press(view, { id: 'withdraw-continue' });
    expect(view.queryByText('Before you stake')).toBeNull();
    expect(view.getByTestId('withdraw-sign')).toBeTruthy();
  });
});
