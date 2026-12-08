/**
 * Staking sits behind an Experimental setting: the staking list, a
 * validator's details and About staking go back on mount while it is off,
 * even while a network gate is showing, and stay while it is on. The list
 * links to About staking from its header; a validator's details say the
 * validator runs independently and that its estimated APY is not
 * guaranteed; About staking has every section.
 */
import React from 'react';
import {
  Text as MockText,
  TouchableOpacity as MockTouchableOpacity,
  View as MockView,
} from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';
import algosdk from 'algosdk';
import {
  constraints as mockConstraints,
  validatorWith,
} from '@/services/reti/__tests__/ruleFixtures';
import { useExperimentalStore } from '@/store/experimentalStore';

const ADDRESS = algosdk.encodeAddress(new Uint8Array(32).fill(9));
const mockValidator = validatorWith([[2000n]]);
const mockAccount = { id: 'acct-1', address: ADDRESS, type: 'standard' };
let mockRouteParams: Record<string, string> | undefined;
let mockGateOpen = true;
const mockNavigation = {
  navigate: jest.fn(),
  goBack: jest.fn(),
  dispatch: jest.fn(),
};
const mockStoreActions = {
  loadValidators: jest.fn(),
  lookupValidator: jest.fn(),
  loadMyStakes: jest.fn(),
  loadNfdNames: jest.fn(),
};
const mockPoolStates = new Map();
const mockEmpty = {};
const mockConfig = {
  id: 'algorand-mainnet',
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
jest.mock('@react-navigation/native', () => ({
  useRoute: () => ({ params: mockRouteParams }),
  useNavigation: () => mockNavigation,
  useFocusEffect: () => {},
}));
jest.mock('@/hooks/useThemedStyles', () => ({
  useThemedStyles: () => new Proxy({}, { get: () => ({}) }),
  useThemeColors: () => require('@/constants/themes').lightTheme.colors,
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/components/common/NFTBackground', () => ({
  NFTBackground: MockView,
}));
// The header renders its title and its right action.
jest.mock(
  '@/components/common/UniversalHeader',
  () =>
    function MockUniversalHeader({
      title,
      rightAction,
    }: {
      title: string;
      rightAction?: React.ReactNode;
    }) {
      return (
        <MockView>
          <MockText>{title}</MockText>
          {rightAction}
        </MockView>
      );
    }
);
jest.mock('@/components/common/GlassCard', () => ({ GlassCard: MockView }));
jest.mock('@/components/common/GlassButton', () => ({
  GlassButton: (p: { onPress: () => void; label: string; testID?: string }) => (
    <MockTouchableOpacity onPress={p.onPress} testID={p.testID}>
      <MockText>{p.label}</MockText>
    </MockTouchableOpacity>
  ),
}));
jest.mock('@/components/network/CapabilityGate', () => ({
  CapabilityGate: ({ children }: { children: React.ReactNode }) =>
    mockGateOpen ? children : <MockText>Not on this network</MockText>,
}));
jest.mock('@/store/networkStore', () => ({
  useCurrentNetworkConfig: () => mockConfig,
}));
jest.mock('@/store/walletStore', () => ({
  useActiveAccount: () => mockAccount,
}));
jest.mock('@/store/stakingStore', () => ({
  useStakingValidators: () => [mockValidator],
  useStakingLookups: () => mockEmpty,
  useStakingListStatus: () => 'ready',
  useStakingListError: () => null,
  useStakingListFetchedAt: () => 1_700_000_000_000,
  useStakingListRound: () => null,
  useStakingConstraints: () => mockConstraints,
  useStakingNfdNames: () => mockEmpty,
  useStakingPoolStates: () => mockPoolStates,
  useStakesFor: () => undefined,
  useStakingStore: Object.assign(
    (select: (s: unknown) => unknown) => select(mockStoreActions),
    { getState: () => mockStoreActions }
  ),
}));
jest.mock('@/components/staking/hooks', () => ({
  useAssetUnit: () => null,
  useGatingEligibility: () => 'none',
}));
jest.mock('@/services/secure/keyManager', () => ({
  SecureKeyManager: {
    resolveSigningRoute: async (address: string) => ({
      kind: 'software',
      signingAddress: address,
    }),
  },
}));

import StakingScreen from '../StakingScreen';
import ValidatorDetailScreen from '../ValidatorDetailScreen';
import StakingHelpScreen from '../StakingHelpScreen';

const screens = [
  { name: 'Staking', Screen: StakingScreen, params: undefined },
  {
    name: 'ValidatorDetail',
    Screen: ValidatorDetailScreen,
    params: { validatorId: mockValidator.id.toString() },
  },
  { name: 'StakingHelp', Screen: StakingHelpScreen, params: undefined },
];

const mount = async (element: React.ReactElement) => {
  const view = await render(element);
  await act(async () => {});
  return view;
};

beforeEach(() => {
  mockNavigation.navigate.mockReset();
  mockNavigation.goBack.mockReset();
  mockGateOpen = true;
  useExperimentalStore.setState({ stakingEnabled: true });
});

afterEach(() => {
  useExperimentalStore.setState({ stakingEnabled: false });
});

describe('The staking setting', () => {
  it.each(screens)(
    '$name goes back on mount when staking is off',
    async ({ Screen, params }) => {
      useExperimentalStore.setState({ stakingEnabled: false });
      mockRouteParams = params;
      await mount(<Screen />);
      expect(mockNavigation.goBack).toHaveBeenCalled();
    }
  );

  it.each(screens.filter((s) => s.name !== 'StakingHelp'))(
    '$name goes back while the network gate is showing',
    async ({ Screen, params }) => {
      useExperimentalStore.setState({ stakingEnabled: false });
      mockGateOpen = false;
      mockRouteParams = params;
      const view = await mount(<Screen />);
      expect(view.getByText('Not on this network')).toBeTruthy();
      expect(mockNavigation.goBack).toHaveBeenCalled();
    }
  );

  it.each(screens)(
    '$name stays when staking is on',
    async ({ Screen, params }) => {
      mockRouteParams = params;
      await mount(<Screen />);
      expect(mockNavigation.goBack).not.toHaveBeenCalled();
    }
  );
});

describe('Staking', () => {
  it('the header has an About staking button that opens it', async () => {
    mockRouteParams = undefined;
    const view = await mount(<StakingScreen />);
    const help = view.getByLabelText('About staking');
    expect(help.props.accessibilityRole).toBe('button');
    await fireEvent.press(help);
    expect(mockNavigation.navigate).toHaveBeenCalledWith('StakingHelp');
  });
});

describe('Validator details', () => {
  it('shows Est. APY with its not-guaranteed note, and that the validator runs independently', async () => {
    mockRouteParams = { validatorId: mockValidator.id.toString() };
    const view = await mount(<ValidatorDetailScreen />);
    expect(view.getByText('Est. APY')).toBeTruthy();
    expect(view.queryByText('APY')).toBeNull();
    expect(
      view.getByText(
        "Based on recent rewards across this validator's pools. Not guaranteed."
      )
    ).toBeTruthy();
    expect(
      view.getByText('Run independently, not by Voi Wallet.')
    ).toBeTruthy();
  });
});

describe('About staking', () => {
  it('has every section, each with a heading and its text', async () => {
    mockRouteParams = undefined;
    const view = await mount(<StakingHelpScreen />);
    expect(view.getByText('About staking')).toBeTruthy();
    const headings = view.getAllByRole('header').map((h) => h.props.children);
    expect(headings).toEqual([
      'What staking is',
      'Réti pools',
      'Independent pools',
      'Where rewards come from',
      'No guarantee',
      'Your keys',
      'Fees and minimums',
      'Not advice',
    ]);
    expect(
      view.getByText('Nothing here is financial, investment or tax advice.')
    ).toBeTruthy();
    expect(
      view.getByText(/Your ALGO sits in the pool's on-chain contract/)
    ).toBeTruthy();
  });
});
