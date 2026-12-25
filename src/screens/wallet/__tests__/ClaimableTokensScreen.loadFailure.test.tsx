/**
 * What the claimable tokens screen says when a load fails. Runs on the real
 * store, so when the failure is recorded and forgotten is covered too.
 */

import React from 'react';
import { act, fireEvent, render } from '@testing-library/react-native';

const mockGetApprovals = jest.fn();
let mockActiveAddress = 'ACCOUNT_A';

jest.mock('@/services/mimir', () => ({
  MimirApiService: {
    forNetwork: () => ({
      getArc200ApprovalsForSpender: (...args: unknown[]) =>
        mockGetApprovals(...args),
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
          pairs.map(({ owner, contractId }) => [`${contractId}_${owner}`, '99'])
        ),
        failed: new Set<string>(),
      }),
    }),
  },
}));
jest.mock('@/services/envoi', () => ({
  EnvoiService: { forNetwork: () => ({ getNames: async () => new Map() }) },
}));
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('@/store/walletStore', () => ({
  useActiveAccount: () => ({
    id: mockActiveAddress,
    address: mockActiveAddress,
  }),
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({
    navigate: jest.fn(),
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
    default: { View, FlatList },
    useAnimatedScrollHandler: () => jest.fn(),
    View,
    useSharedValue: (initial: unknown) =>
      ReactLib.useRef({ value: initial }).current,
    useAnimatedStyle: () => ({}),
    withRepeat: jest.fn(),
    withTiming: jest.fn(),
    cancelAnimation: jest.fn(),
  };
});
jest.mock('react-native-gesture-handler/ReanimatedSwipeable', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }), {
  virtual: true,
});
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
  initialWindowMetrics: null,
}));
jest.mock('@/components/common/NFTBackground', () => ({
  NFTBackground: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/components/common/UniversalHeader', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@/components/common/GlassButton', () => ({
  GlassButton: () => null,
}));
jest.mock('@/components/common/GlassCard', () => ({
  GlassCard: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/components/claimable/ClaimableTokenItem', () => {
  const { Text } = require('react-native');
  return {
    __esModule: true,
    default: ({ item }: { item: { id: string } }) => (
      <Text>{`row-${item.id}`}</Text>
    ),
  };
});
jest.mock('@/hooks/useReducedMotion', () => ({ useReducedMotion: () => true }));

import ClaimableTokensScreen from '../ClaimableTokensScreen';
import {
  resetClaimableSession,
  useClaimableStore,
} from '@/store/claimableStore';

const LOAD_ERROR = "Couldn't load claimable tokens.";
const REFRESH_ERROR = "Couldn't refresh claimable tokens.";
const NONE = 'No Claimable Tokens';

const approvals = (...contractIds: number[]) => ({
  approvals: contractIds.map((contractId) => ({
    owner: 'OWNER',
    round: 1,
    amount: '10',
    spender: 'SPENDER',
    timestamp: 1,
    contractId,
    transactionId: 'TX',
  })),
});

const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

const pending = () => {
  let resolve!: (value: unknown) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

beforeEach(() => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  resetClaimableSession();
  mockGetApprovals.mockReset();
  mockActiveAddress = 'ACCOUNT_A';
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('a failed load of claimable tokens', () => {
  it('says so instead of "none", and Retry loads them', async () => {
    mockGetApprovals.mockRejectedValueOnce(new Error('HTTP mimir broke'));
    const view = await render(<ClaimableTokensScreen />);
    await settle();

    expect(view.getByText(LOAD_ERROR)).toBeTruthy();
    expect(view.queryByText(NONE)).toBeNull();
    expect(view.queryByText(/mimir broke/)).toBeNull();

    mockGetApprovals.mockResolvedValueOnce(approvals(1));
    await fireEvent.press(view.getByRole('button', { name: 'Retry' }));
    await settle();

    expect(view.getByText('row-1_OWNER')).toBeTruthy();
    expect(view.queryByText(LOAD_ERROR)).toBeNull();
  });

  it('stays on screen while the retry runs', async () => {
    mockGetApprovals.mockRejectedValueOnce(new Error('broke'));
    const view = await render(<ClaimableTokensScreen />);
    await settle();

    const retry = pending();
    mockGetApprovals.mockReturnValueOnce(retry.promise);
    // Not fireEvent: it waits for the handler, which waits for the load.
    const [list] = view.container.queryAll(
      (node) => !!node.props.refreshControl
    );
    await act(async () => {
      void list.props.refreshControl.props.onRefresh();
    });
    expect(useClaimableStore.getState().isLoading).toBe(true);

    expect(view.getByText(LOAD_ERROR)).toBeTruthy();
    expect(view.queryByText(NONE)).toBeNull();

    await act(async () => retry.resolve(approvals()));
    await settle();
    expect(view.getByText(NONE)).toBeTruthy();
    expect(view.queryByText(LOAD_ERROR)).toBeNull();
  });

  it('keeps the tokens already shown and says the refresh failed', async () => {
    mockGetApprovals.mockResolvedValueOnce(approvals(1));
    const view = await render(<ClaimableTokensScreen />);
    await settle();

    mockGetApprovals.mockRejectedValueOnce(new Error('broke'));
    await act(async () => {
      await useClaimableStore
        .getState()
        .fetchApprovals('ACCOUNT_A', { force: true });
    });

    expect(view.getByText('row-1_OWNER')).toBeTruthy();
    expect(view.getByText(REFRESH_ERROR)).toBeTruthy();
    expect(view.queryByText(LOAD_ERROR)).toBeNull();

    mockGetApprovals.mockResolvedValueOnce(approvals(1, 2));
    await fireEvent.press(view.getByTestId('claimable-degraded-retry'));
    await settle();
    expect(view.getByText('row-2_OWNER')).toBeTruthy();
    expect(view.queryByText(REFRESH_ERROR)).toBeNull();
  });

  it('is not shown for another account', async () => {
    const loadA = pending();
    const loadB = pending();
    mockGetApprovals
      .mockReturnValueOnce(loadA.promise)
      .mockReturnValueOnce(loadB.promise);
    const view = await render(<ClaimableTokensScreen />);
    await settle();

    mockActiveAddress = 'ACCOUNT_B';
    await view.rerender(<ClaimableTokensScreen />);
    await settle();
    await act(async () => loadA.reject(new Error('broke')));
    await settle();
    expect(view.queryByText(LOAD_ERROR)).toBeNull();

    await act(async () => loadB.resolve(approvals()));
    await settle();
    expect(view.getByText(NONE)).toBeTruthy();
  });

  it('is not shown for the next account before its own load starts', async () => {
    mockGetApprovals.mockRejectedValueOnce(new Error('broke'));
    const view = await render(<ClaimableTokensScreen />);
    await settle();

    // The store still holds the first account's failure here.
    jest
      .spyOn(useClaimableStore.getState(), 'fetchApprovals')
      .mockResolvedValue(undefined);
    mockActiveAddress = 'ACCOUNT_B';
    await view.rerender(<ClaimableTokensScreen />);
    expect(view.queryByText(LOAD_ERROR)).toBeNull();
  });
});
