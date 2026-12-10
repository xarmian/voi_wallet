/**
 * Claiming a pool's pending reward token without withdrawing: My stakes
 * offers Claim on a pool only when the validator has a reward token and
 * some is pending there; the Claim screen reads again at Continue and
 * refuses when nothing is pending then, notes an opt-in when the token isn't
 * held, keeps Continue off for an account that can't sign, and summarises
 * the claim (the token pending now, fees, total leaving) before handing
 * it to the signing screen as "Confirm claim".
 */
import React from 'react';
import {
  Text as MockText,
  TouchableOpacity as MockTouchableOpacity,
  View as MockView,
} from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';
import algosdk from 'algosdk';
import { NetworkId } from '@/types/network';
import { ALGO, validatorWith } from '@/services/reti/__tests__/ruleFixtures';
import type { BuiltStakingGroup } from '@/services/reti/groups';
import {
  clearWalletBuiltGroups,
  isWalletBuiltGroup,
  registerWalletBuiltGroup,
} from '@/services/transactions/walletBuiltGroups';
import { useExperimentalStore } from '@/store/experimentalStore';
import type { StakeGroup } from '@/components/staking/stakeGroups';

const NET = NetworkId.ALGORAND_MAINNET;
const ADDRESS = algosdk.encodeAddress(new Uint8Array(32).fill(9));
const TOKEN = 99n;

const mockValidator = validatorWith([[2000n * ALGO]], {
  rewardTokenId: TOKEN,
});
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
const mockSigningRoute = jest.fn();
const mockLoadAccountFunds = jest.fn();
const mockLoadStakerInfos = jest.fn();
const mockBuildClaim = jest.fn();
const mockSubmit = jest.fn(async (_result: unknown) => true);
const mockStoreActions = {
  loadValidators: jest.fn(),
  loadMyStakes: jest.fn(),
};
const infoWith = (rewardTokenBalance: bigint) => ({
  ok: true,
  info: {
    account: ADDRESS,
    balance: 5000n * ALGO,
    totalRewarded: 0n,
    rewardTokenBalance,
    entryRound: 0n,
  },
});
const mockStakes = {
  status: 'ready',
  keys: [mockPoolKey],
  boxExists: true,
  infos: [infoWith(250n)],
  ledger: null,
  ledgerError: false,
  fetchedAt: 1,
  error: null,
  errorAt: null,
};
const mockPoolStates = new Map();
const mockConfig = {
  nativeToken: 'ALGO',
  capabilities: { reti: { registryAppId: 1 } },
};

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
    useFocusEffect: (effect: () => void | (() => void)) => {
      const latest = ReactActual.useRef(effect);
      latest.current = effect;
      ReactActual.useEffect(() => {
        latest.current();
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
jest.mock('@/components/common/UniversalHeader', () => () => null);
jest.mock('@/components/common/GlassCard', () => ({ GlassCard: MockView }));
jest.mock('@/components/common/GlassButton', () => ({
  GlassButton: (p: {
    onPress: () => void;
    label: string;
    disabled?: boolean;
    testID?: string;
    accessibilityLabel?: string;
  }) => (
    <MockTouchableOpacity
      onPress={p.onPress}
      disabled={!!p.disabled}
      accessibilityState={{ disabled: !!p.disabled }}
      accessibilityLabel={p.accessibilityLabel}
      testID={p.testID}
    >
      <MockText>{p.label}</MockText>
    </MockTouchableOpacity>
  ),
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
  useStakingPoolStates: () => mockPoolStates,
  useStakesFor: () => mockStakes,
  useStakingStore: (select: (s: unknown) => unknown) =>
    select(mockStoreActions),
}));
jest.mock('@/components/staking/hooks', () => ({
  useAssetUnit: () => ({ unit: 'TKN', decimals: 2 }),
}));
jest.mock('@/components/staking/useStakingSubmit', () => ({
  useStakingSubmit: () => mockSubmit,
}));
jest.mock('@/services/secure/keyManager', () => ({
  SecureKeyManager: {
    resolveSigningRoute: (...args: unknown[]) => mockSigningRoute(...args),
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
  loadStakerInfos: (...args: unknown[]) => mockLoadStakerInfos(...args),
}));
jest.mock('@/services/reti/groups', () => ({
  ...jest.requireActual('@/services/reti/groups'),
  buildClaimGroup: (...args: unknown[]) => mockBuildClaim(...args),
}));

import ClaimStakeRewardScreen from '../ClaimStakeRewardScreen';
import { StakeGroupCard } from '@/components/staking/StakeGroupCard';

let builds = 0;
/**
 * A built claim group sent by `sender`, whose bytes are registered, as the
 * builder does.
 */
function builtClaim(optIn: boolean, sender: string): BuiltStakingGroup {
  builds += 1;
  const txn = algosdk.makePaymentTxnWithSuggestedParamsFromObject({
    sender,
    receiver: sender,
    amount: 0,
    note: new TextEncoder().encode(`claim-group-${builds}`),
    suggestedParams: {
      fee: 1000,
      flatFee: true,
      minFee: 1000,
      firstValid: 1,
      lastValid: 200,
      genesisHash: new Uint8Array(32),
      genesisID: 'test',
    },
  });
  const transactions = [
    Buffer.from(algosdk.encodeUnsignedTransaction(txn)).toString('base64'),
  ];
  registerWalletBuiltGroup(transactions, NET);
  return {
    kind: 'claim',
    networkId: NET,
    transactions,
    pool: mockPoolKey,
    payment: 0n,
    fees: 4000n,
    extraFee: 1000n,
    postQuantumFees: 0n,
    totalLeaving: 4000n,
    scheme: 'ed25519',
    optInAssetId: optIn ? TOKEN : null,
    firstValid: 1n,
    lastValid: 200n,
  } as BuiltStakingGroup;
}

type View = Awaited<ReturnType<typeof render>>;
const disabled = (view: View, id: string) =>
  view.getByTestId(id).props.accessibilityState?.disabled;

beforeEach(() => {
  useExperimentalStore.setState({ stakingEnabled: true });
  clearWalletBuiltGroups();
  mockRouteParams = {
    networkId: NET,
    validatorId: '7',
    poolAppId: '1000',
    poolId: '1',
  };
  mockStakes.infos = [infoWith(250n)];
  mockNavigation.navigate.mockReset();
  mockNavigation.goBack.mockReset();
  mockSigningRoute.mockReset();
  mockSigningRoute.mockImplementation(async (address: string) => ({
    kind: 'software',
    signingAddress: address,
  }));
  mockLoadAccountFunds.mockReset();
  mockLoadAccountFunds.mockResolvedValue({
    spendable: 10n * ALGO,
    held: [{ assetId: TOKEN, amount: 0n }],
  });
  mockLoadStakerInfos.mockReset();
  mockLoadStakerInfos.mockResolvedValue([infoWith(250n)]);
  mockBuildClaim.mockReset();
  mockBuildClaim.mockImplementation(
    async (input: { optIn: boolean; staker: string }) =>
      builtClaim(input.optIn, input.staker)
  );
  mockActiveAccount = mockAccount;
  mockAccountListeners.clear();
  mockSubmit.mockReset();
  mockSubmit.mockImplementation(async () => true);
});

afterEach(() => {
  useExperimentalStore.setState({ stakingEnabled: false });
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

const renderClaim = async () => {
  const view = await render(<ClaimStakeRewardScreen />);
  await act(async () => {});
  return view;
};

describe('Claim on My stakes', () => {
  const groupWith = (rewardTokenId: bigint, pending: bigint): StakeGroup => ({
    validatorId: 7n,
    validator: validatorWith([[2000n * ALGO]], { rewardTokenId }),
    pools: [{ key: mockPoolKey, info: infoWith(pending).info }],
    staked: 5000n * ALGO,
    partial: false,
    rewards: { kind: 'updating' },
    rewardTokenBalance: pending,
  });
  const card = (group: StakeGroup, onClaim?: jest.Mock) =>
    render(
      <StakeGroupCard
        group={group}
        nativeToken="ALGO"
        onPress={() => {}}
        onWithdraw={() => {}}
        onClaim={onClaim}
      />
    );

  it('shows Claim with a reward token and some pending, and opens the claim', async () => {
    const onClaim = jest.fn();
    const view = await card(groupWith(TOKEN, 250n), onClaim);
    const button = view.getByTestId('claim-pool-1000');
    expect(button.props.accessibilityLabel).toBe(
      'Claim reward token from pool 1'
    );
    await fireEvent.press(button);
    expect(onClaim).toHaveBeenCalledWith(
      expect.objectContaining({ key: mockPoolKey })
    );
  });

  it('no Claim with nothing pending, no reward token, or no handler', async () => {
    for (const [group, onClaim] of [
      [groupWith(TOKEN, 0n), jest.fn()],
      [groupWith(0n, 250n), jest.fn()],
      [groupWith(TOKEN, 250n), undefined],
    ] as const) {
      const view = await card(group, onClaim);
      expect(view.queryByTestId('claim-pool-1000')).toBeNull();
      expect(view.getByTestId('withdraw-pool-1000')).toBeTruthy();
      await view.unmount();
    }
  });
});

describe('ClaimStakeRewardScreen', () => {
  it('shows the pending token and lets Continue build the claim', async () => {
    const view = await renderClaim();
    expect(view.getByLabelText('Pending reward token: 2.5 TKN')).toBeTruthy();
    expect(disabled(view, 'claim-continue')).toBe(false);
    await fireEvent.press(view.getByTestId('claim-continue'));
    expect(mockBuildClaim).toHaveBeenCalledTimes(1);
    expect(mockBuildClaim.mock.calls[0][0]).toMatchObject({
      pool: mockPoolKey,
      rewardTokenBalance: 250n,
      optIn: false,
      staker: ADDRESS,
    });
  });

  it('a fresh read of nothing pending at Continue refuses and builds nothing', async () => {
    mockLoadStakerInfos.mockResolvedValue([infoWith(0n)]);
    const view = await renderClaim();
    await fireEvent.press(view.getByTestId('claim-continue'));
    expect(view.getByTestId('claim-blocked')).toBeTruthy();
    expect(
      view.getByText('Nothing to claim from this pool right now.')
    ).toBeTruthy();
    expect(mockBuildClaim).not.toHaveBeenCalled();
    expect(view.queryByTestId('claim-sign')).toBeNull();
  });

  it('nothing pending in the store blocks Continue', async () => {
    mockStakes.infos = [infoWith(0n)];
    const view = await renderClaim();
    expect(
      view.getByText('Nothing to claim from this pool right now.')
    ).toBeTruthy();
    expect(disabled(view, 'claim-continue')).toBe(true);
  });

  it('adds the opt-in when the token is not held, and notes it', async () => {
    mockLoadAccountFunds.mockResolvedValue({ spendable: 10n * ALGO, held: [] });
    const view = await renderClaim();
    await fireEvent.press(view.getByTestId('claim-continue'));
    expect(mockBuildClaim.mock.calls[0][0].optIn).toBe(true);
    expect(
      view.getByText('Includes an opt-in; locks 0.1 ALGO of minimum balance')
    ).toBeTruthy();
  });

  it('no opt-in note when the token is held', async () => {
    const view = await renderClaim();
    await fireEvent.press(view.getByTestId('claim-continue'));
    expect(view.queryByText(/Includes an opt-in/)).toBeNull();
  });

  it("an account that can't sign gets its reason and Continue stays off", async () => {
    mockSigningRoute.mockResolvedValue({
      kind: 'unavailable',
      reason: 'This account is watch-only.',
    });
    const view = await renderClaim();
    expect(view.getByTestId('claim-blocked').props.children).toBe(
      'This account is watch-only.'
    );
    expect(disabled(view, 'claim-continue')).toBe(true);
    await fireEvent.press(view.getByTestId('claim-continue'));
    expect(mockBuildClaim).not.toHaveBeenCalled();
  });

  it('the review shows the token pending now, fees and total leaving', async () => {
    const view = await renderClaim();
    await fireEvent.press(view.getByTestId('claim-continue'));
    expect(
      view.getByLabelText(
        'Reward token pending now: 2.5 TKN, The pool pays out what is pending when this runs'
      )
    ).toBeTruthy();
    expect(view.getByLabelText('Network fees: 0.004 ALGO')).toBeTruthy();
    expect(
      view.getByLabelText('Total leaving the account: 0.004 ALGO')
    ).toBeTruthy();
    expect(
      view.getByLabelText('Pool: Pool 1 · app 1000, Verified')
    ).toBeTruthy();
  });

  it('Sign and claim hands the group to the signing screen as Confirm claim', async () => {
    const view = await renderClaim();
    await fireEvent.press(view.getByTestId('claim-continue'));
    const built: BuiltStakingGroup = await mockBuildClaim.mock.results[0].value;
    await fireEvent.press(view.getByTestId('claim-sign'));
    expect(mockNavigation.navigate).toHaveBeenCalledWith(
      'UniversalTransactionSigning',
      expect.objectContaining({
        title: 'Confirm claim',
        transactions: built.transactions,
        walletBuiltFees: true,
      })
    );
  });

  it('Cancel goes back to the claim step', async () => {
    const view = await renderClaim();
    await fireEvent.press(view.getByTestId('claim-continue'));
    await fireEvent.press(view.getByText('Cancel'));
    expect(view.queryByTestId('claim-sign')).toBeNull();
    expect(view.getByTestId('claim-continue')).toBeTruthy();
  });

  it('Sign refuses a group sent by another account and navigates nowhere', async () => {
    mockBuildClaim.mockImplementation(async (input: { optIn: boolean }) =>
      builtClaim(input.optIn, OTHER)
    );
    const view = await renderClaim();
    await fireEvent.press(view.getByTestId('claim-continue'));
    await fireEvent.press(view.getByTestId('claim-sign'));
    expect(mockNavigation.navigate).not.toHaveBeenCalled();
    expect(view.queryByTestId('claim-sign')).toBeNull();
    expect(
      view.getByText('This summary expired. Review it again.')
    ).toBeTruthy();
  });

  it('Sign hands over a group sent by the active account', async () => {
    const view = await renderClaim();
    await fireEvent.press(view.getByTestId('claim-continue'));
    await fireEvent.press(view.getByTestId('claim-sign'));
    expect(mockNavigation.navigate).toHaveBeenCalledWith(
      'UniversalTransactionSigning',
      expect.objectContaining({ account: mockAccount })
    );
  });

  it('an account switch while the reads are pending builds nothing and shows no review', async () => {
    const reads = deferred<unknown>();
    mockLoadStakerInfos.mockReturnValueOnce(reads.promise);
    const view = await renderClaim();
    await fireEvent.press(view.getByTestId('claim-continue'));
    await switchAccount(mockOtherAccount);
    await act(async () => {
      reads.resolve([infoWith(250n)]);
    });
    expect(mockBuildClaim).not.toHaveBeenCalled();
    expect(view.queryByTestId('claim-sign')).toBeNull();
    expect(view.queryByTestId('claim-blocked')).toBeNull();
    expect(view.getByTestId('claim-continue')).toBeTruthy();
  });

  it('an account switch while the build is pending releases the group and shows no review', async () => {
    const build = deferred<BuiltStakingGroup>();
    mockBuildClaim.mockReturnValueOnce(build.promise);
    const view = await renderClaim();
    await fireEvent.press(view.getByTestId('claim-continue'));
    expect(mockBuildClaim).toHaveBeenCalledTimes(1);
    await switchAccount(mockOtherAccount);
    const built = builtClaim(false, ADDRESS);
    await act(async () => {
      build.resolve(built);
    });
    expect(isWalletBuiltGroup(built.transactions, NET)).toBe(false);
    expect(view.queryByTestId('claim-sign')).toBeNull();
    expect(view.queryByTestId('claim-blocked')).toBeNull();
    expect(view.getByTestId('claim-continue')).toBeTruthy();
  });

  it('an account switch with the review open drops it and its group', async () => {
    const view = await renderClaim();
    await fireEvent.press(view.getByTestId('claim-continue'));
    const built: BuiltStakingGroup = await mockBuildClaim.mock.results[0].value;
    expect(view.getByTestId('claim-sign')).toBeTruthy();
    await switchAccount(mockOtherAccount);
    expect(view.queryByTestId('claim-sign')).toBeNull();
    expect(isWalletBuiltGroup(built.transactions, NET)).toBe(false);
    expect(view.getByTestId('claim-continue')).toBeTruthy();
    expect(mockNavigation.navigate).not.toHaveBeenCalled();
  });

  it('goes back on mount when staking is off', async () => {
    useExperimentalStore.setState({ stakingEnabled: false });
    await renderClaim();
    expect(mockNavigation.goBack).toHaveBeenCalled();
  });
});
