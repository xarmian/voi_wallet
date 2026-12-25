/**
 * TASK-188 screen-level regressions for ClaimableTokensScreen.
 *
 * The store-timing tests cover when a fetch runs; they cover nothing about
 * presentation, and a degraded state is worthless if it never reaches the
 * screen. Two properties are asserted here:
 *
 *  1. a partial result (some owner balances unresolved) renders a degraded
 *     banner with a working retry, and a fully successful one does not; and
 *  2. items held for a non-active account are never rendered across a switch —
 *     showing account A's claimables under account B's name is worse than
 *     showing none.
 */

import React from 'react';
import { StyleSheet } from 'react-native';
import { render, fireEvent, act } from '@testing-library/react-native';

import ClaimableTokensScreen from '../ClaimableTokensScreen';
import { lightTheme } from '@/constants/themes';
import { FILL_INK_THEME } from '@/__tests__/fixtures/fillInkTheme';
import type { ClaimableItem } from '@/types/claimable';
import { NetworkId } from '@/types/network';
import { useNetworkStore } from '@/store/networkStore';

const ACCOUNT_A = 'ACCOUNT_A_ADDRESS';
const ACCOUNT_B = 'ACCOUNT_B_ADDRESS';

const mockFetchApprovals = jest.fn(async () => {});

// Mutable store view driven per test.
let mockItems: ClaimableItem[] = [];
let mockItemsAccountAddress: string | null = null;
let mockHasPartialFailure = false;
let mockLoading = false;
let mockActiveAddress: string | null = ACCOUNT_A;
let mockRouteParams: Record<string, unknown> = {};
let mockHiddenApprovals = new Set<string>();
const mockClaimableState = {
  fetchApprovals: mockFetchApprovals,
  hideApproval: jest.fn(),
  unhideApproval: jest.fn(),
  toggleShowHidden: jest.fn(),
  get hiddenApprovals() {
    return mockHiddenApprovals;
  },
};

const makeItem = (id: string): ClaimableItem => ({
  id,
  contractId: 1,
  tokenName: `Token ${id}`,
  tokenSymbol: 'TKN',
  tokenDecimals: 0,
  tokenVerified: false,
  owner: 'OWNER',
  amount: 10n,
  ownerBalance: 100n,
  isClaimable: true,
  approval: {
    owner: 'OWNER',
    round: 1,
    amount: '10',
    spender: 'SPENDER',
    timestamp: 1,
    contractId: 1,
    transactionId: 'TX',
  },
});

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

jest.mock('@/store/claimableStore', () => ({
  useClaimableStore: Object.assign(
    (selector: (state: unknown) => unknown) => selector(mockClaimableState),
    { getState: () => ({ claimableItems: [] }) }
  ),
  // Mirrors the real hook's account binding: items belong to exactly one
  // account, and a mismatch renders as an empty list.
  useClaimableItemsForAccount: (address: string | null | undefined) =>
    address && mockItemsAccountAddress === address ? mockItems : [],
  useClaimablePartialFailure: (address: string | null | undefined) =>
    mockHasPartialFailure && !!address && mockItemsAccountAddress === address,
  useShowHiddenApprovals: () => mockHiddenApprovals.size > 0,
  useClaimableLoading: () => mockLoading,
  useClaimableError: () => null,
}));

jest.mock('@/store/walletStore', () => ({
  useActiveAccount: () =>
    mockActiveAddress ? { id: 'acct', address: mockActiveAddress } : null,
}));

let mockTheme = lightTheme;
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: mockTheme }),
}));

jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({
    navigate: jest.fn(),
    goBack: jest.fn(),
    setParams: jest.fn(),
  }),
  useRoute: () => ({ params: mockRouteParams }),
  useFocusEffect: (callback: () => void) => {
    const React = require('react');
    React.useEffect(() => {
      callback();
    }, [callback]);
  },
}));

// Hand-rolled rather than `react-native-reanimated/mock`: that mock returns a
// NEW shared-value object on every render, which makes the screen's
// unmount-cleanup effect (dep: `pulseOpacity`) re-run on every render and clear
// the pending-refresh timer under test. Real `useSharedValue` is stable.
jest.mock('react-native-reanimated', () => {
  const ReactLib = require('react');
  const { View } = require('react-native');
  return {
    __esModule: true,
    default: { View, FlatList: require('react-native').FlatList },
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

jest.mock('react-native-gesture-handler/ReanimatedSwipeable', () => {
  const { View } = require('react-native');
  return {
    __esModule: true,
    default: ({
      children,
      renderRightActions,
    }: {
      children: React.ReactNode;
      renderRightActions: () => React.ReactNode;
    }) => (
      <View>
        {children}
        {renderRightActions()}
      </View>
    ),
  };
});

jest.mock(
  '@expo/vector-icons',
  () => ({
    Ionicons: 'Ionicons',
  }),
  { virtual: true }
);

jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
  initialWindowMetrics: null,
}));

jest.mock('@/components/common/NFTBackground', () => ({
  NFTBackground: ({ children }: { children: React.ReactNode }) => children,
}));

jest.mock('@/components/common/UniversalHeader', () => {
  const { View } = require('react-native');
  return {
    __esModule: true,
    default: ({ rightAction }: { rightAction?: React.ReactNode }) => (
      <View>{rightAction}</View>
    ),
  };
});

jest.mock('@/components/common/GlassButton', () => {
  const { Text } = require('react-native');
  return {
    GlassButton: ({ label }: { label: string }) => <Text>{label}</Text>,
  };
});

jest.mock('@/components/common/GlassCard', () => {
  const { View } = require('react-native');
  return {
    GlassCard: ({ children }: { children: React.ReactNode }) => (
      <View>{children}</View>
    ),
  };
});

jest.mock('@/components/claimable/ClaimableTokenItem', () => {
  const { Text } = require('react-native');
  return {
    __esModule: true,
    default: ({ item }: { item: { id: string } }) => (
      <Text>{`row-${item.id}`}</Text>
    ),
  };
});

jest.mock('@/hooks/useReducedMotion', () => ({
  useReducedMotion: () => true,
}));

beforeEach(() => {
  mockFetchApprovals.mockClear();
  mockItems = [makeItem('1_OWNER')];
  mockItemsAccountAddress = ACCOUNT_A;
  mockHasPartialFailure = false;
  mockLoading = false;
  mockActiveAddress = ACCOUNT_A;
  mockRouteParams = {};
  mockHiddenApprovals = new Set();
  mockTheme = lightTheme;
});

const settle = () => act(async () => {});

describe('ClaimableTokensScreen degraded state (TASK-188)', () => {
  it('renders the degraded banner with a retry when the last fetch was partial', async () => {
    mockHasPartialFailure = true;

    const { getByTestId } = await render(<ClaimableTokensScreen />);
    await settle();

    expect(getByTestId('claimable-degraded-banner')).toBeTruthy();
    expect(getByTestId('claimable-degraded-retry')).toBeTruthy();
  });

  it('retry issues a FORCED refetch — a TTL-suppressed retry button is a dead button', async () => {
    mockHasPartialFailure = true;

    const { getByTestId } = await render(<ClaimableTokensScreen />);
    await settle();

    mockFetchApprovals.mockClear();
    await act(async () => {
      await fireEvent.press(getByTestId('claimable-degraded-retry'));
    });

    expect(mockFetchApprovals).toHaveBeenCalledWith(ACCOUNT_A, { force: true });
  });

  it('does not render the degraded banner after a fully successful fetch', async () => {
    mockHasPartialFailure = false;

    const { queryByTestId } = await render(<ClaimableTokensScreen />);
    await settle();

    expect(queryByTestId('claimable-degraded-banner')).toBeNull();
  });

  it("does not show account A's degraded banner over account B's list", async () => {
    // The flag is cleared when a switch commits, but the render between the
    // active account changing and that commit must not attribute A's failure
    // to B.
    mockHasPartialFailure = true;
    mockItemsAccountAddress = ACCOUNT_A;
    mockActiveAddress = ACCOUNT_B;

    const { queryByTestId } = await render(<ClaimableTokensScreen />);
    await settle();

    expect(queryByTestId('claimable-degraded-banner')).toBeNull();
  });
});

describe('ClaimableTokensScreen account binding (TASK-188)', () => {
  it("renders the active account's items", async () => {
    const { queryByText } = await render(<ClaimableTokensScreen />);
    await settle();

    expect(queryByText('row-1_OWNER')).toBeTruthy();
  });

  it('renders nothing from a previous account across a switch', async () => {
    // Items still held for A while the active account is already B — the
    // window between the switch and the new fetch committing.
    mockItemsAccountAddress = ACCOUNT_A;
    mockActiveAddress = ACCOUNT_B;

    const { queryByText } = await render(<ClaimableTokensScreen />);
    await settle();

    expect(queryByText('row-1_OWNER')).toBeNull();
    expect(queryByText('No Claimable Tokens')).toBeTruthy();
  });

  it('pull-to-refresh forces a fetch', async () => {
    const { container } = await render(<ClaimableTokensScreen />);
    await settle();

    // RNTL 14 exposes host elements only, and the RefreshControl jest mock
    // renders a prop-less host, so take onRefresh from the scroll host's
    // refreshControl element.
    const [scrollHost] = container.queryAll(
      (node) =>
        typeof node.props.refreshControl?.props?.onRefresh === 'function'
    );
    mockFetchApprovals.mockClear();
    await act(async () => {
      scrollHost.props.refreshControl.props.onRefresh();
    });

    expect(mockFetchApprovals).toHaveBeenCalledWith(ACCOUNT_A, { force: true });
  });

  it('the focus fetch is NOT forced, so the TTL can suppress it', async () => {
    await render(<ClaimableTokensScreen />);
    await settle();

    expect(mockFetchApprovals).toHaveBeenCalledWith(ACCOUNT_A);
  });
});

describe('ClaimableTokensScreen post-claim refresh (TASK-188)', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  const advance = async (ms: number) => {
    await act(async () => {
      jest.advanceTimersByTime(ms);
      for (let i = 0; i < 10; i += 1) {
        await Promise.resolve();
      }
    });
  };

  it('forces a refresh for the claiming account after the delay', async () => {
    mockRouteParams = { pendingRefresh: true, claimedItemIds: [] };

    await render(<ClaimableTokensScreen />);
    mockFetchApprovals.mockClear();
    await advance(8000);

    expect(mockFetchApprovals).toHaveBeenCalledWith(ACCOUNT_A, { force: true });
  });

  it('abandons the delayed refresh when the account changed while it was pending', async () => {
    mockRouteParams = { pendingRefresh: true, claimedItemIds: [] };

    const { rerender } = await render(<ClaimableTokensScreen />);
    mockFetchApprovals.mockClear();

    // User switches accounts inside the 8s window. A forced fetch takes
    // ownership of the store, so refreshing the account the claim was made
    // from would wipe the now-active account's list.
    mockActiveAddress = ACCOUNT_B;
    mockRouteParams = {};
    await rerender(<ClaimableTokensScreen />);

    await advance(8000);

    expect(mockFetchApprovals).not.toHaveBeenCalledWith(ACCOUNT_A, {
      force: true,
    });
  });
});

describe('ClaimableTokensScreen on a network without claims', () => {
  afterEach(() => {
    useNetworkStore.setState({ currentNetwork: NetworkId.VOI_MAINNET });
  });

  it('shows only a notice and fetches nothing', async () => {
    useNetworkStore.setState({ currentNetwork: NetworkId.ALGORAND_MAINNET });
    const view = await render(<ClaimableTokensScreen />);
    await settle();
    expect(
      view.getByText("Claimable Tokens isn't available on Algorand")
    ).toBeTruthy();
    expect(view.queryByText('row-1_OWNER')).toBeNull();
    expect(mockFetchApprovals).not.toHaveBeenCalled();
  });
});

describe('ClaimableTokensScreen swipe action ink', () => {
  const { error, onError, primary, buttonText } = FILL_INK_THEME.colors;

  it.each([
    ['Hide', [], error, onError],
    ['Unhide', ['1_OWNER'], primary, buttonText],
  ])(
    'draws the %s icon and label in the ink for its fill',
    async (action, hidden, fill, ink) => {
      mockTheme = FILL_INK_THEME;
      mockHiddenApprovals = new Set(hidden);
      const { getByText } = await render(<ClaimableTokensScreen />);
      await settle();
      const label = getByText(action);
      const button = label.parent!;
      const [icon] = button.queryAll((node) => node.type === 'Ionicons');

      expect(StyleSheet.flatten(button.props.style).backgroundColor).toBe(fill);
      expect(icon.props.color).toBe(ink);
      expect(StyleSheet.flatten(label.props.style).color).toBe(ink);
    }
  );
});

it('keeps loading, retry and empty copy, with the empty message on glass', async () => {
  mockItems = [];
  mockLoading = true;
  const view = await render(<ClaimableTokensScreen />);
  expect(view.getByText('Loading claimable tokens...')).toBeTruthy();
  mockLoading = false;
  mockHasPartialFailure = true;
  await view.rerender(<ClaimableTokensScreen />);
  expect(
    view.getByText("Some claim statuses couldn't be checked.")
  ).toBeTruthy();
  mockFetchApprovals.mockClear();
  await fireEvent.press(
    view.getByRole('button', { name: 'Retry loading claim statuses' })
  );
  expect(mockFetchApprovals).toHaveBeenCalledWith(ACCOUNT_A, { force: true });
  mockHasPartialFailure = false;
  await view.rerender(<ClaimableTokensScreen />);
  expect(view.getByText('No Claimable Tokens')).toBeTruthy();
  expect(
    view.getByText(
      'When someone approves tokens for you to claim, they will appear here.'
    )
  ).toBeTruthy();
  expect(
    view.container.queryAll(
      (node) =>
        StyleSheet.flatten(node.props.style)?.backgroundColor ===
        lightTheme.glassLevels[2].fill
    )
  ).toHaveLength(1);
});
