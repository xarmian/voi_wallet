/**
 * Tokens whose owner no longer holds enough: hidden until asked for, and
 * explained on a tap. The store, the rows and the sheet are real.
 */

import React from 'react';
import { act, fireEvent, render, within } from '@testing-library/react-native';

const OWNER = 'OWNER'.repeat(11) + 'ABC';
const mockNavigate = jest.fn();
let mockApprovals: object[] = [];
/** Owner balance by contract; one left out could not be read. */
let mockBalances: Record<number, string> = {};

jest.mock('@/services/mimir', () => ({
  MimirApiService: {
    forNetwork: () => ({
      getArc200ApprovalsForSpender: async () => ({ approvals: mockApprovals }),
      getArc200TokensMetadata: async (ids: number[]) => ({
        tokens: ids.map((contractId) => ({
          contractId,
          name: `Token ${contractId}`,
          symbol: 'TKN',
          decimals: 0,
          verified: 0,
        })),
      }),
      batchGetArc200Balances: async (
        pairs: { owner: string; contractId: number }[]
      ) => ({
        balances: new Map(
          pairs
            .filter(({ contractId }) => contractId in mockBalances)
            .map(({ owner, contractId }) => [
              `${contractId}_${owner}`,
              mockBalances[contractId],
            ])
        ),
        failed: new Set<string>(),
      }),
    }),
  },
}));
jest.mock('@/services/envoi', () => ({
  EnvoiService: { forNetwork: () => null },
}));
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('@/store/walletStore', () => ({
  useActiveAccount: () => ({ id: 'acct', address: 'ACCOUNT_A' }),
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({
    navigate: mockNavigate,
    goBack: jest.fn(),
    setParams: jest.fn(),
  }),
  useRoute: () => ({ params: {} }),
  useFocusEffect: (callback: () => void) => {
    const React = require('react');
    React.useEffect(() => callback(), [callback]);
  },
}));
jest.mock('react-native-reanimated', () => {
  const ReactLib = require('react');
  const { View, FlatList } = require('react-native');
  return {
    __esModule: true,
    default: {
      View,
      FlatList,
      createAnimatedComponent: (component: unknown) => component,
    },
    useAnimatedScrollHandler: () => jest.fn(),
    useSharedValue: (initial: unknown) =>
      ReactLib.useRef({ value: initial }).current,
    useAnimatedStyle: () => ({}),
    withRepeat: jest.fn(),
    withTiming: jest.fn(),
    cancelAnimation: jest.fn(),
    Easing: { out: jest.fn(), inOut: jest.fn() },
    ReduceMotion: {},
  };
});
jest.mock('react-native-gesture-handler/ReanimatedSwipeable', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }), {
  virtual: true,
});
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  initialWindowMetrics: null,
}));
jest.mock('@/components/common/NFTBackground', () => ({
  NFTBackground: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/components/common/UniversalHeader', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@/components/common/GlassButton', () => {
  const { Text } = require('react-native');
  return {
    GlassButton: ({
      label,
      onPress,
    }: {
      label: string;
      onPress: () => void;
    }) => <Text onPress={onPress}>{label}</Text>,
  };
});
jest.mock('@/hooks/useReducedMotion', () => ({ useReducedMotion: () => true }));

import ClaimableTokensScreen from '../ClaimableTokensScreen';
import {
  resetClaimableSession,
  useClaimableStore,
} from '@/store/claimableStore';

const INSUFFICIENT = 1;
const UNKNOWN = 2;

const approve = (...contractIds: number[]) => {
  mockApprovals = contractIds.map((contractId) => ({
    owner: OWNER,
    round: 1,
    amount: '1000',
    spender: 'ACCOUNT_A',
    timestamp: 1,
    contractId,
    transactionId: 'TX',
  }));
};

const open = async () => {
  const view = await render(<ClaimableTokensScreen />);
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  return view;
};

beforeEach(() => {
  resetClaimableSession();
  useClaimableStore.setState({ showHiddenApprovals: false });
  mockBalances = { [INSUFFICIENT]: '250' };
});

it('leaves out an insufficient row, counts it as hidden, and keeps an unknown one', async () => {
  approve(INSUFFICIENT, UNKNOWN);
  const view = await open();

  expect(view.getByText('Token 2')).toBeTruthy();
  expect(view.getByText('Unavailable')).toBeTruthy();
  expect(view.queryByText('Token 1')).toBeNull();
  expect(view.getByText('1 hidden')).toBeTruthy();
});

it('says that the only token is hidden, and shows it on request', async () => {
  approve(INSUFFICIENT);
  const view = await open();

  expect(view.getByText('Nothing to Claim Right Now')).toBeTruthy();
  expect(view.getByText('1 token is hidden.')).toBeTruthy();
  expect(view.queryByText('No Claimable Tokens')).toBeNull();

  await fireEvent.press(view.getByText('Show Hidden'));
  expect(useClaimableStore.getState().showHiddenApprovals).toBe(true);
  expect(view.getByText('Token 1')).toBeTruthy();
});

it('explains an insufficient token on a tap instead of opening the claim', async () => {
  approve(INSUFFICIENT);
  useClaimableStore.setState({ showHiddenApprovals: true });
  const view = await open();

  await fireEvent.press(view.getByText('Token 1'));
  const sheet = within(view.getByLabelText("Can't Be Claimed Yet"));
  expect(sheet.getByText('1,000 TKN')).toBeTruthy();
  expect(sheet.getByText('250 TKN')).toBeTruthy();
  expect(sheet.getByText(OWNER)).toBeTruthy();
  expect(mockNavigate).not.toHaveBeenCalled();
});
