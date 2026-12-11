/**
 * The staking screens under large text: Max on the amount step stays inside
 * its card, a validator's figures move below their labels whole, its pools'
 * app ids stay whole, and the tab labels fit their tabs. At the default text
 * size nothing differs from the plain rows.
 */
import React from 'react';
import { StyleSheet, View as MockView } from 'react-native';
import { act, render } from '@testing-library/react-native';
import algosdk from 'algosdk';

import { lightTheme } from '@/constants/themes';
import {
  ALGO,
  constraints as mockConstraints,
  validatorWith,
} from '@/services/reti/__tests__/ruleFixtures';
import { useExperimentalStore } from '@/store/experimentalStore';

let mockFontScale = 1;
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true,
  default: () => ({
    width: 402,
    height: 874,
    scale: 3,
    fontScale: mockFontScale,
  }),
}));

const ADDRESS = algosdk.encodeAddress(new Uint8Array(32).fill(9));
const mockValidator = validatorWith([[2000n * ALGO]]);
const mockAccount = { id: 'acct-1', address: ADDRESS, type: 'standard' };
let mockRouteParams: Record<string, string> | undefined;
const mockNavigation = {
  navigate: jest.fn(),
  goBack: jest.fn(),
  isFocused: () => true,
};
const mockStoreActions = {
  loadValidators: jest.fn(),
  lookupValidator: jest.fn(),
  loadMyStakes: jest.fn(),
  loadNfdNames: jest.fn(),
};
const mockPoolStates = new Map();
const mockEmpty = {};
const mockStakes = {
  status: 'ready',
  keys: [],
  infos: [],
  boxExists: true,
  fetchedAt: 1,
};
const mockMbr = { addStakerMbr: 0n };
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
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/components/common/NFTBackground', () => ({
  NFTBackground: MockView,
}));
jest.mock('@/components/common/UniversalHeader', () => () => null);
jest.mock('@/components/common/GlassCard', () => ({ GlassCard: MockView }));
jest.mock('@/components/common/GlassButton', () => ({
  GlassButton: (p: { label: string }) => <MockView testID={p.label} />,
}));
jest.mock('@/components/common/GlassInput', () => ({
  GlassInput: () => null,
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
  useStakingLookups: () => mockEmpty,
  useStakingListStatus: () => 'ready',
  useStakingListError: () => null,
  useStakingListFetchedAt: () => 1_700_000_000_000,
  useStakingListRound: () => null,
  useStakingConstraints: () => mockConstraints,
  useStakingMbr: () => mockMbr,
  useStakingNfdNames: () => mockEmpty,
  useStakingPoolStates: () => mockPoolStates,
  useStakesFor: () => mockStakes,
  useStakingStore: Object.assign(
    (select: (s: unknown) => unknown) => select(mockStoreActions),
    { getState: () => mockStoreActions }
  ),
}));
jest.mock('@/components/staking/hooks', () => ({
  useAssetUnit: () => null,
  useGatingEligibility: () => 'none',
  useNfdSegmentCheck: () => ({ status: 'met', check: jest.fn() }),
}));
jest.mock('@/components/staking/useStakingSubmit', () => ({
  useStakingSubmit: () => jest.fn(),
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
jest.mock('@/services/reti/source', () => ({ retiSourceFor: () => ({}) }));
jest.mock('@/services/reti/reads', () => ({
  loadAccountFunds: async () => ({
    spendable: 416_154_646_630n,
    held: [],
  }),
}));

import StakeAmountScreen from '../StakeAmountScreen';
import StakingScreen from '../StakingScreen';
import ValidatorDetailScreen from '../ValidatorDetailScreen';

const ITEM = {
  flexGrow: 1,
  flexShrink: 0,
  flexBasis: 'auto',
  maxWidth: '100%',
};
const styleOf = (node: { props: { style?: unknown } }) =>
  StyleSheet.flatten(node.props.style as never) as Record<string, unknown>;

const mount = async (
  Screen: React.ComponentType,
  params?: Record<string, string>
) => {
  mockRouteParams = params;
  const view = await render(<Screen />);
  await act(async () => {});
  return view;
};

beforeEach(() => {
  useExperimentalStore.setState({ stakingEnabled: true });
});
afterEach(() => {
  mockFontScale = 1;
  useExperimentalStore.setState({ stakingEnabled: false });
});

describe('Stake, the Max row', () => {
  const renderMaxRow = async () => {
    const view = await mount(StakeAmountScreen, {
      networkId: 'algorand-mainnet',
      validatorId: mockValidator.id.toString(),
    });
    const text = view.getByText(/^Available to stake/);
    expect(view.getByTestId('Max').parent).toBe(text.parent);
    return { row: styleOf(text.parent!), text };
  };
  const NOTE = {
    fontSize: 13,
    color: lightTheme.colors.textSecondary,
    marginTop: 4,
  };
  const ROW = {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 8,
  };

  it('is one line at the default text size', async () => {
    const { row, text } = await renderMaxRow();

    expect(row).toStrictEqual(ROW);
    expect(styleOf(text)).toStrictEqual({ ...NOTE, flexShrink: 1 });
    expect(text.props.maxFontSizeMultiplier).toBeUndefined();
  });

  it.each([2, 3.1])(
    'wraps Max below the text, right-aligned, at font scale %s',
    async (fontScale) => {
      mockFontScale = fontScale;
      const { row, text } = await renderMaxRow();

      expect(row).toStrictEqual({
        ...ROW,
        flexWrap: 'wrap',
        justifyContent: 'flex-end',
        gap: 8,
      });
      expect(styleOf(text)).toStrictEqual({ ...NOTE, ...ITEM });
      // The amount, the longest word, always fits the card's 338.
      const words = [text.props.children].flat().join('').split(' ');
      const longest = Math.max(...words.map((word) => word.length));
      expect(
        longest * 13 * 0.62 * text.props.maxFontSizeMultiplier
      ).toBeCloseTo(338, 5);
    }
  );
});

describe('Validator details', () => {
  const renderDetails = async () => {
    const view = await mount(ValidatorDetailScreen, {
      validatorId: mockValidator.id.toString(),
    });
    const value = view.getByText('Capacity per pool').parent!.children[1];
    if (typeof value === 'string') throw new Error('no value column');
    const valueText = value.children[0];
    if (typeof valueText === 'string') throw new Error('no value text');
    return {
      row: styleOf(view.getByText('Capacity per pool').parent!),
      valueText,
      poolTitle: view.getByText(/^Pool 1 · app/),
    };
  };

  it('keeps one-line rows and values of at most two lines at the default text size', async () => {
    const { row, valueText, poolTitle } = await renderDetails();

    expect(row).toStrictEqual({
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'flex-start',
      paddingVertical: 6,
      gap: 12,
    });
    expect(valueText.props.numberOfLines).toBe(2);
    expect(styleOf(valueText)).toStrictEqual({
      fontSize: 14,
      fontWeight: '600',
      color: lightTheme.colors.text,
      textAlign: 'right',
    });
    expect(poolTitle.props.numberOfLines).toBe(1);
    expect(styleOf(poolTitle)).toMatchObject({ flexGrow: 1, width: 0 });
    expect(styleOf(poolTitle.parent!)).toStrictEqual({
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
    });
  });

  it('wraps the rows and the pool headers at large text', async () => {
    mockFontScale = 2;
    const { row, valueText, poolTitle } = await renderDetails();

    expect(row.flexWrap).toBe('wrap');
    expect(valueText.props.numberOfLines).toBeUndefined();
    expect(poolTitle.props.numberOfLines).toBeUndefined();
    expect(styleOf(poolTitle)).toMatchObject(ITEM);
    expect(styleOf(poolTitle)).not.toHaveProperty('width');
    expect(styleOf(poolTitle.parent!).flexWrap).toBe('wrap');
  });
});

it.each([
  [1, undefined, undefined],
  [2, 1, true],
])(
  'at font scale %s the tab labels have numberOfLines %s and adjustsFontSizeToFit %s',
  async (fontScale, numberOfLines, adjustsFontSizeToFit) => {
    mockFontScale = fontScale;
    const view = await mount(StakingScreen);
    for (const label of ['Validators', 'My stakes']) {
      const { props } = view.getByText(label);
      expect(props.numberOfLines).toBe(numberOfLines);
      expect(props.adjustsFontSizeToFit).toBe(adjustsFontSizeToFit);
    }
  }
);

it.each([
  [1, 1, undefined],
  [2, undefined, 'wrap'],
])(
  'at font scale %s a validator in the list has figures of numberOfLines %s and flexWrap %s',
  async (fontScale, numberOfLines, flexWrap) => {
    mockFontScale = fontScale;
    const view = await mount(StakingScreen);
    for (const label of [/^Commission /, /^Min /]) {
      const figure = view.getByText(label);
      expect(figure.props.numberOfLines).toBe(numberOfLines);
      expect(styleOf(figure.parent!).flexWrap).toBe(flexWrap);
    }
    // A long minimum is capped where its digits would split.
    expect(view.getByText(/^Min /).props.maxFontSizeMultiplier).toEqual(
      fontScale === 1 ? undefined : expect.any(Number)
    );
  }
);
