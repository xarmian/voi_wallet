/**
 * Home shows one network: the active one. A network switch reloads the
 * account's balance and history on the new network, the asset list comes from
 * that network's balance (no combined view, no per-network breakdown, no
 * network filter), the header pill names the active network and opens the
 * switcher over the available networks, the claims banner shows only on a
 * network with claims (and comes back after a switch away and back), and the
 * node notice names the active network. The value card shows the active
 * account's address with a copy button, whatever the balance's state. Above
 * the default text size the Send / Receive / History row wraps, so no label is
 * shrunk into a column, and the value is fitted to one line. An account whose
 * balance has not loaded shows a loading state, never a zero.
 *
 * The wallet, network and claimable stores are real; the services and the
 * child components are stubs.
 */

import React from 'react';
import { AccessibilityInfo, Alert, StyleSheet } from 'react-native';
import { act, fireEvent, render, within } from '@testing-library/react-native';

const VOI = 'voi-mainnet';
const ALGO = 'algorand-mainnet';

let mockHealth: {
  isConnected: boolean;
  lastSync: number;
  algodHeight: number;
  indexerHealth: boolean;
};

const mockGetAccountBalance = jest.fn();
jest.mock('@/services/network', () => ({
  NetworkService: {
    getInstance: (id?: string) => ({
      getAccountBalance: (address: string) =>
        id
          ? mockGetAccountBalance(address, id)
          : mockGetAccountBalance(address),
      checkNetworkHealth: async () => mockHealth,
      getCurrentNetworkId: () => 'voi-mainnet',
    }),
  },
}));
jest.mock('@/services/network/offline', () => ({
  shouldSkipForOffline: () => false,
}));
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: {
    getAccount: jest.fn(),
    getCurrentWallet: jest.fn(async () => null),
  },
}));
jest.mock('@/services/wallet/rekeyManager', () => ({
  __esModule: true,
  default: {},
}));
jest.mock('@/services/envoi', () => ({
  __esModule: true,
  getEnvoi: () => null,
  EnvoiService: { forNetwork: () => null },
}));
// Claims come from Mimir on the network with claims; the claimable store is
// real.
type MockApproval = { contractId: number; owner: string; amount: string };
let mockApprovals: MockApproval[] = [];
const mockGetApprovals = jest.fn(async (_spender: string) => ({
  approvals: mockApprovals.map((approval) => ({
    ...approval,
    round: 1,
    spender: 'A'.repeat(58),
    timestamp: 1,
    transactionId: 'TX',
  })),
  'current-round': 1,
}));
jest.mock('@/services/mimir', () => ({
  MimirApiService: {
    forNetwork: () => ({
      getArc200ApprovalsForSpender: (spender: string) =>
        mockGetApprovals(spender),
      getArc200TokensMetadata: async (ids: number[]) => ({
        tokens: ids.map((contractId) => ({ contractId, decimals: 0 })),
      }),
      batchGetArc200Balances: async (pairs: MockApproval[]) => ({
        balances: new Map(
          pairs.map(({ contractId, owner }) => [
            `${contractId}_${owner}`,
            '100',
          ])
        ),
        failed: [],
      }),
    }),
  },
}));
jest.mock('@/services/notifications', () => ({
  notificationService: {},
  DEFAULT_NOTIFICATION_PREFERENCES: {},
}));
jest.mock('@/services/realtime', () => ({ realtimeService: {} }));
jest.mock('@/utils/storage', () => ({
  AppStorage: {
    getSelectedNetwork: jest.fn(async () => null),
    saveSelectedNetwork: jest.fn(async () => {}),
  },
}));
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async () => null),
    setItem: jest.fn(async () => {}),
    removeItem: jest.fn(async () => {}),
    multiGet: jest.fn(async () => []),
    multiSet: jest.fn(async () => {}),
    multiRemove: jest.fn(async () => {}),
  },
}));
const mockUpdateState = {
  isUpdateAvailable: false,
  isDownloading: false,
  isInstalling: false,
  downloadAndInstall: jest.fn(),
  dismissUpdate: jest.fn(),
  setUpdateAvailable: jest.fn(),
  checkForUpdate: jest.fn(),
};
jest.mock('@/store/updateStore', () => ({
  useUpdateStore: (selector: (state: unknown) => unknown) =>
    selector(mockUpdateState),
}));
jest.mock('expo-updates', () => ({
  useUpdates: () => ({ isUpdatePending: false, downloadedUpdate: null }),
}));
jest.mock('@/store/remoteSignerStore', () => ({
  useAppMode: () => 'wallet',
  useRemoteSignerStore: (selector: (state: unknown) => unknown) =>
    selector({ isInitialized: true, initialize: jest.fn() }),
}));
jest.mock('@/store/useHomeBackupReminder', () => ({
  useHomeBackupReminder: () => false,
}));
jest.mock('@/hooks/useNotificationsOffer', () => ({
  useNotificationsOffer: () => ({ visible: false, dismiss: jest.fn() }),
}));
jest.mock('@/hooks/useConnectivity', () => ({
  useConnectivity: () => ({ isOffline: false }),
}));
jest.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ updateActivity: jest.fn() }),
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
let mockFontScale = 1;
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true,
  default: () => ({
    width: 390,
    height: 844,
    scale: 3,
    fontScale: mockFontScale,
  }),
}));
const mockNavigate = jest.fn();
// One object, as the real hook keeps returning on every render.
const mockNavigation = { navigate: mockNavigate, dispatch: jest.fn() };
jest.mock('@react-navigation/native', () => ({
  useIsFocused: () => true,
  useFocusEffect: (effect: () => unknown) =>
    require('react').useEffect(effect, [effect]),
  useNavigation: () => mockNavigation,
  CommonActions: { navigate: jest.fn() },
  NavigationContext: require('react').createContext(undefined),
}));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  initialWindowMetrics: null,
}));
jest.mock('react-native-reanimated', () => {
  const { View, ScrollView, FlatList } = require('react-native');
  const same = (value: unknown) => value;
  return {
    __esModule: true,
    default: { View, ScrollView, FlatList },
    useAnimatedScrollHandler: () => jest.fn(),
    useSharedValue: (value: unknown) => ({ value }),
    useAnimatedStyle: () => ({}),
    withDelay: (_delay: number, value: unknown) => value,
    withSpring: same,
    withTiming: same,
    Easing: { out: same, ease: 0 },
  };
});
jest.mock('@/utils/animations', () => ({ springConfigs: { smooth: {} } }));
jest.mock('@/components/common/Ionicons', () => ({ Ionicons: () => null }));

// Stand-ins that render what the assertions read.
jest.mock('@/components/common/UniversalHeader', () => {
  const { Text: RNText } = require('react-native');
  return {
    __esModule: true,
    default: ({
      title,
      subtitle,
      rightAction,
    }: {
      title: string;
      subtitle?: string;
      rightAction?: React.ReactNode;
    }) => (
      <>
        <RNText>{title}</RNText>
        {subtitle ? <RNText>{subtitle}</RNText> : null}
        {rightAction}
      </>
    ),
  };
});
// A sheet that renders its content in place once presented.
jest.mock('@gorhom/bottom-sheet', () => {
  const ReactActual = require('react');
  const BottomSheetModal = ReactActual.forwardRef(
    (
      {
        children,
        onChange,
      }: { children?: React.ReactNode; onChange?: (index: number) => void },
      ref: unknown
    ) => {
      const [shown, setShown] = ReactActual.useState(false);
      ReactActual.useImperativeHandle(ref, () => ({
        present: () => {
          setShown(true);
          onChange?.(0);
        },
        dismiss: () => setShown(false),
      }));
      return shown ? <>{children}</> : null;
    }
  );
  return {
    BottomSheetModal,
    BottomSheetView: ({ children }: { children?: React.ReactNode }) => (
      <>{children}</>
    ),
    BottomSheetBackdrop: () => null,
    useBottomSheet: () => ({ close: () => {} }),
  };
});
// Memoized as the real row is (see AssetItem.test.tsx), so what is counted is
// whether Home gives a row new props.
const mockRowRenders: string[] = [];
jest.mock('@/components/assets/AssetItem', () => {
  const { memo } = require('react');
  const { Text: RNText } = require('react-native');
  const Row = ({
    asset,
    onPress,
  }: {
    asset: { name?: string; amount: number | bigint };
    onPress: (asset: unknown) => void;
  }) => {
    mockRowRenders.push(asset.name ?? '');
    return (
      <>
        <RNText onPress={() => onPress(asset)}>{`asset:${asset.name}`}</RNText>
        <RNText>{`amount:${asset.amount}`}</RNText>
      </>
    );
  };
  return { __esModule: true, default: memo(Row) };
});
jest.mock('@/components/common/ErrorStateView', () => {
  const { Text: RNText } = require('react-native');
  return {
    ErrorStateView: ({
      fallbackMessage,
      testID,
    }: {
      fallbackMessage: string;
      testID?: string;
    }) => <RNText testID={testID}>{fallbackMessage}</RNText>,
  };
});
const passthrough = (name: string) => ({
  [name]: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
});
jest.mock('@/components/common/GlassCard', () => passthrough('GlassCard'));
jest.mock('@/components/common/NFTBackground', () =>
  passthrough('NFTBackground')
);
jest.mock('@/components/common/GlassButton', () => {
  const { Pressable } = require('react-native');
  return {
    GlassButton: ({
      label,
      style,
      variant,
      onPress,
    }: {
      label: string;
      style: unknown;
      variant: string;
      onPress: () => void;
    }) => (
      <Pressable
        testID={`button-${label}`}
        accessibilityRole="button"
        accessibilityLabel={label}
        style={style}
        variant={variant}
        onPress={onPress}
      />
    ),
  };
});
jest.mock('@/components/wallet/HomeEmptyState', () => {
  const { Text: RNText } = require('react-native');
  return { __esModule: true, default: () => <RNText>no-account</RNText> };
});
jest.mock('@/components/wallet/WalletLoadFailedBanner', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@/components/account/AccountListModal', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@/components/account/AddAccountModal', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@/components/account/AccountAvatar', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@/components/assets/AssetOptInModal', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@/components/assets/AssetFilterModal', () => {
  const { Text: RNText } = require('react-native');
  return {
    __esModule: true,
    default: ({ onReset }: { onReset: () => void }) => (
      <RNText onPress={onReset}>reset-filter</RNText>
    ),
  };
});
jest.mock('@/components/claimable/ClaimableBanner', () => {
  const { Text: RNText } = require('react-native');
  return {
    __esModule: true,
    default: () => <RNText>claims-banner</RNText>,
  };
});
jest.mock('@/components/update/UpdateBanner', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@/components/account/RemovedAccountNoticeHost', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@/components/account/FoundAccountsNoticeHost', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@/components/onboarding/OnboardingOptionsModal', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@/components/remoteSigner/SignerModeBanner', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@/components/wallet/BackupWarningBanner', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@/components/wallet/RestoreResultNotice', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@/components/notifications/NotificationsOfferBanner', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@/components/wallet/ControlledByNotice', () => ({
  __esModule: true,
  default: () => null,
}));

import type {
  CrossNetworkTotal,
  useCrossNetworkTotal,
} from '@/hooks/useCrossNetworkTotal';

let mockCrossTotal: CrossNetworkTotal;
const mockUseCrossNetworkTotal = jest.fn(
  (..._args: Parameters<typeof useCrossNetworkTotal>) => mockCrossTotal
);
const mockRefreshCrossNetworkTotal = jest.fn(async (_address: string) => {});
jest.mock('@/hooks/useCrossNetworkTotal', () => ({
  useCrossNetworkTotal: (...args: Parameters<typeof useCrossNetworkTotal>) =>
    mockUseCrossNetworkTotal(...args),
  refreshCrossNetworkTotal: (address: string) =>
    mockRefreshCrossNetworkTotal(address),
}));

import { NetworkId } from '@/types/network';
import { useCrossNetworkTotalStore } from '@/store/crossNetworkTotalStore';
import { formatCurrency } from '@/utils/formatting';
import {
  clearWalletUICache,
  invalidateBalanceRequests,
  useWalletStore,
} from '@/store/walletStore';
import { useNetworkStore } from '@/store/networkStore';
import { getNetworkConfig } from '@/services/network/config';
import { resetClaimableSession } from '@/store/claimableStore';
import { MultiAccountWalletService } from '@/services/wallet';
import HomeScreen from '../HomeScreen';

// The store's own loader, for the tests that let a load run.
const loadAccountBalance = useWalletStore.getState().loadAccountBalance;
const mockLoadAccountBalance = jest.fn(async () => {});
const mockPreloadAllTransactions = jest.fn(async () => {});
const account = {
  id: 'acc-1',
  address: 'A'.repeat(58),
  type: 'standard',
  label: 'Main',
};

const flush = () => act(async () => {});

// The first render loads Home's whole module graph, which can outlast the
// default 5 s while the full suite runs in parallel.
jest.setTimeout(30_000);

beforeEach(() => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  mockHealth = {
    isConnected: true,
    lastSync: 0,
    algodHeight: 1,
    indexerHealth: true,
  };
  mockFontScale = 1;
  mockApprovals = [];
  mockGetApprovals.mockClear();
  resetClaimableSession();
  mockUseCrossNetworkTotal.mockImplementation(() => mockCrossTotal);
  mockCrossTotal = { total: null, pending: false, unavailable: [] };
  useCrossNetworkTotalStore.setState({ enabled: false });
  clearWalletUICache();
  useNetworkStore.setState({ currentNetwork: VOI as NetworkId });
  useWalletStore.setState({
    wallet: {
      accounts: [account],
      activeAccountId: account.id,
    } as never,
    isInitialized: true,
    accountStates: {
      [account.id]: {
        isLoading: false,
        lastError: null,
        balanceError: null,
        transactionLists: {},
        isBalanceLoading: false,
        isBackgroundRefreshing: false,
        balanceLastUpdated: 1,
        envoiName: null,
        isEnvoiLoading: false,
        balanceNetworkId: VOI as NetworkId,
        balance: {
          address: account.address,
          amount: 5_000_000n,
          nativePrice: 0.5,
          minBalance: 100_000n,
          assets: [
            {
              assetId: 7,
              amount: 10n,
              decimals: 0,
              name: 'Token Seven',
              assetType: 'asa',
            },
          ],
        },
      },
    } as never,
    loadAccountBalance: mockLoadAccountBalance,
    preloadAllTransactions: mockPreloadAllTransactions,
    loadEnvoiName: jest.fn(async () => {}),
  });
});
afterEach(() => jest.restoreAllMocks());

it('reloads the balance and history when the network changes', async () => {
  await render(<HomeScreen />);
  await flush();
  expect(mockLoadAccountBalance).toHaveBeenCalledWith('acc-1');
  mockLoadAccountBalance.mockClear();
  mockPreloadAllTransactions.mockClear();

  await act(async () => {
    useNetworkStore.setState({ currentNetwork: ALGO as NetworkId });
  });
  await flush();

  expect(mockLoadAccountBalance).toHaveBeenCalledWith('acc-1');
  expect(mockPreloadAllTransactions).toHaveBeenCalledWith('acc-1');
});

it('lists the active network’s assets, with no combined view', async () => {
  const view = await render(<HomeScreen />);
  await flush();

  expect(view.queryByTestId('pera-attribution')).toBeNull();
  expect(view.getByText('asset:VOI')).toBeTruthy();
  expect(view.getByText('asset:Token Seven')).toBeTruthy();
  expect(view.queryByText('All Networks')).toBeNull();
  const pill = view.getByLabelText('Switch network, current Voi Network');
  // The pill names the network by its short name.
  expect(within(pill).getByText('Voi')).toBeTruthy();
  // No per-network breakdown and no network filter: the pill's "Voi" is the
  // only one.
  expect(view.getAllByText('Voi')).toHaveLength(1);
  expect(view.queryByText('Algorand')).toBeNull();
  expect(view.queryByLabelText(/^Filter assets by/)).toBeNull();
});

it('names the active network when its node cannot be reached', async () => {
  mockHealth = { ...mockHealth, isConnected: false };
  useNetworkStore.setState({ currentNetwork: ALGO as NetworkId });
  const view = await render(<HomeScreen />);
  await flush();

  const notice = view.getByTestId('home-network-notice');
  expect(notice).toHaveTextContent("Can't reach Algorand right now.");
  expect(view.queryByText(/the Voi network/)).toBeNull();
});

describe('what a screen reader is told', () => {
  const spoken = () =>
    jest
      .mocked(AccessibilityInfo.announceForAccessibilityWithOptions)
      .mock.calls.map(([text]) => text);
  type View = Awaited<ReturnType<typeof render>>;
  const regions = (view: View) =>
    view.container.queryAll(
      (node) => node.props.accessibilityLiveRegion === 'polite'
    );
  const regionOf = (view: View, testID: string) =>
    regions(view).filter(
      (region) => within(region).queryByTestId(testID) !== null
    );
  const setBalance = (patch: Record<string, unknown>) =>
    useWalletStore.setState(
      (state) =>
        ({
          accountStates: {
            [account.id]: { ...state.accountStates[account.id], ...patch },
          },
        }) as never
    );

  it('says the network notice when the node stops answering', async () => {
    const healthy = await render(<HomeScreen />);
    await flush();
    expect(spoken()).toEqual([]);
    const before = regions(healthy);
    mockHealth = { ...mockHealth, isConnected: false };
    await act(async () => {
      useNetworkStore.setState({ currentNetwork: ALGO as NetworkId });
    });
    await flush();
    expect(spoken()).toEqual(["Can't reach Algorand right now."]);
    const [region] = regionOf(healthy, 'home-network-notice');
    expect(before).toContain(region);
  });

  it('says a balance that failed to load, with its next step', async () => {
    const view = await render(<HomeScreen />);
    await flush();
    const before = regions(view);
    await act(async () =>
      setBalance({ balance: undefined, balanceError: 'xyzzy' })
    );
    expect(spoken()).toEqual(["Couldn't load your balance. Please try again."]);
    const [region] = regionOf(view, 'home-balance-error');
    expect(before).toContain(region);
  });

  it('says a balance refresh that failed', async () => {
    const view = await render(<HomeScreen />);
    await flush();
    const before = regions(view);
    await act(async () => setBalance({ balanceError: 'xyzzy' }));
    expect(spoken()).toEqual(["Couldn't refresh your balance."]);
    const [region] = regionOf(view, 'home-balance-stale');
    expect(before).toContain(region);
  });
});

it('the header pill names the active network and opens the switcher over the available networks', async () => {
  const view = await render(<HomeScreen />);
  await flush();

  const pill = view.getByLabelText('Switch network, current Voi Network');
  expect(view.getByLabelText('Network: Voi Network')).toBeTruthy();
  expect(view.queryByRole('button', { name: 'Algorand' })).toBeNull();

  await act(async () => {
    fireEvent.press(pill);
  });

  const listed = useNetworkStore
    .getState()
    .availableNetworks.map((id) => getNetworkConfig(id).name);
  expect(listed.length).toBeGreaterThan(1);
  for (const name of listed) {
    expect(view.getByRole('button', { name })).toBeTruthy();
  }
  expect(
    view.getByRole('button', { name: 'Voi Network' }).props.accessibilityState
  ).toEqual(expect.objectContaining({ selected: true }));
});

const OWNER = 'O'.repeat(58);
const approvalOf = (contractId: number): MockApproval => ({
  contractId,
  owner: OWNER,
  amount: '100',
});

it('shows the claims banner only on a network with claims', async () => {
  mockApprovals = [approvalOf(11), approvalOf(12)];
  const onVoi = await render(<HomeScreen />);
  await flush();
  expect(onVoi.getByText('claims-banner')).toBeTruthy();
  await onVoi.unmount();

  useNetworkStore.setState({ currentNetwork: ALGO as NetworkId });
  const onAlgorand = await render(<HomeScreen />);
  await flush();
  expect(onAlgorand.queryByText('claims-banner')).toBeNull();
});

// A switch resets the claimables session; Home fetches them again once the
// switch has finished, so the banner comes back on Voi -> Algorand -> Voi.
it('brings the claims banner back after a switch away and back', async () => {
  mockApprovals = [approvalOf(11)];
  const view = await render(<HomeScreen />);
  await flush();
  expect(view.getByText('claims-banner')).toBeTruthy();
  expect(mockGetApprovals).toHaveBeenCalledWith(account.address);

  await act(async () => {
    await useNetworkStore.getState().switchNetwork(ALGO as NetworkId);
  });
  await flush();
  expect(view.queryByText('claims-banner')).toBeNull();

  mockGetApprovals.mockClear();
  await act(async () => {
    await useNetworkStore.getState().switchNetwork(VOI as NetworkId);
  });
  await flush();
  expect(mockGetApprovals).toHaveBeenCalledWith(account.address);
  expect(view.getByText('claims-banner')).toBeTruthy();
});

it('asks for claims only on a network with claims', async () => {
  const pullToRefresh = async (view: Awaited<ReturnType<typeof render>>) => {
    const [scrollHost] = view.container.queryAll(
      (node) =>
        typeof node.props.refreshControl?.props?.onRefresh === 'function'
    );
    await act(async () => {
      await scrollHost.props.refreshControl.props.onRefresh();
    });
  };
  useNetworkStore.setState({ currentNetwork: ALGO as NetworkId });
  const onAlgorand = await render(<HomeScreen />);
  await flush();
  await pullToRefresh(onAlgorand);
  expect(mockGetApprovals).not.toHaveBeenCalled();
  await onAlgorand.unmount();

  useNetworkStore.setState({ currentNetwork: VOI as NetworkId });
  const onVoi = await render(<HomeScreen />);
  await flush();
  mockGetApprovals.mockClear();
  await pullToRefresh(onVoi);
  expect(mockGetApprovals).toHaveBeenCalledWith(account.address);
});

describe('the total across networks', () => {
  it('tracks the first Algorand price from the wallet while waiting for empty Voi', async () => {
    const realHook = jest.requireActual<
      typeof import('@/hooks/useCrossNetworkTotal')
    >('@/hooks/useCrossNetworkTotal');
    mockUseCrossNetworkTotal.mockImplementation(realHook.useCrossNetworkTotal);
    useCrossNetworkTotalStore.setState({ enabled: true });
    useNetworkStore.setState({ currentNetwork: ALGO as NetworkId });
    const state = useWalletStore.getState().accountStates[account.id];
    const balance = { ...state.balance!, assets: [], nativePrice: undefined };
    const current = { ...state, balanceNetworkId: ALGO as NetworkId, balance };
    useWalletStore.setState({ accountStates: { [account.id]: current } });
    let finishVoi!: () => void;
    const voi = new Promise((resolve) => {
      finishVoi = () => resolve({ ...balance, amount: 0n });
    });
    mockGetAccountBalance.mockImplementation((_address, id) =>
      id === VOI ? voi : Promise.resolve(balance)
    );

    const view = await render(<HomeScreen />);
    await flush();
    expect(view.getByText('Loading balance...')).toBeTruthy();
    expect(view.queryByText(formatCurrency(0))).toBeNull();
    expect(view.queryByText(/All networks/)).toBeNull();

    await act(async () => {
      useWalletStore.setState({
        accountStates: {
          [account.id]: { ...current, balance: { ...balance, nativePrice: 2 } },
        },
      });
    });
    expect(view.getByText(formatCurrency(10))).toBeTruthy();
    expect(view.queryByText('Loading balance...')).toBeNull();
    expect(
      view.getByTestId('home-cross-network-total-loading')
    ).toHaveTextContent('All networks · Loading…');
    expect(view.queryByTestId('home-cross-network-total')).toBeNull();

    await act(async () => finishVoi());
    expect(view.getByTestId('home-cross-network-total')).toHaveTextContent(
      `All networks ≈ ${formatCurrency(10)}`
    );
    expect(view.queryByTestId('home-cross-network-total-loading')).toBeNull();
  });

  it('is not shown while its setting is off', async () => {
    mockCrossTotal = { total: 12.5, pending: false, unavailable: [] };
    const view = await render(<HomeScreen />);
    await flush();
    expect(view.queryByTestId('home-cross-network-total')).toBeNull();
    expect(view.queryByText(/All networks/)).toBeNull();
  });

  it('shows "All networks ≈" for the active account when on', async () => {
    useCrossNetworkTotalStore.setState({ enabled: true });
    mockCrossTotal = { total: 12.5, pending: false, unavailable: [] };
    const view = await render(<HomeScreen />);
    await flush();
    expect(view.getByTestId('home-cross-network-total')).toHaveTextContent(
      `All networks ≈ ${formatCurrency(12.5)}`
    );
    expect(mockUseCrossNetworkTotal).toHaveBeenLastCalledWith(account.address, {
      networkId: VOI,
      balance: useWalletStore.getState().accountStates[account.id].balance,
    });
  });

  it('passes the network the balance was read on, not the selected one', async () => {
    useCrossNetworkTotalStore.setState({ enabled: true });
    mockCrossTotal = { total: 12.5, pending: false, unavailable: [] };
    // Mid-switch: Algorand is selected while the account still holds the
    // balance read on Voi.
    useNetworkStore.setState({ currentNetwork: ALGO as NetworkId });
    await render(<HomeScreen />);
    await flush();
    const state = useWalletStore.getState().accountStates[account.id];
    expect(state.balanceNetworkId).toBe(VOI);
    expect(mockUseCrossNetworkTotal).toHaveBeenLastCalledWith(account.address, {
      networkId: VOI,
      balance: state.balance,
    });
  });

  it('pull-to-refresh reads it again for the active account', async () => {
    useCrossNetworkTotalStore.setState({ enabled: true });
    mockCrossTotal = { total: 2.5, pending: false, unavailable: ['Algorand'] };
    const view = await render(<HomeScreen />);
    await flush();
    // RNTL 14 exposes host elements only: take onRefresh from the scroll
    // host's refreshControl element.
    const [scrollHost] = view.container.queryAll(
      (node) =>
        typeof node.props.refreshControl?.props?.onRefresh === 'function'
    );
    mockRefreshCrossNetworkTotal.mockClear();
    await act(async () => {
      await scrollHost.props.refreshControl.props.onRefresh();
    });
    expect(mockRefreshCrossNetworkTotal).toHaveBeenCalledWith(account.address);
  });

  it('names a network that could not be read', async () => {
    useCrossNetworkTotalStore.setState({ enabled: true });
    mockCrossTotal = { total: 2.5, pending: false, unavailable: ['Algorand'] };
    const view = await render(<HomeScreen />);
    await flush();
    expect(view.getByTestId('home-cross-network-total')).toHaveTextContent(
      `All networks ≈ ${formatCurrency(2.5)} · Algorand unavailable`
    );
  });
});

describe('assets still loading', () => {
  const setBalance = (balance: object, state: object = {}) =>
    useWalletStore.setState(({ accountStates }) => {
      const current = accountStates[account.id];
      return {
        accountStates: {
          [account.id]: {
            ...current,
            ...state,
            balance: { ...current.balance!, ...balance },
          },
        },
      };
    });
  const LINE = 'home-unresolved-assets';

  it('says nothing when every asset is known', async () => {
    const view = await render(<HomeScreen />);
    await flush();
    expect(view.queryByTestId(LINE)).toBeNull();
    await act(async () => setBalance({ unresolvedAssets: 0 }));
    expect(view.queryByText(/still loading/)).toBeNull();
  });

  it.each([
    [1, '1 asset is still loading'],
    [12, '12 assets are still loading'],
  ])('with %i left out, says so under the value', async (count, text) => {
    setBalance({ unresolvedAssets: count });
    const view = await render(<HomeScreen />);
    await flush();
    expect(view.getByText(formatCurrency(2.5))).toBeTruthy();
    expect(view.getByTestId(LINE)).toHaveTextContent(text);
    expect(view.getByTestId(LINE).props.numberOfLines).toBeUndefined();
  });

  it('says so when some tokens could not be loaded', async () => {
    setBalance({ tokensUnavailable: true });
    const view = await render(<HomeScreen />);
    await flush();
    expect(view.getByText(formatCurrency(2.5))).toBeTruthy();
    expect(view.getByTestId(LINE)).toHaveTextContent(
      "Some tokens couldn't be loaded"
    );
  });

  it('says so when the value is withheld for a missing price', async () => {
    setBalance({ unresolvedAssets: 2, nativePrice: undefined });
    const view = await render(<HomeScreen />);
    await flush();
    expect(view.getByText('Loading balance...')).toBeTruthy();
    expect(view.getByTestId(LINE)).toHaveTextContent(
      '2 assets are still loading'
    );
  });

  it('does not announce each update of the count', async () => {
    const announce = jest
      .spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions')
      .mockImplementation(() => {});
    setBalance({ unresolvedAssets: 9 });
    const view = await render(<HomeScreen />);
    await flush();
    await act(async () => setBalance({ unresolvedAssets: 5 }));
    expect(view.getByTestId(LINE)).toHaveTextContent(
      '5 assets are still loading'
    );
    expect(announce).not.toHaveBeenCalled();
    for (let node = view.getByTestId(LINE).parent; node; node = node.parent)
      expect(node.props.accessibilityLiveRegion).toBeUndefined();
  });

  it('marks the total across networks when one is incomplete', async () => {
    useCrossNetworkTotalStore.setState({ enabled: true });
    mockCrossTotal = {
      total: 2.5,
      pending: false,
      unavailable: ['Algorand'],
      incomplete: true,
    };
    const view = await render(<HomeScreen />);
    await flush();
    expect(view.getByTestId('home-cross-network-total')).toHaveTextContent(
      `All networks ≈ ${formatCurrency(2.5)} · Algorand unavailable · some tokens not loaded`
    );
  });

  it('tells the total which balance is not finished', async () => {
    const view = await render(<HomeScreen />);
    await flush();
    expect(mockUseCrossNetworkTotal.mock.lastCall?.[1]?.partial).toBeFalsy();
    await act(async () =>
      setBalance({ unresolvedAssets: 2 }, { balanceLastUpdated: 0 })
    );
    expect(mockUseCrossNetworkTotal.mock.lastCall?.[1]?.partial).toBe(true);
    await view.unmount();
  });
});

describe("the value card's address", () => {
  const accountState = () =>
    useWalletStore.getState().accountStates[account.id] as unknown as Record<
      string,
      unknown
    >;

  it('shows the active account’s address on one line with a copy button', async () => {
    const view = await render(<HomeScreen />);
    await flush();
    const address = view.getByText(account.address);
    expect(address.props.numberOfLines).toBe(1);
    expect(address.props.ellipsizeMode).toBe('middle');
    expect(view.getByRole('button', { name: 'Copy address' })).toBeTruthy();
  });

  it('shows it while the balance loads', async () => {
    useWalletStore.setState({
      accountStates: {
        [account.id]: {
          ...accountState(),
          balance: undefined,
          isBalanceLoading: true,
        },
      } as never,
    });
    const view = await render(<HomeScreen />);
    await flush();
    expect(view.getByText('Loading balance...')).toBeTruthy();
    expect(view.getByText(account.address)).toBeTruthy();
    expect(view.getByRole('button', { name: 'Copy address' })).toBeTruthy();
  });

  it('shows it when the balance failed to load', async () => {
    useWalletStore.setState({
      accountStates: {
        [account.id]: {
          ...accountState(),
          balance: undefined,
          balanceError: new Error('indexer down'),
        },
      } as never,
    });
    const view = await render(<HomeScreen />);
    await flush();
    expect(view.getByTestId('home-balance-error')).toBeTruthy();
    expect(view.getByText(account.address)).toBeTruthy();
    expect(view.getByRole('button', { name: 'Copy address' })).toBeTruthy();
  });
});

describe('a balance that has not loaded', () => {
  const other = { ...account, id: 'acc-2', address: 'B'.repeat(58) };
  const balanceOf = (amount: bigint) => ({
    address: other.address,
    amount,
    minBalance: 0n,
    nativePrice: 2,
    assets: [],
  });
  const activate = (id: string) =>
    act(async () =>
      useWalletStore.setState({
        wallet: { accounts: [account, other], activeAccountId: id } as never,
      })
    );
  const setState = (id: string, patch: Record<string, unknown>) =>
    act(async () =>
      useWalletStore.setState(
        (state) =>
          ({
            accountStates: {
              ...state.accountStates,
              [id]: { ...state.accountStates[account.id], ...patch },
            },
          }) as never
      )
    );
  type View = Awaited<ReturnType<typeof render>>;
  const expectLoading = (view: View) => {
    expect(view.getByText('Loading balance...')).toBeTruthy();
    expect(view.getByText('Loading assets...')).toBeTruthy();
    expect(view.queryByText(/^<?\$/)).toBeNull();
    expect(view.queryByText(/^asset:/)).toBeNull();
  };
  const expectLoaded = (view: View) => {
    expect(view.queryByText('Loading balance...')).toBeNull();
    expect(view.queryByText('Loading assets...')).toBeNull();
    expect(view.getByText('asset:VOI')).toBeTruthy();
  };

  beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    mockGetAccountBalance.mockReset();
    // A load another test left pending is not joined.
    invalidateBalanceRequests();
    jest
      .mocked(MultiAccountWalletService.getAccount)
      .mockImplementation(
        async (id) => (id === other.id ? other : account) as never
      );
    useWalletStore.setState({ loadAccountBalance });
  });
  afterEach(() => {
    jest.mocked(MultiAccountWalletService.getAccount).mockReset();
  });

  it('shows loading, not $0.00, from the switch until it lands; a real zero is $0.00', async () => {
    mockGetAccountBalance.mockResolvedValue(balanceOf(0n));
    const view = await render(<HomeScreen />);
    await flush();

    let release!: () => void;
    jest.mocked(MultiAccountWalletService.getAccount).mockReturnValue(
      new Promise((resolve) => {
        release = () => resolve(other as never);
      })
    );
    await activate(other.id);
    expectLoading(view);

    await act(async () => release());
    expectLoaded(view);
    expect(view.getByText(formatCurrency(0))).toBeTruthy();
  });

  it('shows a known balance at once on a switch, with no loading text', async () => {
    const view = await render(<HomeScreen />);
    await flush();
    mockGetAccountBalance.mockReturnValue(new Promise(() => {}));
    await setState(other.id, {
      balance: balanceOf(3_000_000n),
      balanceLastUpdated: Date.now() - 60_000,
    });
    await activate(other.id);
    expectLoaded(view);
    expect(view.getByText(formatCurrency(6))).toBeTruthy();
    // One minute old: refreshed without saying so.
    expect(mockGetAccountBalance).toHaveBeenCalledWith(other.address);
    expect(view.queryByLabelText('Updating balance')).toBeNull();
  });

  it('marks a balance older than five minutes while it is refreshed', async () => {
    mockGetAccountBalance.mockReturnValue(new Promise(() => {}));
    await setState(account.id, {
      balanceLastUpdated: Date.now() - 6 * 60_000,
    });
    const view = await render(<HomeScreen />);
    await flush();
    expectLoaded(view);
    expect(view.getByLabelText('Updating balance')).toBeTruthy();
  });

  it('loads a balance that went missing once, and stops when that fails', async () => {
    mockGetAccountBalance.mockResolvedValue(balanceOf(1n));
    const view = await render(<HomeScreen />);
    await flush();
    mockGetAccountBalance.mockReset();
    mockGetAccountBalance.mockRejectedValue(new Error('indexer down'));

    await setState(account.id, {
      balance: undefined,
      balanceNetworkId: undefined,
      balanceLastUpdated: 0,
    });
    expect(view.getByTestId('home-balance-error')).toBeTruthy();
    await flush();
    expect(mockGetAccountBalance).toHaveBeenCalledTimes(1);
  });
});

describe('the Send / Receive / History row', () => {
  const ROW = {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: 16,
    gap: 8,
  };
  const renderRow = async () => {
    const view = await render(<HomeScreen />);
    await flush();
    const buttons = ['Send', 'Receive', 'History'].map((label) =>
      view.getByTestId(`button-${label}`)
    );
    const row = buttons[0].parent!;
    expect(row.children).toEqual(buttons);
    return {
      row: StyleSheet.flatten(row.props.style),
      buttons: buttons.map((button) => StyleSheet.flatten(button.props.style)),
    };
  };

  it('is three equal columns at the default text size', async () => {
    const { row, buttons } = await renderRow();

    expect(row).toEqual(ROW);
    for (const button of buttons)
      expect(button).toEqual({ flexGrow: 1, width: 0 });
  });

  it.each([1.786, 3.571])(
    'wraps, each button as wide as its label needs, at font scale %s',
    async (fontScale) => {
      mockFontScale = fontScale;
      const { row, buttons } = await renderRow();

      expect(row).toEqual({ ...ROW, flexWrap: 'wrap' });
      for (const button of buttons) {
        expect(button).toStrictEqual({
          flexGrow: 1,
          flexShrink: 1,
          flexBasis: 'auto',
        });
      }
    }
  );
});

it.each([1, 2])(
  'fits the full account value on one line at font scale %s',
  async (fontScale) => {
    mockFontScale = fontScale;
    const state = useWalletStore.getState().accountStates[account.id];
    useWalletStore.setState({
      accountStates: {
        [account.id]: {
          ...state,
          balance: {
            ...state.balance!,
            amount: 5_002_673_535_265_000n,
            nativePrice: 2,
          },
        },
      },
    });
    const view = await render(<HomeScreen />);
    await flush();
    const value = view.getByText(formatCurrency(10_005_347_070.53));
    expect(value.props.numberOfLines).toBe(1);
    expect(value.props.adjustsFontSizeToFit).toBe(true);
    const fraction = view.getByText('.53');
    expect(StyleSheet.flatten(fraction.props.style).fontSize).toBeLessThan(
      StyleSheet.flatten(value.props.style).fontSize
    );
  }
);

it('keeps the formatted balance intact and the sail scene decorative', async () => {
  const view = await render(<HomeScreen />);
  await flush();
  expect(view.getByText(formatCurrency(2.5))).toBeTruthy();
  const scene = view.getByTestId('sail-scene', { includeHiddenElements: true });
  expect(scene.props).toMatchObject({
    accessible: false,
    accessibilityElementsHidden: true,
    importantForAccessibility: 'no-hide-descendants',
    pointerEvents: 'none',
  });
});

it('keeps all five destinations and emphasizes Send', async () => {
  const view = await render(<HomeScreen />);
  await flush();
  for (const [label, route] of [
    ['Send', 'Send'],
    ['Receive', 'Receive'],
    ['History', 'TransactionHistory'],
    ['Show account info', 'AccountInfo'],
    ['Scan QR code', 'QRScanner'],
  ]) {
    await fireEvent.press(view.getByLabelText(label));
    expect(mockNavigate).toHaveBeenLastCalledWith(route);
  }
  expect(view.getByLabelText('Send').props.variant).toBe('primary');
  for (const label of ['Receive', 'History'])
    expect(view.getByLabelText(label).props.variant).toBe('secondary');
});

it('attributes Pera once below the active asset list and hides it for native only', async () => {
  useNetworkStore.setState({ currentNetwork: ALGO as NetworkId });
  const state = useWalletStore.getState().accountStates[account.id];
  const current = { ...state, balanceNetworkId: ALGO as NetworkId };
  useWalletStore.setState({ accountStates: { [account.id]: current } });
  const view = await render(<HomeScreen />);
  await flush();
  expect(view.getByText('asset:Token Seven')).toBeTruthy();
  expect(view.getAllByTestId('pera-attribution')).toHaveLength(1);
  await act(async () => {
    useWalletStore.setState({
      accountStates: {
        [account.id]: {
          ...current,
          balance: { ...current.balance!, assets: [] },
        },
      },
    });
  });
  expect(view.getByText('asset:ALGO')).toBeTruthy();
  expect(view.queryByTestId('pera-attribution')).toBeNull();
});

describe('the asset list', () => {
  const MANY = 300;
  // The last one read is worth the most, so it sorts first.
  const manyAssets = Array.from({ length: MANY }, (_, index) => ({
    assetId: 1000 + index,
    amount: 1n,
    decimals: 0,
    name: `Token ${index}`,
    assetType: 'asa' as const,
    usdValue: String(index + 1),
  }));
  type View = Awaited<ReturnType<typeof render>>;
  const setAccount = (patch: object) =>
    act(async () =>
      useWalletStore.setState(({ accountStates }) => ({
        accountStates: {
          [account.id]: { ...accountStates[account.id], ...patch },
        } as never,
      }))
    );
  const setBalance = (patch: object) =>
    setAccount({
      balance: {
        ...useWalletStore.getState().accountStates[account.id].balance!,
        ...patch,
      },
    });
  const rows = (view: View) =>
    view.queryAllByText(/^asset:/).map((row) => String(row.children[0]));
  const scrollHost = (view: View) =>
    view.container.queryAll((node) => !!node.props.refreshControl)[0];
  const open = async () => {
    const view = await render(<HomeScreen />);
    await flush();
    return view;
  };
  const openMany = async () => {
    await setBalance({ assets: manyAssets });
    return open();
  };

  beforeEach(() => mockNavigate.mockClear());

  it('renders only the first rows of a long list at first', async () => {
    const view = await openMany();
    const shown = rows(view);
    expect(shown.slice(0, 2)).toEqual(['asset:VOI', `asset:Token ${MANY - 1}`]);
    expect(shown.length).toBeGreaterThanOrEqual(8);
    expect(shown.length).toBeLessThanOrEqual(20);
  });

  it('renders later rows as the list is scrolled', async () => {
    const view = await openMany();
    const later = `asset:Token ${MANY - 20}`;
    expect(view.queryByText(later)).toBeNull();
    const host = scrollHost(view);
    const height = 800;
    await fireEvent(host, 'layout', {
      nativeEvent: { layout: { x: 0, y: 0, width: 390, height } },
    });
    await fireEvent(host, 'contentSizeChange', 390, 1000);
    await fireEvent.scroll(host, {
      nativeEvent: {
        contentOffset: { x: 0, y: 200 },
        contentSize: { width: 390, height: 1000 },
        layoutMeasurement: { width: 390, height },
      },
    });
    expect(await view.findByText(later)).toBeTruthy();
  });

  it('renders a row again only when what it shows changed', async () => {
    const view = await openMany();
    mockRowRenders.length = 0;
    await setBalance({ minBalance: 200_000n });
    expect(mockRowRenders).toEqual([]);

    // A new price for the native token is its row's alone.
    await setBalance({ nativePrice: 0.75 });
    expect(mockRowRenders).toEqual(['VOI']);

    mockRowRenders.length = 0;
    const changed = MANY - 1;
    await setBalance({
      assets: manyAssets.map((asset, index) =>
        index === changed ? { ...asset, amount: 77n } : asset
      ),
    });
    expect(mockRowRenders).toEqual([`Token ${changed}`]);
    expect(view.getByText('amount:77')).toBeTruthy();
  });

  describe('by value', () => {
    const held = (name: string, assetId: number, usdValue?: string) => ({
      assetId,
      amount: 1n,
      decimals: 0,
      name,
      assetType: 'asa' as const,
      usdValue,
    });
    const assets = [
      held('Two', 1, '2'),
      held('Broken', 2, 'invalid'),
      held('Five', 3, '5'),
      held('Unpriced', 4),
    ];

    it('sorts a holding without a usable price as worth nothing', async () => {
      await setBalance({ assets });
      const view = await open();
      expect(rows(view)).toEqual([
        'asset:VOI',
        'asset:Five',
        'asset:Two',
        'asset:Broken',
        'asset:Unpriced',
      ]);
    });

    it('leaves out holdings without a usable price at a value threshold', async () => {
      useWalletStore.setState({ assetFilterValueThreshold: 2 });
      try {
        await setBalance({ assets });
        const view = await open();
        expect(rows(view)).toEqual(['asset:VOI', 'asset:Five', 'asset:Two']);
      } finally {
        useWalletStore.setState({ assetFilterValueThreshold: null });
      }
    });
  });

  it('opens the pressed asset on its network and account', async () => {
    const view = await open();
    await fireEvent.press(view.getByText('asset:Token Seven'));
    expect(mockNavigate).toHaveBeenCalledTimes(1);
    expect(mockNavigate).toHaveBeenCalledWith('AssetDetail', {
      assetName: 'Token Seven',
      assetId: 7,
      accountId: account.id,
      networkId: VOI,
    });
  });

  it('shows no rows while it loads and keeps the header when they arrive', async () => {
    const { balance } = useWalletStore.getState().accountStates[account.id];
    await setAccount({ balance: undefined, isBalanceLoading: true });
    const view = await open();
    const polite = () =>
      view.container.queryAll(
        (node) => node.props.accessibilityLiveRegion === 'polite'
      );
    const address = view.getByText(account.address);
    const regions = polite();
    expect(view.getByText('Assets')).toBeTruthy();
    expect(view.getByText('Loading assets...')).toBeTruthy();
    expect(rows(view)).toEqual([]);

    await setAccount({ balance, isBalanceLoading: false });
    expect(view.queryByText('Loading assets...')).toBeNull();
    expect(rows(view)).toEqual(['asset:VOI', 'asset:Token Seven']);
    expect(view.getByText(account.address)).toBe(address);
    expect(regions.length).toBeGreaterThan(0);
    expect(polite()).toEqual(regions);
  });

  it('shows no rows when the balance failed to load', async () => {
    await setAccount({
      balance: undefined,
      balanceError: new Error('indexer down'),
    });
    const view = await open();
    expect(view.getByTestId('home-assets-error')).toHaveTextContent(
      "Couldn't load your assets."
    );
    expect(rows(view)).toEqual([]);
  });

  it('shows only the empty state without an account', async () => {
    useWalletStore.setState({
      wallet: { accounts: [], activeAccountId: null } as never,
    });
    const view = await open();
    expect(view.getByText('no-account')).toBeTruthy();
    expect(view.queryByText('Assets')).toBeNull();
    expect(rows(view)).toEqual([]);
    expect(
      StyleSheet.flatten(scrollHost(view).props.contentContainerStyle)
    ).toMatchObject({ flexGrow: 1 });
  });

  it('puts the Pera line after the rows', async () => {
    useNetworkStore.setState({ currentNetwork: ALGO as NetworkId });
    await setAccount({ balanceNetworkId: ALGO });
    const view = await open();
    const nodes = view.container.queryAll(
      (node) =>
        node.props.testID === 'pera-attribution' ||
        String(node.children[0]).startsWith('asset:')
    );
    expect(nodes.at(-1)).toBe(view.getByTestId('pera-attribution'));
    expect(nodes).toHaveLength(3);
  });

  it('keeps the card mounted while its header is off screen', async () => {
    const view = await openMany();
    expect(scrollHost(view).props.removeClippedSubviews).toBe(false);
  });

  it('sizes the card from the content, without rendering Home', async () => {
    const view = await open();
    const card = () =>
      view.getByTestId('home-assets-card', { includeHiddenElements: true });
    const cardStyle = () => StyleSheet.flatten(card().props.style);
    // Not measured yet: behind the title row only.
    expect(cardStyle().height).toBeUndefined();
    expect(cardStyle().bottom).toBe(0);
    expect(card().props).toMatchObject({
      pointerEvents: 'none',
      accessibilityElementsHidden: true,
      importantForAccessibility: 'no-hide-descendants',
    });

    mockUseCrossNetworkTotal.mockClear();
    const host = scrollHost(view);
    await fireEvent(card().parent!, 'layout', {
      nativeEvent: { layout: { x: 0, y: 300, width: 358, height: 60 } },
    });
    await fireEvent(host, 'contentSizeChange', 390, 1000);
    // Padding above (16), the header above the card (300), the margin below
    // the card (16) and the padding below it (48 + 20).
    expect(cardStyle().height).toBe(1000 - 16 - 300 - 16 - 68);
    await fireEvent(host, 'contentSizeChange', 390, 600);
    expect(cardStyle().height).toBe(600 - 16 - 300 - 16 - 68);
    expect(mockUseCrossNetworkTotal).not.toHaveBeenCalled();
    // A short list must not be stretched to the height of the screen.
    expect(
      StyleSheet.flatten(host.props.contentContainerStyle).flexGrow
    ).toBeUndefined();
  });
});

it('says when the asset filter could not be reset', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const resetAssetFilterSettings = jest.fn(async () => {});
  useWalletStore.setState({ resetAssetFilterSettings });
  const view = await render(<HomeScreen />);
  await fireEvent.press(view.getByText('reset-filter'));
  expect(resetAssetFilterSettings).toHaveBeenCalledTimes(1);
  expect(alert).not.toHaveBeenCalled();

  resetAssetFilterSettings.mockRejectedValueOnce(new Error('disk full'));
  await fireEvent.press(view.getByText('reset-filter'));
  expect(alert.mock.calls).toEqual([
    ['Error', "Couldn't reset your filters. Please try again."],
  ]);
  alert.mockRestore();
});
