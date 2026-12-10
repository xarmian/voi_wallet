/**
 * Claiming a pool's pending reward token without withdrawing: My stakes
 * offers Claim on a pool only when the validator has a reward token and
 * some is pending there; the Claim screen reads again at Continue and
 * refuses when nothing is pending then, notes an opt-in when the token isn't
 * held, keeps Continue off for an account that can't sign, and summarises
 * the claim (the token as a lower bound, fees, total leaving) before handing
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
const mockAccount = { id: 'acct-1', address: ADDRESS, type: 'standard' };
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
jest.mock('@/store/walletStore', () => ({
  useActiveAccount: () => mockAccount,
}));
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
/** A built claim group whose bytes are registered, as the builder does. */
function builtClaim(optIn: boolean): BuiltStakingGroup {
  builds += 1;
  const transactions = [
    Buffer.from(`claim-group-${builds}`).toString('base64'),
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
  mockBuildClaim.mockImplementation(async (input: { optIn: boolean }) =>
    builtClaim(input.optIn)
  );
  mockSubmit.mockReset();
  mockSubmit.mockImplementation(async () => true);
});

afterEach(() => {
  useExperimentalStore.setState({ stakingEnabled: false });
});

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

  it('the review shows the token claimed as a lower bound, fees and total leaving', async () => {
    const view = await renderClaim();
    await fireEvent.press(view.getByTestId('claim-continue'));
    expect(
      view.getByLabelText(
        'Reward token claimed, at least: 2.5 TKN, Any paid to the pool before this runs is added'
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

  it('goes back on mount when staking is off', async () => {
    useExperimentalStore.setState({ stakingEnabled: false });
    await renderClaim();
    expect(mockNavigation.goBack).toHaveBeenCalled();
  });
});
